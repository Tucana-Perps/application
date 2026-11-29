use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::constants::{CONFIG_SEED, PLAYER_SEED};
use crate::errors::PricelandError;
use crate::events::RefundWithdrawn;
use crate::state::{Config, Player};
use crate::util;

/// Works while paused (security doc 3.6).
#[event_cpi]
#[derive(Accounts)]
pub struct UserWithdrawRefund<'info> {
    pub user: Signer<'info>,

    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,

    /// CHECK: `NotRegistered` if missing. Address fixed by seeds.
    #[account(mut, seeds = [PLAYER_SEED, user.key().as_ref()], bump)]
    pub player: UncheckedAccount<'info>,

    /// Receives the refund; any account of the pinned mint the user chooses.
    #[account(mut, token::mint = config.usdc_mint)]
    pub user_token: Account<'info, TokenAccount>,

    #[account(mut, address = config.escrow)]
    pub escrow: Account<'info, TokenAccount>,

    #[account(address = config.usdc_mint)]
    pub usdc_mint: Account<'info, Mint>,

    pub token_program: Program<'info, Token>,
}

pub fn handler(ctx: Context<UserWithdrawRefund>) -> Result<()> {
    let accs = &ctx.accounts;

    // NotRegistered, then NothingToRefund.
    let mut player: Player =
        util::load_optional(&accs.player)?.ok_or(PricelandError::NotRegistered)?;
    require!(player.bump == ctx.bumps.player, ErrorCode::ConstraintSeeds);
    let amount = player.refund_amount;
    require!(amount > 0, PricelandError::NothingToRefund);

    player.refund_amount = 0;
    util::store(&accs.player.to_account_info(), &player)?;
    util::pay_out(
        &accs.escrow,
        &accs.user_token,
        &accs.usdc_mint,
        &accs.config,
        amount,
    )?;

    emit_cpi!(RefundWithdrawn {
        user: accs.user.key(),
        amount,
    });
    Ok(())
}
