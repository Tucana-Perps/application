use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use super::auction;
use crate::constants::{BPS, CONFIG_SEED, PERIOD_SEED, PLAYER_SEED, SLOT_SEED};
use crate::errors::PricelandError;
use crate::events::Locked;
use crate::math;
use crate::state::{Config, Period, Player, Slot};
use crate::util;

#[event_cpi]
#[derive(Accounts)]
#[instruction(p: u32, i: u16)]
pub struct UserLock<'info> {
    pub locker: Signer<'info>,

    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,

    /// CHECK: the locker's Player; `NotRegistered` if missing. Address fixed by seeds.
    #[account(mut, seeds = [PLAYER_SEED, locker.key().as_ref()], bump)]
    pub player: UncheckedAccount<'info>,

    /// CHECK: `PeriodNotOpen` if missing. Address fixed by seeds.
    #[account(mut, seeds = [PERIOD_SEED, p.to_le_bytes().as_ref()], bump)]
    pub period: UncheckedAccount<'info>,

    /// CHECK: `NoTopBid` if missing. Address fixed by seeds.
    #[account(mut, seeds = [SLOT_SEED, p.to_le_bytes().as_ref(), i.to_le_bytes().as_ref()], bump)]
    pub slot: UncheckedAccount<'info>,

    /// CHECK: the previous top bidder's Player. Validated in the handler against
    /// `slot.top_bidder`. Omit when the locker is the current top bidder.
    #[account(mut)]
    pub prev_player: Option<UncheckedAccount<'info>>,

    #[account(mut, token::mint = config.usdc_mint, token::authority = locker)]
    pub locker_token: Account<'info, TokenAccount>,

    #[account(mut, address = config.escrow)]
    pub escrow: Account<'info, TokenAccount>,

    #[account(address = config.usdc_mint)]
    pub usdc_mint: Account<'info, Mint>,

    pub token_program: Program<'info, Token>,
}

pub fn handler(ctx: Context<UserLock>, p: u32, i: u16, max_cost: u64) -> Result<()> {
    let accs = &ctx.accounts;
    let params = accs.config.params;
    let locker = accs.locker.key();
    let now = i128::from(Clock::get()?.unix_timestamp);

    // 1. Paused
    require!(!accs.config.paused, PricelandError::Paused);
    // 2. NotRegistered
    let _player: Player =
        util::load_optional(&accs.player)?.ok_or(PricelandError::NotRegistered)?;
    // 3. InvalidBand
    require!(u64::from(i) < params.bands.band_count, PricelandError::InvalidBand);
    // 4. PeriodNotOpen
    let mut period: Period =
        util::load_optional(&accs.period)?.ok_or(PricelandError::PeriodNotOpen)?;
    require!(period.p == p, ErrorCode::ConstraintSeeds);
    // 5. AuctionClosed: now >= T(p)
    let start = math::period_start(&params, p)?;
    require!(now < start, PricelandError::AuctionClosed);
    // 6. NotInLockWindow: now < T(p) - lockWindowSecs
    let window = start
        .checked_sub(i128::from(params.lock_window_secs))
        .ok_or(PricelandError::MathOverflow)?;
    require!(now >= window, PricelandError::NotInLockWindow);
    // 7. SlotLocked, 8. NoTopBid
    let existing: Option<Slot> = util::load_optional(&accs.slot)?;
    if let Some(slot) = &existing {
        auction::check_slot_identity(slot, p, i, ctx.bumps.slot)?;
        require!(!slot.locked, PricelandError::SlotLocked);
    }
    let mut slot = existing.ok_or(PricelandError::NoTopBid)?;
    // 9. LockCostExceedsMax: L + F > maxCost
    let lock_bid = math::mul_div_ceil(slot.top_bid, params.lock_multiplier_bps, BPS)?;
    let fee = math::mul_div_ceil(lock_bid, params.lock_fee_bps, BPS)?;
    let cost = math::add(lock_bid, fee)?;
    require!(cost <= max_cost, PricelandError::LockCostExceedsMax);
    // 10. InsufficientFunds
    require!(
        accs.locker_token.amount >= cost,
        PricelandError::InsufficientFunds
    );

    // Effects.
    util::pay_in(
        &accs.locker_token,
        &accs.escrow,
        &accs.usdc_mint,
        &accs.locker,
        cost,
    )?;

    let prev = accs.prev_player.as_ref().map(|a| a.to_account_info());
    auction::refund_previous(
        slot.top_bidder,
        slot.top_bid,
        &locker,
        &accs.player.to_account_info(),
        prev.as_ref(),
    )?;
    period.sum_top = math::sub(math::add(period.sum_top, lock_bid)?, slot.top_bid)?;
    auction::note_bidder(&mut slot, locker);
    slot.top_bidder = locker;
    slot.top_bid = lock_bid;
    slot.locked = true;

    let config = &mut ctx.accounts.config;
    config.ledger.treasury = math::add(config.ledger.treasury, fee)?;

    let accs = &ctx.accounts;
    util::store(&accs.slot.to_account_info(), &slot)?;
    util::store(&accs.period.to_account_info(), &period)?;

    emit_cpi!(Locked {
        user: locker,
        p,
        i,
        lock_bid,
        fee,
    });
    Ok(())
}
