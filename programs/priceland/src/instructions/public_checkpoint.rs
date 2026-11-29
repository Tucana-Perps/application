use anchor_lang::prelude::*;

use crate::bands;
use crate::constants::{CONFIG_SEED, PERIOD_SEED, SLOT_SEED};
use crate::errors::PricelandError;
use crate::events::{BandsUnlocked, Checkpointed};
use crate::math;
use crate::oracle;
use crate::state::{Config, LastObs, Period, Slot};
use crate::util;

/// Remaining accounts: zero, one or two pairs `[period(q), slot(q, b)]` for
/// `q = q0` and `q = q0 + 1`, where `q0 = period(max(last_obs.time, genesis))` and
/// `b = last_obs.band`. They must cover every period the credited interval touches (at most
/// two, because `max_gap_secs < period_len`); an extra pair for `q0 + 1` is accepted and ignored,
/// so a keeper can always pass both. Accounts that do not exist yet mean "period not open" and
/// "band unowned". Each account's address is re-derived; existing ones must also be writable and
/// pass the owner and discriminator checks.
#[event_cpi]
#[derive(Accounts)]
pub struct PublicCheckpoint<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,

    /// CHECK: validated by `oracle::read_feed` (address == Config.oracle_feed, owner ==
    /// Chainlink store program, layout, decimals, answer).
    pub oracle_feed: UncheckedAccount<'info>,
}

/// A piece of the credited interval inside one period.
struct Piece {
    q: u32,
    secs: u64,
}

pub fn handler<'info>(ctx: Context<'info, PublicCheckpoint<'info>>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config_snapshot = &ctx.accounts.config;
    let params = config_snapshot.params;

    // Adapter checks first (chain-specific): account, owner, layout, decimals, answer > 0.
    let obs = oracle::read_feed(&ctx.accounts.oracle_feed, &config_snapshot.oracle_feed)?;

    // 1. Paused
    require!(!config_snapshot.paused, PricelandError::Paused);
    // 2. OracleStale: now - time > maxStaleness, or time > now
    let age = i128::from(now)
        .checked_sub(i128::from(obs.time))
        .ok_or(PricelandError::MathOverflow)?;
    require!(
        age >= 0 && age <= i128::from(params.max_staleness_secs),
        PricelandError::OracleStale
    );
    // 3. OracleNotNewer
    let last = config_snapshot.last_obs;
    if let Some(prev) = last {
        require!(obs.time > prev.time, PricelandError::OracleNotNewer);
    }
    // 4. PriceOutOfRange
    let band = bands::band(obs.price).ok_or(PricelandError::PriceOutOfRange)?;

    // Credited interval: the first `max_gap_secs` of [last.time, obs.time), split at period
    // boundaries. Time before genesis belongs to no period.
    let mut pieces: [Option<Piece>; 2] = [None, None];
    let mut credited: u64 = 0;
    let mut first_q: Option<u64> = None;
    if let Some(prev) = last {
        let gap = i128::from(obs.time) - i128::from(prev.time);
        let credit = gap.min(i128::from(params.max_gap_secs));
        credited = u64::try_from(credit).map_err(|_| PricelandError::MathOverflow)?;
        let genesis = i128::from(params.genesis);
        let period_len = i128::from(params.period_len);
        let begin = i128::from(prev.time).max(genesis);
        let end = i128::from(prev.time) + credit;
        let q0 = (begin - genesis) / period_len;
        first_q = Some(u64::try_from(q0).map_err(|_| PricelandError::MathOverflow)?);
        let mut cursor = begin;
        let mut k = 0usize;
        while cursor < end && k < pieces.len() {
            let q = q0 + i128::try_from(k).map_err(|_| PricelandError::MathOverflow)?;
            let boundary = genesis + (q + 1) * period_len;
            let piece_end = end.min(boundary);
            let secs = u64::try_from(piece_end - cursor).map_err(|_| PricelandError::MathOverflow)?;
            // A period index beyond u32 can never be open; its piece is skipped.
            if let Ok(q32) = u32::try_from(q) {
                pieces[k] = Some(Piece { q: q32, secs });
            }
            cursor = piece_end;
            k += 1;
        }
        require!(cursor >= end, PricelandError::MathOverflow);
    }

    // Remaining accounts: count and identity.
    let remaining = ctx.remaining_accounts;
    let needed = pieces
        .iter()
        .rposition(|p| p.is_some())
        .map_or(0, |idx| idx + 1);
    require!(
        remaining.len() % 2 == 0 && remaining.len() / 2 >= needed && remaining.len() <= 4,
        ErrorCode::AccountNotEnoughKeys
    );
    if !remaining.is_empty() {
        require!(first_q.is_some(), ErrorCode::ConstraintSeeds);
    }
    let prev_band = last.map_or(0, |o| o.band);

    for (k, pair) in remaining.chunks(2).enumerate() {
        let q64 = first_q
            .ok_or(ErrorCode::ConstraintSeeds)?
            .checked_add(u64::try_from(k).map_err(|_| PricelandError::MathOverflow)?)
            .ok_or(PricelandError::MathOverflow)?;
        let q = u32::try_from(q64).map_err(|_| ErrorCode::ConstraintSeeds)?;
        let (period_info, slot_info) = (&pair[0], &pair[1]);
        let q_bytes = q.to_le_bytes();
        let b_bytes = prev_band.to_le_bytes();
        let (period_key, period_bump) =
            Pubkey::find_program_address(&[PERIOD_SEED, q_bytes.as_ref()], &crate::ID);
        require_keys_eq!(*period_info.key, period_key, ErrorCode::ConstraintSeeds);
        let (slot_key, slot_bump) = Pubkey::find_program_address(
            &[SLOT_SEED, q_bytes.as_ref(), b_bytes.as_ref()],
            &crate::ID,
        );
        require_keys_eq!(*slot_info.key, slot_key, ErrorCode::ConstraintSeeds);

        let piece = match pieces.get(k).and_then(|p| p.as_ref()) {
            Some(piece) if piece.q == q => piece,
            _ => continue, // extra pair: validated, unused
        };

        // Period not open: the piece is skipped.
        let mut period: Period = match util::load_optional(period_info)? {
            Some(period) => period,
            None => continue,
        };
        require!(
            period.p == q && period.bump == period_bump,
            ErrorCode::ConstraintSeeds
        );
        match util::load_optional::<Slot>(slot_info)? {
            Some(mut slot) => {
                require!(
                    slot.p == q && slot.i == prev_band && slot.bump == slot_bump,
                    ErrorCode::ConstraintSeeds
                );
                slot.secs = math::add(slot.secs, piece.secs)?;
                period.owned_secs = math::add(period.owned_secs, piece.secs)?;
                util::store(slot_info, &slot)?;
            }
            None => {
                period.unowned_secs = math::add(period.unowned_secs, piece.secs)?;
            }
        }
        util::store(period_info, &period)?;
    }

    let config = &mut ctx.accounts.config;
    config.last_obs = Some(LastObs {
        time: obs.time,
        price: obs.price,
        band,
    });
    let old_ath = config.ath_band;
    if band > old_ath {
        config.ath_band = band;
    }

    emit_cpi!(Checkpointed {
        price: obs.price,
        time: obs.time,
        band,
        credited,
    });
    if band > old_ath {
        emit_cpi!(BandsUnlocked {
            from_band: old_ath + 1,
            to_band: band,
        });
    }
    Ok(())
}
