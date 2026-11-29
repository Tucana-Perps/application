use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use super::auction;
use crate::constants::{CONFIG_SEED, PERIOD_SEED, SLOT_SEED};
use crate::errors::PricelandError;
use crate::events::{PeriodSettled, RentClaimed};
use crate::math;
use crate::state::{Config, Period, Slot};
use crate::util;

/// Works while paused (security doc 3.6).
#[event_cpi]
#[derive(Accounts)]
#[instruction(p: u32, i: u16)]
pub struct OwnerClaimRent<'info> {
    pub owner: Signer<'info>,

    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,

    /// CHECK: `PeriodNotOpen` if missing. Address fixed by seeds.
    #[account(mut, seeds = [PERIOD_SEED, p.to_le_bytes().as_ref()], bump)]
    pub period: UncheckedAccount<'info>,

    /// CHECK: `NoTopBid` if missing. Address fixed by seeds.
    #[account(mut, seeds = [SLOT_SEED, p.to_le_bytes().as_ref(), i.to_le_bytes().as_ref()], bump)]
    pub slot: UncheckedAccount<'info>,

    /// Receives the rent; any account of the pinned mint the owner chooses.
    #[account(mut, token::mint = config.usdc_mint)]
    pub owner_token: Account<'info, TokenAccount>,

    #[account(mut, address = config.escrow)]
    pub escrow: Account<'info, TokenAccount>,

    #[account(address = config.usdc_mint)]
    pub usdc_mint: Account<'info, Mint>,

    pub token_program: Program<'info, Token>,
}

pub fn handler(ctx: Context<OwnerClaimRent>, p: u32, i: u16) -> Result<()> {
    let accs = &ctx.accounts;
    let owner = accs.owner.key();

    // 1. PeriodNotOpen
    let mut period: Period =
        util::load_optional(&accs.period)?.ok_or(PricelandError::PeriodNotOpen)?;
    require!(period.p == p, ErrorCode::ConstraintSeeds);
    // 2. NoTopBid
    let mut slot: Slot = util::load_optional(&accs.slot)?.ok_or(PricelandError::NoTopBid)?;
    auction::check_slot_identity(&slot, p, i, ctx.bumps.slot)?;
    // 3. NotWinner
    require_keys_eq!(slot.top_bidder, owner, PricelandError::NotWinner);
    // 4. PeriodNotCovered
    require!(
        util::period_covered(&accs.config, p)?,
        PricelandError::PeriodNotCovered
    );
    // 5. AlreadyClaimed
    require!(!slot.claimed, PricelandError::AlreadyClaimed);

    // Effects.
    let config = &mut ctx.accounts.config;
    let settlement = util::settle(config, &mut period)?;
    let amount = math::mul_div_floor(period.pool, slot.secs, config.params.period_len)?;
    slot.claimed = true;
    period.claimed_count = math::add(period.claimed_count, 1)?;
    period.claimed_total = math::add(period.claimed_total, amount)?;

    let accs = &ctx.accounts;
    util::pay_out(
        &accs.escrow,
        &accs.owner_token,
        &accs.usdc_mint,
        &accs.config,
        amount,
    )?;
    util::store(&accs.slot.to_account_info(), &slot)?;
    util::store(&accs.period.to_account_info(), &period)?;

    if let Some(s) = settlement {
        emit_cpi!(PeriodSettled {
            p,
            take: s.take,
            pool: s.pool,
            entitlement: s.entitlement,
            event_share: s.event_share,
        });
    }
    emit_cpi!(RentClaimed {
        user: owner,
        p,
        i,
        amount,
    });
    Ok(())
}
