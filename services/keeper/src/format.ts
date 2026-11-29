import type { CheckpointAccounts, CreditedPiece } from "./planner.js";

/** 5922565000000n with 8 decimals → "59225.65000000" */
export function formatFixed(value: bigint, decimals: number): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(decimals, "0");
  return `${negative ? "-" : ""}${whole}${decimals > 0 ? `.${frac}` : ""}`;
}

export const LAMPORTS_PER_SOL = 1_000_000_000n;

/** Display-only conversion; comparisons stay in lamports. */
export function lamportsToSolNumber(lamports: bigint): number {
  return Number(formatFixed(lamports, 9));
}

export function formatPieces(pieces: CreditedPiece[]): string {
  return pieces.length === 0 ? "none" : pieces.map((x) => `p${x.p}:${x.secs}s`).join(",");
}

export function formatCheckpointAccounts(a: CheckpointAccounts): Record<string, string> {
  const out: Record<string, string> = { config: a.config, oracle: a.oracle, eventAuthority: a.eventAuthority };
  for (const { p, i, period, slot } of a.pairs) {
    out[`period[${p}]`] = period;
    out[`slot[${p},${i}]`] = slot;
  }
  return out;
}

export function isoTime(unixSeconds: bigint): string {
  return new Date(Number(unixSeconds) * 1000).toISOString();
}
