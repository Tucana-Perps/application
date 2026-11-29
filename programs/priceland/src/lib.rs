//! PriceLand on-chain program. Rules: `rulebook/CONTRACT.md` (check order and error names),
//! design spec, technical architecture section 1 and security doc section 3.
#![allow(ambiguous_glob_reexports)]

use anchor_lang::prelude::*;

pub mod bands;
pub mod constants;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod math;
pub mod oracle;
pub mod state;
pub mod util;

pub use instructions::*;

declare_id!("4x3oXdLeCbuWzPXBZa884P1XsmgcxXeceVA38hyw955D");

#[program]
pub mod priceland {
    use super::*;

    /// Once. Copies the compile-time params, pins the USDC mint and oracle feed, seeds `ath_band`
    /// and creates the escrow token account. The signer must be the upgrade authority.
    pub fn admin_initialize(ctx: Context<AdminInitialize>, ath_band_seed: u16) -> Result<()> {
        instructions::admin_initialize::handler(ctx, ath_band_seed)
    }

    /// Creates the caller's Player account (refund balance).
    pub fn user_register(ctx: Context<UserRegister>) -> Result<()> {
        instructions::user_register::handler(ctx)
    }

    /// Creates `Period[p]` inside its open window. Anyone may call it.
    pub fn public_open_period(ctx: Context<PublicOpenPeriod>, p: u32) -> Result<()> {
        instructions::public_open_period::handler(ctx, p)
    }

    /// Bids `amount` on slot `(p, i)`. Never charges more than `amount`.
    pub fn user_bid(ctx: Context<UserBid>, p: u32, i: u16, amount: u64) -> Result<()> {
        instructions::user_bid::handler(ctx, p, i, amount)
    }

    /// Locks slot `(p, i)` at `L = 1.2 x top` plus a 5% fee; fails if `L + F > max_cost`.
    pub fn user_lock(ctx: Context<UserLock>, p: u32, i: u16, max_cost: u64) -> Result<()> {
        instructions::user_lock::handler(ctx, p, i, max_cost)
    }

    /// Reads the Chainlink feed and credits the interval since the last checkpoint.
    pub fn public_checkpoint<'info>(ctx: Context<'info, PublicCheckpoint<'info>>) -> Result<()> {
        instructions::public_checkpoint::handler(ctx)
    }

    /// Pays the slot winner's rent for period `p` (settling the period first if needed).
    pub fn owner_claim_rent(ctx: Context<OwnerClaimRent>, p: u32, i: u16) -> Result<()> {
        instructions::owner_claim_rent::handler(ctx, p, i)
    }

    /// Pays out the caller's whole refund balance.
    pub fn user_withdraw_refund(ctx: Context<UserWithdrawRefund>) -> Result<()> {
        instructions::user_withdraw_refund::handler(ctx)
    }

    /// Moves a fully claimed period's rounding dust to the event pool.
    pub fn public_sweep_period(ctx: Context<PublicSweepPeriod>, p: u32) -> Result<()> {
        instructions::public_sweep_period::handler(ctx, p)
    }

    /// Withdraws up to the treasury ledger figure to the admin.
    pub fn admin_withdraw_treasury(ctx: Context<AdminWithdrawTreasury>, amount: u64) -> Result<()> {
        instructions::admin::withdraw_treasury(ctx, amount)
    }

    /// Pauses or resumes bids, locks and checkpoints.
    pub fn admin_set_paused(ctx: Context<AdminSetPaused>, paused: bool) -> Result<()> {
        instructions::admin::set_paused(ctx, paused)
    }
}
