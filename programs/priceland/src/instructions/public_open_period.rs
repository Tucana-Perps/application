use anchor_lang::prelude::*;

use crate::constants::{CONFIG_SEED, PERIOD_SEED};
use crate::errors::PricelandError;
use crate::math;
use crate::state::{Config, Period, PERIOD_SPACE};
use crate::util;

#[derive(Accounts)]
#[instruction(p: u32)]
pub struct PublicOpenPeriod<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,

    /// CHECK: created here; `PeriodAlreadyOpen` if it exists. Address fixed by seeds.
    #[account(mut, seeds = [PERIOD_SEED, p.to_le_bytes().as_ref()], bump)]
    pub period: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<PublicOpenPeriod>, p: u32) -> Result<()> {
    let accs = &ctx.accounts;
    let params = &accs.config.params;
    let now = i128::from(Clock::get()?.unix_timestamp);

    // 1. PeriodAlreadyOpen
    require!(!util::exists(&accs.period)?, PricelandError::PeriodAlreadyOpen);
    // 2. OutsideOpenWindow unless T(p) - openAhead*periodLen <= now < T(p) + periodLen
    let start = math::period_start(params, p)?;
    let opens = start
        .checked_sub(math::open_ahead_secs(params)?)
        .ok_or(PricelandError::MathOverflow)?;
    let ends = start
        .checked_add(i128::from(params.period_len))
        .ok_or(PricelandError::MathOverflow)?;
    require!(opens <= now && now < ends, PricelandError::OutsideOpenWindow);

    let bump = ctx.bumps.period;
    let p_bytes = p.to_le_bytes();
    util::create_pda(
        &accs.payer.to_account_info(),
        &accs.period.to_account_info(),
        PERIOD_SPACE,
        &crate::ID,
        &[PERIOD_SEED, p_bytes.as_ref(), &[bump]],
    )?;
    util::store(
        &accs.period.to_account_info(),
        &Period {
            p,
            sum_top: 0,
            owned_secs: 0,
            unowned_secs: 0,
            bid_slot_count: 0,
            claimed_count: 0,
            claimed_total: 0,
            settled: false,
            pool: 0,
            entitlement: 0,
            swept: false,
            bump,
        },
    )
}
