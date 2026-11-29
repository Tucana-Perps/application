use anchor_lang::prelude::*;

use crate::constants::{CONFIG_SEED, PERIOD_SEED};
use crate::errors::PricelandError;
use crate::events::{PeriodSettled, PeriodSwept};
use crate::math;
use crate::state::{Config, Period};
use crate::util;

/// CONTRACT `Sweep`. The `SWEEP_DELAY` path is not implemented yet (CONTRACT: waits on a rule
/// decision), so a sweep needs every owned slot to have claimed.
#[event_cpi]
#[derive(Accounts)]
#[instruction(p: u32)]
pub struct PublicSweepPeriod<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,

    /// CHECK: `PeriodNotOpen` if missing. Address fixed by seeds.
    #[account(mut, seeds = [PERIOD_SEED, p.to_le_bytes().as_ref()], bump)]
    pub period: UncheckedAccount<'info>,
}

pub fn handler(ctx: Context<PublicSweepPeriod>, p: u32) -> Result<()> {
    let accs = &ctx.accounts;

    // 1. PeriodNotOpen
    let mut period: Period =
        util::load_optional(&accs.period)?.ok_or(PricelandError::PeriodNotOpen)?;
    require!(period.p == p && period.bump == ctx.bumps.period, ErrorCode::ConstraintSeeds);
    // 2. PeriodNotCovered
    require!(
        util::period_covered(&accs.config, p)?,
        PricelandError::PeriodNotCovered
    );
    // 3. AlreadySwept
    require!(!period.swept, PricelandError::AlreadySwept);
    // 4. SweepNotAllowed unless claimedCount == bidSlotCount
    require!(
        period.claimed_count == period.bid_slot_count,
        PricelandError::SweepNotAllowed
    );

    let config = &mut ctx.accounts.config;
    let settlement = util::settle(config, &mut period)?;
    let amount = math::sub(period.entitlement, period.claimed_total)?;
    config.ledger.event_pool = math::add(config.ledger.event_pool, amount)?;
    period.swept = true;

    util::store(&ctx.accounts.period.to_account_info(), &period)?;

    if let Some(s) = settlement {
        emit_cpi!(PeriodSettled {
            p,
            take: s.take,
            pool: s.pool,
            entitlement: s.entitlement,
            event_share: s.event_share,
        });
    }
    emit_cpi!(PeriodSwept { p, amount });
    Ok(())
}
