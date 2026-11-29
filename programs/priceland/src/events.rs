//! Events, emitted with `emit_cpi!` (security doc 3.7). Names and fields mirror `EngineEvent` in
//! `packages/engine/src/types.ts`.

use anchor_lang::prelude::*;

#[event]
pub struct BidPlaced {
    pub user: Pubkey,
    pub p: u32,
    pub i: u16,
    pub amount: u64,
    /// Previous top bidder credited with a refund, if any.
    pub refunded: Option<Pubkey>,
    pub refund_amount: u64,
}

#[event]
pub struct Locked {
    pub user: Pubkey,
    pub p: u32,
    pub i: u16,
    pub lock_bid: u64,
    pub fee: u64,
}

#[event]
pub struct Checkpointed {
    pub price: u64,
    pub time: i64,
    pub band: u16,
    /// Seconds of the interval that fell under the gap cap (`min(gap, max_gap_secs)`).
    pub credited: u64,
}

#[event]
pub struct BandsUnlocked {
    pub from_band: u16,
    pub to_band: u16,
}

#[event]
pub struct PeriodSettled {
    pub p: u32,
    pub take: u64,
    pub pool: u64,
    pub entitlement: u64,
    pub event_share: u64,
}

#[event]
pub struct RentClaimed {
    pub user: Pubkey,
    pub p: u32,
    pub i: u16,
    pub amount: u64,
}

#[event]
pub struct RefundWithdrawn {
    pub user: Pubkey,
    pub amount: u64,
}

#[event]
pub struct PeriodSwept {
    pub p: u32,
    pub amount: u64,
}

#[event]
pub struct TreasuryWithdrawn {
    pub amount: u64,
}

#[event]
pub struct PausedSet {
    pub paused: bool,
}
