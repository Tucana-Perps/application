//! Chainlink OCR2 feed adapter (direct account read, no CPI).
//!
//! The `chainlink_solana` crate (2.0.8, the latest) depends on `solana-program ^2`, the Solana
//! 2.x crate line, while Anchor 1.1 is built on the 3.x line and forbids `solana-program` as a
//! project dependency. So this module decodes the same account layout by hand. It mirrors
//! `chainlink_solana::v2::read_feed_v2` exactly:
//!
//! ```text
//! offset  size  field
//!      0     8  discriminator = sha256("account:Transmissions")[..8]
//!      8     1  version
//!      9     1  state
//!     10    32  owner
//!     42    32  proposed_owner
//!     74    32  writer
//!    106    32  description
//!    138     1  decimals
//!    139     4  flagging_threshold (u32 LE)
//!    143     4  latest_round_id    (u32 LE)
//!    147     1  granularity
//!    148     4  live_length        (u32 LE), must be 1
//!    152     4  live_cursor
//!    156     4  historical_cursor
//!    200    48  live transmission [0]: slot u64, timestamp u32, pad u32, answer i128, pad 16
//! ```
//!
//! The decoder is checked against a snapshot of the real devnet BTC/USD account in
//! `tests/solana-vectors/fixtures/chainlink-btc-usd-devnet.json`.

use anchor_lang::prelude::*;

use crate::constants::{CHAINLINK_STORE_PROGRAM_ID, ORACLE_DECIMALS};
use crate::errors::PricelandError;

pub const TRANSMISSIONS_DISCRIMINATOR: [u8; 8] = [96, 179, 69, 66, 128, 129, 73, 117];
pub const HEADER_SIZE: usize = 192;
pub const TRANSMISSION_SIZE: usize = 48;
pub const FEED_MIN_LEN: usize = 8 + HEADER_SIZE + TRANSMISSION_SIZE;

pub const DECIMALS_OFFSET: usize = 138;
pub const LATEST_ROUND_ID_OFFSET: usize = 143;
pub const LIVE_LENGTH_OFFSET: usize = 148;
pub const TRANSMISSION_OFFSET: usize = 8 + HEADER_SIZE;
pub const TIMESTAMP_OFFSET: usize = TRANSMISSION_OFFSET + 8;
pub const ANSWER_OFFSET: usize = TRANSMISSION_OFFSET + 16;

/// A validated observation from the feed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Observation {
    /// Price in 1e-8 USD.
    pub price: u64,
    /// Round timestamp, Unix seconds.
    pub time: i64,
}

fn read_u32(data: &[u8], offset: usize) -> Result<u32> {
    let bytes: [u8; 4] = data
        .get(offset..offset + 4)
        .and_then(|s| s.try_into().ok())
        .ok_or(PricelandError::OracleWrongAccount)?;
    Ok(u32::from_le_bytes(bytes))
}

fn read_i128(data: &[u8], offset: usize) -> Result<i128> {
    let bytes: [u8; 16] = data
        .get(offset..offset + 16)
        .and_then(|s| s.try_into().ok())
        .ok_or(PricelandError::OracleWrongAccount)?;
    Ok(i128::from_le_bytes(bytes))
}

/// Reads and validates the latest round. Checks, in order: the account is the configured feed
/// (`OracleWrongAccount`), it is owned by the Chainlink store program (`OracleWrongOwner`), its
/// layout is a single-transmission feed with at least one round (`OracleWrongAccount`),
/// `decimals == 8` (`OracleBadDecimals`), `answer > 0` (`OracleBadAnswer`), and the answer fits
/// `u64` (`MathOverflow`). The owner is checked on every read and never stored.
pub fn read_feed(feed: &AccountInfo, expected_feed: &Pubkey) -> Result<Observation> {
    require_keys_eq!(*feed.key, *expected_feed, PricelandError::OracleWrongAccount);
    require_keys_eq!(
        *feed.owner,
        CHAINLINK_STORE_PROGRAM_ID,
        PricelandError::OracleWrongOwner
    );

    let data = feed.try_borrow_data()?;
    require!(
        data.len() >= FEED_MIN_LEN && data[..8] == TRANSMISSIONS_DISCRIMINATOR,
        PricelandError::OracleWrongAccount
    );
    require!(
        read_u32(&data, LIVE_LENGTH_OFFSET)? == 1,
        PricelandError::OracleWrongAccount
    );
    require!(
        read_u32(&data, LATEST_ROUND_ID_OFFSET)? != 0,
        PricelandError::OracleWrongAccount
    );

    require!(
        data[DECIMALS_OFFSET] == ORACLE_DECIMALS,
        PricelandError::OracleBadDecimals
    );

    let answer = read_i128(&data, ANSWER_OFFSET)?;
    require!(answer > 0, PricelandError::OracleBadAnswer);
    let price = u64::try_from(answer).map_err(|_| PricelandError::MathOverflow)?;
    let time = i64::from(read_u32(&data, TIMESTAMP_OFFSET)?);

    Ok(Observation { price, time })
}
