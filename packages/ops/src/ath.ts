// ATH seed (design spec section 6): the highest BTC price on record before launch, from
// Hyperliquid's daily candles (candleSnapshot, interval 1d, field `h`), as a band index.
// Pure functions only, so the conversion and band can be unit tested without the network.
import { band, lower, type BandParams } from "@priceland/engine";

/** Oracle price units: Chainlink BTC/USD on Solana has 8 decimals (rulebook/params oracle.decimals). */
export const PRICE_DECIMALS = 8;

/** One Hyperliquid candle, as the info endpoint returns it (numbers are decimal strings). */
export interface Candle {
  /** Open time, ms since the epoch. */
  t: number;
  /** Close time, ms since the epoch. */
  T: number;
  s: string;
  i: string;
  o: string;
  c: string;
  h: string;
  l: string;
  v: string;
  n: number;
}

const DECIMAL = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/;

/**
 * Converts a non-negative decimal string ("126297.5") into an integer number of 10^-decimals
 * units, exactly (no floating point). Extra fractional digits are rounded down, which matches
 * how a price is compared with band lower bounds (lower(i) ≤ price).
 */
export function decimalToUnits(value: string, decimals: number = PRICE_DECIMALS): bigint {
  if (!Number.isInteger(decimals) || decimals < 0) throw new Error(`bad decimals ${decimals}`);
  const m = DECIMAL.exec(value.trim());
  if (!m) throw new Error(`not a non-negative decimal number: ${JSON.stringify(value)}`);
  const whole = m[1] as string;
  const frac = (m[2] ?? "").slice(0, decimals).padEnd(decimals, "0");
  return BigInt(whole + frac);
}

/** Formats 10^-decimals units back as a decimal string with all `decimals` digits. */
export function unitsToDecimal(units: bigint, decimals: number = PRICE_DECIMALS): string {
  const neg = units < 0n;
  const s = (neg ? -units : units).toString().padStart(decimals + 1, "0");
  const out = decimals === 0 ? s : `${s.slice(0, -decimals)}.${s.slice(-decimals)}`;
  return neg ? `-${out}` : out;
}

/** Formats 10^-8 units as US dollars with cents ("$126,297.00"), for the sign-off summary. */
export function formatUsd(units: bigint): string {
  const cents = units / 1_000_000n; // floor to cents
  const dollars = (cents / 100n).toLocaleString("en-US");
  return `$${dollars}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** The candle with the highest `h` (the earliest one on a tie). Throws on an empty list. */
export function maxHighCandle(candles: readonly Candle[]): Candle {
  let best: Candle | undefined;
  let bestUnits = -1n;
  for (const c of candles) {
    const u = decimalToUnits(c.h);
    if (u > bestUnits) {
      best = c;
      bestUnits = u;
    }
  }
  if (!best) throw new Error("no candles");
  return best;
}

export interface AthSeed {
  /** The `h` field of the highest candle, as Hyperliquid returned it. */
  maxHigh: string;
  /** maxHigh in 10^-8 USD units. */
  price: bigint;
  /** UTC date (YYYY-MM-DD) of the candle's open time. */
  date: string;
  candleOpenTime: number;
  /** band(price): the value passed to admin_initialize as ath_band_seed. */
  band: number;
  /** lower(band) ≤ price < lower(band + 1). */
  bandLower: bigint;
  bandUpper: bigint;
  candleCount: number;
  firstCandleDate: string;
  lastCandleDate: string;
}

export function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Computes the seed from the candles: max high → 10^-8 units → band (with the engine). */
export function computeAthSeed(candles: readonly Candle[], bands: BandParams): AthSeed {
  const best = maxHighCandle(candles);
  const price = decimalToUnits(best.h);
  const b = band(bands, price);
  if (b === null) {
    throw new Error(`max high ${best.h} is outside the band range [lower(0), lower(bandCount))`);
  }
  let first = Infinity;
  let last = -Infinity;
  for (const c of candles) {
    first = Math.min(first, c.t);
    last = Math.max(last, c.t);
  }
  return {
    maxHigh: best.h,
    price,
    date: utcDate(best.t),
    candleOpenTime: best.t,
    band: Number(b),
    bandLower: lower(bands, b),
    bandUpper: lower(bands, b + 1n),
    candleCount: candles.length,
    firstCandleDate: utcDate(first),
    lastCandleDate: utcDate(last),
  };
}

/** The reviewed seed file (rulebook/params/ath-seed.<deployment>.json). Values are strings or numbers, never bigint. */
export interface AthSeedFile {
  deployment: string;
  note: string;
  source: { api: string; request: unknown; fetchedAt: string; candleCount: number; firstCandle: string; lastCandle: string };
  maxHigh: string;
  maxHighDate: string;
  maxHighCandleOpenTime: number;
  price: string;
  priceDecimals: number;
  athBandSeed: number;
  bandLower: string;
  bandUpper: string;
  bands: { p0: string; r: string; scale: string; bandCount: string };
  signedOff: { by: string; at: string };
}

/**
 * Checks a seed file against the band params: the band must be in range and equal band(price),
 * and price must lie in [bandLower, bandUpper). Returns the band. Throws with a reason otherwise.
 */
export function verifyAthSeedFile(file: AthSeedFile, bands: BandParams): number {
  const fail = (why: string): never => {
    throw new Error(`ath seed file rejected: ${why}`);
  };
  if (!file.signedOff?.by || !file.signedOff?.at) fail("signedOff.by / signedOff.at are missing (re-run ath-seed with --write --signed-off-by)");
  const b = file.bands;
  if (
    b?.p0 !== bands.p0.toString() ||
    b?.r !== bands.r.toString() ||
    b?.scale !== bands.scale.toString() ||
    b?.bandCount !== bands.bandCount.toString()
  ) {
    fail("band params differ from rulebook/params");
  }
  if (file.priceDecimals !== PRICE_DECIMALS) fail(`priceDecimals must be ${PRICE_DECIMALS}`);
  if (!/^[0-9]+$/.test(file.price ?? "")) fail("price must be a decimal integer string");
  const price = BigInt(file.price);
  if (decimalToUnits(file.maxHigh) !== price) fail("price does not equal maxHigh in 10^-8 units");
  const computed = band(bands, price);
  if (computed === null) fail("price is outside the band range");
  if (!Number.isInteger(file.athBandSeed) || BigInt(file.athBandSeed) !== computed) {
    fail(`athBandSeed ${file.athBandSeed} is not band(price) = ${computed}`);
  }
  if (lower(bands, computed as bigint).toString() !== file.bandLower) fail("bandLower is not lower(band)");
  if (lower(bands, (computed as bigint) + 1n).toString() !== file.bandUpper) fail("bandUpper is not lower(band + 1)");
  if (file.athBandSeed < 0 || file.athBandSeed > 0xffff) fail("athBandSeed does not fit u16");
  return file.athBandSeed;
}
