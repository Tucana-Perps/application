//! Band geometry, exactly as `rulebook/CONTRACT.md` "Bands" (spec 3.3).
//!
//! - `S = 10^18`, `R = 1.001 * S`, `P0 = 100_000_000_000` ($1,000 in 1e-8 USD).
//! - `pow(i)`: exponentiation by squaring from the least significant bit, starting at
//!   `result = S`, `base = R`; a set bit does `result = floor(result * base / S)`, then
//!   `base = floor(base * base / S)`. Every multiply uses a 256-bit intermediate.
//! - `lower(i) = floor(P0 * pow(i) / S)`.
//! - `band(price)` is the largest `i < BAND_COUNT` with `lower(i) <= price`; undefined when
//!   `price < lower(0)` or `price >= lower(BAND_COUNT)`.
//!
//! The successive bases `R^(2^k)` do not depend on `i`, so they are computed once at compile
//! time (`BASES`) with the same `floor(base * base / S)` steps. `pow(i)` multiplies the bases of
//! the set bits of `i` in least-significant-first order, which is the contract's algorithm.

pub const SCALE: u128 = 1_000_000_000_000_000_000;
pub const R: u128 = 1_001_000_000_000_000_000;
pub const P0: u128 = 100_000_000_000;
pub const BAND_COUNT: u16 = 9_216;

pub const SCALE_U64: u64 = 1_000_000_000_000_000_000;
pub const R_U64: u64 = 1_001_000_000_000_000_000;
pub const P0_U64: u64 = 100_000_000_000;
pub const BAND_COUNT_U64: u64 = 9_216;

/// Bits needed for any `i` in `[0, BAND_COUNT]` (9216 < 2^14).
const BITS: usize = 14;

const LOW64: u128 = 0xFFFF_FFFF_FFFF_FFFF;

/// `floor(a * b / SCALE)` with an exact 256-bit intermediate. `None` if the result does not
/// fit `u128`.
pub const fn mul_div_scale(a: u128, b: u128) -> Option<u128> {
    // 128 x 128 -> 256 bit product as four 64-bit limbs [l3, l2, l1, l0].
    let a0 = a & LOW64;
    let a1 = a >> 64;
    let b0 = b & LOW64;
    let b1 = b >> 64;
    let p00 = a0 * b0;
    let p01 = a0 * b1;
    let p10 = a1 * b0;
    let p11 = a1 * b1;
    let mid = (p00 >> 64) + (p01 & LOW64) + (p10 & LOW64);
    let l0 = p00 & LOW64;
    let l1 = mid & LOW64;
    // Cannot overflow: the full product is below 2^256.
    let hi = p11 + (p01 >> 64) + (p10 >> 64) + (mid >> 64);
    let l2 = hi & LOW64;
    let l3 = hi >> 64;

    // Long division by SCALE (< 2^64), one 64-bit limb at a time. Each partial dividend is
    // `rem * 2^64 + limb` with `rem < SCALE`, so each quotient limb is below 2^64.
    let q3 = l3 / SCALE;
    let mut rem = l3 % SCALE;
    let cur = (rem << 64) | l2;
    let q2 = cur / SCALE;
    rem = cur % SCALE;
    let cur = (rem << 64) | l1;
    let q1 = cur / SCALE;
    rem = cur % SCALE;
    let cur = (rem << 64) | l0;
    let q0 = cur / SCALE;
    if q3 != 0 || q2 != 0 {
        return None;
    }
    Some((q1 << 64) | q0)
}

const fn compute_bases() -> [u128; BITS] {
    let mut bases = [0u128; BITS];
    bases[0] = R;
    let mut k = 1;
    while k < BITS {
        bases[k] = match mul_div_scale(bases[k - 1], bases[k - 1]) {
            Some(v) => v,
            None => panic!("band base overflow"),
        };
        k += 1;
    }
    bases
}

/// `BASES[k] = R^(2^k)` in fixed point, built with the contract's squaring steps.
pub const BASES: [u128; BITS] = compute_bases();

/// `R^i` in fixed point (scale `S`), for `i <= BAND_COUNT`.
pub fn pow_fixed(i: u16) -> Option<u128> {
    if i > BAND_COUNT {
        return None;
    }
    let mut result = SCALE;
    let mut rest = i;
    let mut k = 0usize;
    while rest != 0 {
        if rest & 1 == 1 {
            result = mul_div_scale(result, *BASES.get(k)?)?;
        }
        rest >>= 1;
        k += 1;
    }
    Some(result)
}

/// Lower bound of band `i` in 1e-8 USD, for `i <= BAND_COUNT`.
pub fn lower(i: u16) -> Option<u64> {
    let scaled = P0.checked_mul(pow_fixed(i)?)? / SCALE;
    u64::try_from(scaled).ok()
}

/// `floor(P0 * x / S)` for a fixed-point factor `x`.
fn price_of(x: u128) -> Option<u128> {
    Some(P0.checked_mul(x)? / SCALE)
}

/// The band holding `price`, or `None` when the price is outside `[lower(0), lower(BAND_COUNT))`.
///
/// A greedy pass over `BASES` from the top bit finds the band to within rounding; the result is
/// then corrected with exact `lower` evaluations until `lower(i) <= price < lower(i + 1)`.
/// `lower` is strictly increasing (a host test checks every band), so that `i` is the largest
/// index with `lower(i) <= price`, as the contract defines.
pub fn band(price: u64) -> Option<u16> {
    if price < lower(0)? || price >= lower(BAND_COUNT)? {
        return None;
    }
    let target = u128::from(price);

    let mut i: u16 = 0;
    let mut acc = SCALE;
    let mut k = BITS;
    while k > 0 {
        k -= 1;
        let step: u16 = 1 << k;
        let cand = i | step;
        if cand < BAND_COUNT {
            let next = mul_div_scale(acc, BASES[k])?;
            if price_of(next)? <= target {
                i = cand;
                acc = next;
            }
        }
    }

    while i > 0 && lower(i)? > price {
        i -= 1;
    }
    while i + 1 < BAND_COUNT && lower(i + 1)? <= price {
        i += 1;
    }
    Some(i)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Expected values computed with Python big ints using the exact contract algorithm
    // (exponentiation by squaring from the least significant bit, floor at every step).
    #[test]
    fn lower_known_values() {
        assert_eq!(lower(0), Some(100_000_000_000));
        assert_eq!(lower(1), Some(100_100_000_000));
        assert_eq!(lower(2), Some(100_200_100_000));
        assert_eq!(lower(3), Some(100_300_300_100));
        assert_eq!(lower(100), Some(110_511_569_772));
        assert_eq!(lower(1000), Some(271_692_393_223));
        assert_eq!(lower(4096), Some(5_997_653_271_575));
        assert_eq!(lower(4100), Some(6_021_679_894_578));
        assert_eq!(lower(8191), Some(359_359_088_571_874));
        assert_eq!(lower(8192), Some(359_718_447_660_446));
        assert_eq!(lower(9215), Some(1_000_055_198_911_978));
        assert_eq!(lower(9216), Some(1_001_055_254_110_890));
        assert_eq!(lower(9217), None);
    }

    #[test]
    fn pow_known_values() {
        assert_eq!(pow_fixed(0), Some(1_000_000_000_000_000_000));
        assert_eq!(pow_fixed(4100), Some(60_216_798_945_784_068_994));
        assert_eq!(pow_fixed(9216), Some(10_010_552_541_108_907_868_081));
    }

    #[test]
    fn bases_match_reference() {
        assert_eq!(BASES[0], 1_001_000_000_000_000_000);
        assert_eq!(BASES[1], 1_002_001_000_000_000_000);
        assert_eq!(BASES[2], 1_004_006_004_001_000_000);
        assert_eq!(BASES[3], 1_008_028_056_070_056_028);
        assert_eq!(BASES[10], 2_782_885_505_654_770_151);
        assert_eq!(BASES[11], 7_744_451_737_583_405_750);
        assert_eq!(BASES[12], 59_976_532_715_758_632_517);
        assert_eq!(BASES[13], 3_597_184_476_604_465_567_174);
    }

    #[test]
    fn mul_div_scale_matches_naive_when_small() {
        let cases: [(u128, u128); 5] = [
            (0, 0),
            (SCALE, SCALE),
            (R, R),
            (123_456_789_012_345_678_901, 987_654_321),
            (u128::from(u64::MAX), u128::from(u64::MAX)),
        ];
        for (a, b) in cases {
            if let Some(prod) = a.checked_mul(b) {
                assert_eq!(mul_div_scale(a, b), Some(prod / SCALE));
            }
        }
        // Large operands: (2^127) * (2^127) / 1e18 does not fit u128.
        assert_eq!(mul_div_scale(1u128 << 127, 1u128 << 127), None);
        // 256-bit intermediate: 1e30 * 1e30 / 1e18 = 1e42 overflows; 1e25 * 1e25 / 1e18 = 1e32.
        let e25 = 10_000_000_000_000_000_000_000_000u128;
        assert_eq!(
            mul_div_scale(e25, e25),
            Some(100_000_000_000_000_000_000_000_000_000_000u128)
        );
    }

    #[test]
    fn lower_strictly_increasing_and_checksum() {
        // Checksum over every lower(i), i in [0, 9216], computed with the Python reference.
        let mut prev = 0u64;
        let mut acc: u64 = 0;
        for i in 0..=BAND_COUNT {
            let v = lower(i).unwrap();
            assert!(v > prev, "lower not increasing at {i}");
            prev = v;
            acc = acc.wrapping_mul(1_000_003).wrapping_add(v);
        }
        assert_eq!(acc, 16_410_276_841_160_551_920);
    }

    fn band_reference(price: u64) -> Option<u16> {
        if price < lower(0).unwrap() || price >= lower(BAND_COUNT).unwrap() {
            return None;
        }
        let (mut lo, mut hi) = (0u16, BAND_COUNT - 1);
        while lo < hi {
            let mid = lo + (hi - lo + 1) / 2;
            if lower(mid).unwrap() <= price {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        Some(lo)
    }

    #[test]
    fn band_matches_reference_at_every_boundary() {
        for i in 0..=BAND_COUNT {
            let l = lower(i).unwrap();
            for price in [l.saturating_sub(1), l, l + 1] {
                assert_eq!(band(price), band_reference(price), "price {price}");
            }
        }
        assert_eq!(band(0), None);
        assert_eq!(band(99_999_999_999), None);
        assert_eq!(band(100_000_000_000), Some(0));
        assert_eq!(band(1_001_055_254_110_889), Some(9215));
        assert_eq!(band(1_001_055_254_110_890), None);
        assert_eq!(band(u64::MAX), None);
        assert_eq!(band(5_917_390_000_000), Some(4082));
    }
}
