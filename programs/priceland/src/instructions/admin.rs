//! `admin_withdraw_treasury` and `admin_set_paused` (security doc 3.6: the complete list of
//! admin powers besides `admin_initialize`).

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::constants::CONFIG_SEED;
use crate::errors::PricelandError;
use crate::events::{PausedSet, TreasuryWithdrawn};
use crate::math;
use crate::state::Config;
use crate::util;

#[event_cpi]
#[derive(Accounts)]
pub struct AdminWithdrawTreasury<'info> {
    pub admin: Signer<'info>,

    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ PricelandError::Unauthorized)]
    pub config: Account<'info, Config>,

    #[account(mut, token::mint = config.usdc_mint)]
    pub admin_token: Account<'info, TokenAccount>,

    #[account(mut, address = config.escrow)]
    pub escrow: Account<'info, TokenAccount>,

    #[account(address = config.usdc_mint)]
    pub usdc_mint: Account<'info, Mint>,

    pub token_program: Program<'info, Token>,
}

/// Only up to the `treasury` ledger figure; never bids, refunds, rent or the event pool.
pub fn withdraw_treasury(ctx: Context<AdminWithdrawTreasury>, amount: u64) -> Result<()> {
    require!(
        amount <= ctx.accounts.config.ledger.treasury,
        PricelandError::InsufficientTreasury
    );
    let config = &mut ctx.accounts.config;
    config.ledger.treasury = math::sub(config.ledger.treasury, amount)?;

    let accs = &ctx.accounts;
    util::pay_out(
        &accs.escrow,
        &accs.admin_token,
        &accs.usdc_mint,
        &accs.config,
        amount,
    )?;
    emit_cpi!(TreasuryWithdrawn { amount });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct AdminSetPaused<'info> {
    pub admin: Signer<'info>,

    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ PricelandError::Unauthorized)]
    pub config: Account<'info, Config>,
}

/// Pauses only bids, locks and checkpoints; claims and refunds always work.
pub fn set_paused(ctx: Context<AdminSetPaused>, paused: bool) -> Result<()> {
    ctx.accounts.config.paused = paused;
    emit_cpi!(PausedSet { paused });
    Ok(())
}
