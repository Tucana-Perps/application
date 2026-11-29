//! Account layouts. Field names mirror `packages/engine/src/types.ts` in snake_case.
//! Amounts are micro-USDC (`u64`), prices are 1e-8 USD (`u64`), times are Unix seconds (`i64`),
//! band indices are `u16` and period indices are `u32` (they are PDA seeds).

use anchor_lang::prelude::*;

/// Discount on the minimum raise by the number of distinct bidders before the bid.
/// `count` is the minimum bidder count at which `bps` applies.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub struct BidderDiscount {
    pub count: u64,
    pub bps: u64,
}

/// Discount on the minimum raise by band distance from `last_obs.band`, checked in order.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub struct DistanceDiscount {
    pub max_distance: u64,
    pub bps: u64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub struct RaiseParams {
    pub max_raise_bps: u64,
    pub bidder_discount_bps: [BidderDiscount; 2],
    pub distance_discount_bps: [DistanceDiscount; 2],
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub struct BandParams {
    pub p0: u64,
    pub r: u64,
    pub scale: u64,
    pub band_count: u64,
}

/// Rule parameters. Compile-time constants (see `constants::PARAMS`), copied into `Config` at
/// initialization so clients can read them; no instruction can change them.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub struct Params {
    pub genesis: i64,
    pub period_len: u64,
    pub open_ahead_periods: u64,
    pub lock_window_secs: u64,
    pub min_bid: u64,
    pub raise: RaiseParams,
    pub lock_multiplier_bps: u64,
    pub lock_fee_bps: u64,
    pub take_bps: u64,
    pub max_gap_secs: u64,
    pub max_staleness_secs: u64,
    pub sweep_delay_secs: u64,
    pub bands: BandParams,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub struct LastObs {
    /// Oracle round time, Unix seconds.
    pub time: i64,
    /// Price in 1e-8 USD.
    pub price: u64,
    pub band: u16,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, PartialEq, Eq, InitSpace)]
pub struct Ledger {
    pub treasury: u64,
    pub event_pool: u64,
}

/// PDA `["config"]`.
#[account]
#[derive(Debug, InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub usdc_mint: Pubkey,
    pub oracle_feed: Pubkey,
    pub escrow: Pubkey,
    pub params: Params,
    #[max_len(16)]
    pub rulebook_version: String,
    pub ath_band: u16,
    pub last_obs: Option<LastObs>,
    pub ledger: Ledger,
    pub paused: bool,
    pub bump: u8,
    pub escrow_bump: u8,
}

/// PDA `["period", p as u32 LE]`. Created by `public_open_period`.
#[account]
#[derive(Debug, InitSpace)]
pub struct Period {
    pub p: u32,
    pub sum_top: u64,
    pub owned_secs: u64,
    pub unowned_secs: u64,
    pub bid_slot_count: u64,
    pub claimed_count: u64,
    pub claimed_total: u64,
    pub settled: bool,
    /// Set at settlement.
    pub pool: u64,
    /// Set at settlement.
    pub entitlement: u64,
    pub swept: bool,
    pub bump: u8,
}

/// PDA `["slot", p as u32 LE, i as u16 LE]`. Created by the first bid on the slot, so an
/// existing slot always has a top bid.
#[account]
#[derive(Debug, InitSpace)]
pub struct Slot {
    pub p: u32,
    pub i: u16,
    pub top_bidder: Pubkey,
    pub top_bid: u64,
    /// First three distinct bidders; only the first `bidder_count` entries are meaningful.
    pub bidders: [Pubkey; 3],
    /// Capped at 3.
    pub bidder_count: u8,
    pub locked: bool,
    pub secs: u64,
    pub claimed: bool,
    /// Paid the slot's rent at the first bid.
    pub rent_payer: Pubkey,
    pub bump: u8,
}

/// PDA `["player", user]`. Created once by `user_register`.
#[account]
#[derive(Debug, InitSpace)]
pub struct Player {
    pub refund_amount: u64,
    pub bump: u8,
}

pub const CONFIG_SPACE: usize = 8 + Config::INIT_SPACE;
pub const PERIOD_SPACE: usize = 8 + Period::INIT_SPACE;
pub const SLOT_SPACE: usize = 8 + Slot::INIT_SPACE;
pub const PLAYER_SPACE: usize = 8 + Player::INIT_SPACE;
