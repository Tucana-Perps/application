"""Band bounds, written straight from rulebook/CONTRACT.md "Bands".

Used only to choose checkpoint prices for the core vectors. It is not part of
any implementation. Run with `python3 -I bands.py <price|i>` (see main()).
"""

import sys

S = 10**18
R = 1_001_000_000_000_000_000  # 1.001 * S
P0 = 100_000_000_000  # $1,000 in 1e-8 USD
BAND_COUNT = 9216


def pow_r(i: int) -> int:
    """R^i in fixed point (scale S), exponentiation by squaring, floor at every step."""
    result = S
    base = R
    while i > 0:
        if i & 1:
            result = result * base // S
        base = base * base // S
        i >>= 1
    return result


def lower(i: int) -> int:
    return P0 * pow_r(i) // S


def band(price: int):
    """Largest i in [0, BAND_COUNT) with lower(i) <= price, or None if undefined."""
    if price < lower(0) or price >= lower(BAND_COUNT):
        return None
    lo, hi = 0, BAND_COUNT - 1
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if lower(mid) <= price:
            lo = mid
        else:
            hi = mid - 1
    return lo


def mid_price(i: int) -> int:
    """A price well inside band i: halfway between lower(i) and lower(i+1)."""
    return (lower(i) + lower(i + 1)) // 2


def main(argv):
    if len(argv) == 3 and argv[1] == "band":
        print(band(int(argv[2])))
    elif len(argv) == 3 and argv[1] == "lower":
        i = int(argv[2])
        print(lower(i), lower(i + 1), mid_price(i))
    else:
        print("usage: bands.py band <price> | lower <i>")


if __name__ == "__main__":
    main(sys.argv)
