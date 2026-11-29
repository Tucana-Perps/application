//! Checked integer helpers. Products use `u128`/`i128`; any result that does not fit `u64`
//! fails with `MathOverflow` (CONTRACT "Conventions"). No `as` casts.

use anchor_lang::prelude::*;

use crate::constants::BPS;
use crate::errors::PricelandError;
use crate::state::{LastObs, Params};

fn overflow() -> Error {
    PricelandError::MathOverflow.into()
}

/// `floor(a * b / d)`.
pub fn mul_div_floor(a: u64, b: u64, d: u64) -> Result<u64> {
    let num = u128::from(a)
        .checked_mul(u128::from(b))
        .ok_or_else(overflow)?;
    let q = num.checked_div(u128::from(d)).ok_or_else(overflow)?;
    u64::try_from(q).map_err(|_| overflow())
}

/// `ceil(a * b / d)`.
pub fn mul_div_ceil(a: u64, b: u64, d: u64) -> Result<u64> {
    let num = u128::from(a)
        .checked_mul(u128::from(b))
        .ok_or_else(overflow)?;
    let den = u128::from(d);
    let q = num.checked_div(den).ok_or_else(overflow)?;
    let q = if num % den == 0 { q } else { q.checked_add(1).ok_or_else(overflow)? };
    u64::try_from(q).map_err(|_| overflow())
}

pub fn add(a: u64, b: u64) -> Result<u64> {
    a.checked_add(b).ok_or_else(overflow)
}

pub fn sub(a: u64, b: u64) -> Result<u64> {
    a.checked_sub(b).ok_or_else(overflow)
}

/// `T(p) = genesis + p * period_len`, in `i128` so it compares with any `i64` clock value.
pub fn period_start(params: &Params, p: u32) -> Result<i128> {
    i128::from(p)
        .checked_mul(i128::from(params.period_len))
        .and_then(|x| x.checked_add(i128::from(params.genesis)))
        .ok_or_else(overflow)
}

/// `open_ahead_periods * period_len`.
pub fn open_ahead_secs(params: &Params) -> Result<i128> {
    i128::from(params.open_ahead_periods)
        .checked_mul(i128::from(params.period_len))
        .ok_or_else(overflow)
}

/// `raiseBps = maxRaiseBps - bidderDiscount - distanceDiscount` (CONTRACT `Bid`).
/// `bidder_count` is the slot's count before this bid.
pub fn raise_bps(params: &Params, bidder_count: u8, i: u16, last_obs: &Option<LastObs>) -> Result<u64> {
    let raise = &params.raise;

    // Largest `count` threshold that the bidder count reaches.
    let mut bidder_discount = 0u64;
    for step in raise.bidder_discount_bps.iter() {
        if u64::from(bidder_count) >= step.count {
            bidder_discount = step.bps;
        }
    }

    // First distance threshold that the distance is within; no discount without a checkpoint.
    let mut distance_discount = 0u64;
    if let Some(obs) = last_obs {
        let d = u64::from(i.abs_diff(obs.band));
        for step in raise.distance_discount_bps.iter() {
            if d <= step.max_distance {
                distance_discount = step.bps;
                break;
            }
        }
    }

    sub(sub(raise.max_raise_bps, bidder_discount)?, distance_discount)
}

/// Minimum next bid over `top`: `ceil(top * (10000 + raise_bps) / 10000)`.
pub fn min_next_bid(top: u64, raise_bps: u64) -> Result<u64> {
    mul_div_ceil(top, add(BPS, raise_bps)?, BPS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::constants::PARAMS;

    #[test]
    fn rounding() {
        assert_eq!(mul_div_ceil(10_000_000, 12_000, BPS).unwrap(), 12_000_000);
        assert_eq!(mul_div_ceil(1, 12_000, BPS).unwrap(), 2);
        assert_eq!(mul_div_floor(1, 12_000, BPS).unwrap(), 1);
        assert_eq!(mul_div_ceil(12_000_000, 500, BPS).unwrap(), 600_000);
        assert_eq!(mul_div_ceil(12_000_001, 500, BPS).unwrap(), 600_001);
        assert!(mul_div_floor(u64::MAX, 2, 1).is_err());
        assert!(mul_div_ceil(u64::MAX, 10_001, BPS).is_err());
    }

    #[test]
    fn raise_table() {
        let near = Some(LastObs { time: 0, price: 0, band: 100 });
        // Spec example: 5 bands from price, 3 bidders -> 5%.
        assert_eq!(raise_bps(&PARAMS, 3, 105, &near).unwrap(), 500);
        // One bidder, far away -> 10%.
        assert_eq!(raise_bps(&PARAMS, 1, 400, &near).unwrap(), 1_000);
        // Two bidders, distance 11..=50 -> 1000 - 125 - 125.
        assert_eq!(raise_bps(&PARAMS, 2, 150, &near).unwrap(), 750);
        assert_eq!(raise_bps(&PARAMS, 2, 50, &near).unwrap(), 750);
        assert_eq!(raise_bps(&PARAMS, 2, 49, &near).unwrap(), 875);
        assert_eq!(raise_bps(&PARAMS, 1, 110, &near).unwrap(), 750);
        assert_eq!(raise_bps(&PARAMS, 1, 111, &near).unwrap(), 875);
        // No checkpoint yet: no distance discount.
        assert_eq!(raise_bps(&PARAMS, 3, 100, &None).unwrap(), 750);
        assert_eq!(min_next_bid(1_000_000, 1_000).unwrap(), 1_100_000);
        assert_eq!(min_next_bid(1_000_001, 500).unwrap(), 1_050_002);
    }
}
