//! Compile-time rule parameters for the `solana-devnet` deployment.
//!
//! Security doc 3.6: the take, lock fee and raise bounds are compile-time constants checked
//! against `rulebook/params/solana-devnet.json` (see `tests/solana-vectors`), so the admin
//! cannot change them. `admin_initialize` copies them into `Config` for clients to read.

use anchor_lang::prelude::*;

use crate::state::{BandParams, BidderDiscount, DistanceDiscount, Params, RaiseParams};

pub const CONFIG_SEED: &[u8] = b"config";
pub const ESCROW_SEED: &[u8] = b"escrow";
pub const PERIOD_SEED: &[u8] = b"period";
pub const SLOT_SEED: &[u8] = b"slot";
pub const PLAYER_SEED: &[u8] = b"player";

/// `rulebook/VERSION`, stored in `Config.rulebook_version`.
pub const RULEBOOK_VERSION: &str = "1.0.0";

/// Basis-point denominator.
pub const BPS: u64 = 10_000;

/// Demo USDC decimals (`rulebook/params/solana-devnet.json` `usdc.decimals`).
pub const USDC_DECIMALS: u8 = 6;

/// Chainlink OCR2 store program that owns every feed account.
pub const CHAINLINK_STORE_PROGRAM_ID: Pubkey =
    pubkey!("HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny");

/// Chainlink BTC/USD feed account on devnet. Fixed here and in `Config.oracle_feed`; no
/// instruction can change it.
pub const ORACLE_FEED: Pubkey = pubkey!("6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe");

/// Required feed decimals.
pub const ORACLE_DECIMALS: u8 = 8;

/// Mirrors `rulebook/params/solana-devnet.json`.
pub const PARAMS: Params = Params {
    genesis: 1_795_824_000,
    period_len: 3_600,
    open_ahead_periods: 24,
    lock_window_secs: 600,
    min_bid: 1_000_000,
    raise: RaiseParams {
        max_raise_bps: 1_000,
        bidder_discount_bps: [
            BidderDiscount { count: 2, bps: 125 },
            BidderDiscount { count: 3, bps: 250 },
        ],
        distance_discount_bps: [
            DistanceDiscount {
                max_distance: 10,
                bps: 250,
            },
            DistanceDiscount {
                max_distance: 50,
                bps: 125,
            },
        ],
    },
    lock_multiplier_bps: 12_000,
    lock_fee_bps: 500,
    take_bps: 1_000,
    max_gap_secs: 60,
    max_staleness_secs: 30,
    sweep_delay_secs: 604_800,
    bands: BandParams {
        p0: crate::bands::P0_U64,
        r: crate::bands::R_U64,
        scale: crate::bands::SCALE_U64,
        band_count: crate::bands::BAND_COUNT_U64,
    },
};
