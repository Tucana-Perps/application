// Parses the faucet mint authority secret from its env var. The value is never logged, echoed in
// errors, or returned to a client: errors say only *that* parsing failed.

import { getBase58Encoder } from "@solana/kit";

export class SecretKeyFormatError extends Error {
  constructor() {
    super("FAUCET_MINT_AUTHORITY is not a 64-byte keypair (JSON byte array or base58)");
    this.name = "SecretKeyFormatError";
  }
}

/** Accepts a solana-keygen JSON byte array ("[12,34,...]") or a base58 string; returns 64 bytes. */
export function parseSecretKey(value: string): Uint8Array {
  const v = value.trim();
  let bytes: Uint8Array;
  try {
    if (v.startsWith("[")) {
      const arr: unknown = JSON.parse(v);
      if (!Array.isArray(arr) || !arr.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) throw new SecretKeyFormatError();
      bytes = Uint8Array.from(arr as number[]);
    } else {
      bytes = Uint8Array.from(getBase58Encoder().encode(v));
    }
  } catch {
    throw new SecretKeyFormatError();
  }
  if (bytes.length !== 64) throw new SecretKeyFormatError();
  return bytes;
}
