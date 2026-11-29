// PDA seeds from the technical architecture, section 1.1:
//   Config ["config"], Period ["period", p: u32 LE], Slot ["slot", p: u32 LE, i: u16 LE].
//
// TODO(codama): the generated client (packages/client-solana) will export findConfigPda /
// findPeriodPda / findSlotPda. Switch to those once it exists and keep the seed tests as a check.

import { getProgramDerivedAddress, getU16Encoder, getU32Encoder, type Address, type ReadonlyUint8Array } from "@solana/kit";

const utf8 = new TextEncoder();
const u32 = getU32Encoder();
const u16 = getU16Encoder();

export function configSeeds(): ReadonlyUint8Array[] {
  return [utf8.encode("config")];
}

export function periodSeeds(p: bigint): ReadonlyUint8Array[] {
  return [utf8.encode("period"), u32.encode(p)];
}

export function slotSeeds(p: bigint, i: bigint): ReadonlyUint8Array[] {
  return [utf8.encode("slot"), u32.encode(p), u16.encode(i)];
}

/** Caches PDAs per program; deriving one costs a few hashes and an on-curve check. */
export class PdaCache {
  private readonly cache = new Map<string, Promise<Address>>();

  constructor(readonly programId: Address) {}

  config(): Promise<Address> {
    return this.derive("config", configSeeds());
  }

  period(p: bigint): Promise<Address> {
    return this.derive(`period:${p}`, periodSeeds(p));
  }

  slot(p: bigint, i: bigint): Promise<Address> {
    return this.derive(`slot:${p}:${i}`, slotSeeds(p, i));
  }

  /** Drop cached period and slot PDAs below `minPeriod` so the cache stays small. */
  prune(minPeriod: bigint): void {
    for (const key of this.cache.keys()) {
      const [kind, p] = key.split(":");
      if ((kind === "period" || kind === "slot") && p !== undefined && BigInt(p) < minPeriod) this.cache.delete(key);
    }
  }

  private derive(key: string, seeds: ReadonlyUint8Array[]): Promise<Address> {
    let hit = this.cache.get(key);
    if (!hit) {
      hit = getProgramDerivedAddress({ programAddress: this.programId, seeds }).then(([address]) => address);
      hit.catch(() => this.cache.delete(key));
      this.cache.set(key, hit);
    }
    return hit;
  }
}
