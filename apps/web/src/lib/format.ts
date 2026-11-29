// Shared formatting helpers. Money and prices are bigint fixed point and are formatted without
// ever going through a float, so what the UI shows is exactly what the program would compute.

export const USDC_DECIMALS = 6;
export const PRICE_DECIMALS = 8;

export type Rounding = "floor" | "ceil" | "half";

const pow10 = (n: number) => 10n ** BigInt(n);

/** Rescales a non-negative fixed-point integer from `from` decimals to `to` decimals. */
function rescale(abs: bigint, from: number, to: number, rounding: Rounding): bigint {
  if (to >= from) return abs * pow10(to - from);
  const div = pow10(from - to);
  const q = abs / div;
  const r = abs % div;
  if (r === 0n) return q;
  if (rounding === "ceil") return q + 1n;
  if (rounding === "half") return r * 2n >= div ? q + 1n : q;
  return q;
}

function group(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Formats a fixed-point integer `value` with `decimals` decimals, showing `display` decimals.
 * Rounding applies to the magnitude (floor never overstates a balance, ceil never understates a cost).
 */
export function formatFixed(
  value: bigint,
  decimals: number,
  display: number,
  { rounding = "floor", grouping = true }: { rounding?: Rounding; grouping?: boolean } = {},
): string {
  const negative = value < 0n;
  const scaled = rescale(negative ? -value : value, decimals, display, rounding);
  const s = scaled.toString().padStart(display + 1, "0");
  const intPart = s.slice(0, s.length - display);
  const frac = display > 0 ? "." + s.slice(s.length - display) : "";
  const body = (grouping ? group(intPart) : intPart) + frac;
  return negative && scaled !== 0n ? `-${body}` : body;
}

export interface UsdcFormat {
  decimals?: number;
  rounding?: Rounding;
  /** Append " USDC". */
  unit?: boolean;
}

/** micro-USDC → "1,234.56" (floor by default). */
export function formatUsdc(micro: bigint, { decimals = 2, rounding = "floor", unit = false }: UsdcFormat = {}): string {
  const s = formatFixed(micro, USDC_DECIMALS, decimals, { rounding });
  return unit ? `${s} USDC` : s;
}

/** Compact USDC for dense grid cells: 9.99, 12.4, 1.2k, 3.4M (floor). */
export function formatUsdcCompact(micro: bigint): string {
  const abs = micro < 0n ? -micro : micro;
  const sign = micro < 0n ? "-" : "";
  if (abs < 10_000_000n) return sign + formatFixed(abs, USDC_DECIMALS, 2);
  if (abs < 1_000_000_000n) return sign + formatFixed(abs, USDC_DECIMALS, 1);
  if (abs < 1_000_000_000_000n) return sign + formatFixed(abs, USDC_DECIMALS + 3, 1) + "k";
  return sign + formatFixed(abs, USDC_DECIMALS + 6, 1) + "M";
}

/**
 * Parses a user-typed USDC amount ("12", "12.5", "1,000.000001") into micro-USDC.
 * Returns null for anything that is not a non-negative amount with at most 6 decimals.
 */
export function parseUsdc(text: string): bigint | null {
  const t = text.trim().replace(/,/g, "");
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(t)) return null;
  const [i = "", f = ""] = t.split(".");
  if (f.length > USDC_DECIMALS) return null;
  const micro = BigInt(i || "0") * pow10(USDC_DECIMALS) + BigInt((f + "000000").slice(0, USDC_DECIMALS));
  return micro;
}

/** Price in 1e-8 USD → "$59,173.90". */
export function formatPrice(price: bigint, decimals = 2, rounding: Rounding = "floor"): string {
  return "$" + formatFixed(price, PRICE_DECIMALS, decimals, { rounding });
}

/** Basis points → "6.25%". */
export function formatBps(bps: bigint, decimals = 2): string {
  return formatFixed(bps, 2, decimals) + "%";
}

/** "7xKqAbCd…Wxyz9fAb" → "7xKq…9fAb". */
export function shortAddress(address: string, head = 4, tail = 4): string {
  if (address.length <= head + tail + 1) return address;
  return `${address.slice(0, head)}…${address.slice(-tail)}`;
}

function toSecs(secs: bigint | number): number {
  const n = typeof secs === "bigint" ? Number(secs) : secs;
  return Math.max(0, Math.floor(n));
}

/** Human countdown: "1d 02h", "2h 14m", "14m 05s", "42s". Negative values clamp to "0s". */
export function formatCountdown(secs: bigint | number): string {
  const s = toSecs(secs);
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const two = (n: number) => n.toString().padStart(2, "0");
  if (d > 0) return `${d}d ${two(h)}h`;
  if (h > 0) return `${h}h ${two(m)}m`;
  if (m > 0) return `${m}m ${two(sec)}s`;
  return `${sec}s`;
}

/** Clock-style countdown for short windows: "08:42", "1:02:03". */
export function formatClock(secs: bigint | number): string {
  const s = toSecs(secs);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const two = (n: number) => n.toString().padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
}

const timeFormatters = new Map<string, Intl.DateTimeFormat>();
function timeFormatter(timeZone: string | undefined, withDate: boolean): Intl.DateTimeFormat {
  const key = `${timeZone ?? "local"}|${withDate}`;
  let f = timeFormatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      ...(withDate ? { day: "2-digit", month: "short" } : {}),
      ...(timeZone ? { timeZone } : {}),
    });
    timeFormatters.set(key, f);
  }
  return f;
}

/** Unix seconds → "14:00" (local time unless a timeZone such as "UTC" is given). */
export function formatHour(unix: bigint, timeZone?: string): string {
  return timeFormatter(timeZone, false).format(new Date(Number(unix) * 1000));
}

/** Unix seconds → "28 Nov, 14:00". */
export function formatDateTime(unix: bigint, timeZone?: string): string {
  return timeFormatter(timeZone, true).format(new Date(Number(unix) * 1000));
}

/** Seconds as a share of a period: 1800 of 3600 → "50.0%". */
export function formatShare(part: bigint, whole: bigint, decimals = 1): string {
  if (whole === 0n) return "0%";
  return formatFixed((part * 10n ** BigInt(2 + decimals)) / whole, decimals, decimals) + "%";
}

/** How another player is shown: their shortened address. */
export function who(user: string): string {
  return shortAddress(user);
}
