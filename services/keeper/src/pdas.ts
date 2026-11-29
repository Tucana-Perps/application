// Program-derived addresses, from the Codama-generated helpers in @priceland/client-solana:
//   Config ["config"], Period ["period", p: u32 LE], Slot ["slot", p: u32 LE, i: u16 LE].
// The event authority ["__event_authority"] is Anchor's #[event_cpi] PDA; the generated client
// takes it as an input, so it is derived here. test/planner.test.ts cross-checks every helper
// against getProgramDerivedAddress with literal seed bytes.

import { findConfigPda, findPeriodPda, findSlotPda } from "@priceland/client-solana";
import { getProgramDerivedAddress, type Address, type ProgramDerivedAddress } from "@solana/kit";

export const EVENT_AUTHORITY_SEED = "__event_authority";

export function findEventAuthorityPda(programAddress: Address): Promise<ProgramDerivedAddress> {
  return getProgramDerivedAddress({ programAddress, seeds: [EVENT_AUTHORITY_SEED] });
}

/** Seed integers are u32 (period) and u16 (band); the generated helpers take numbers. */
function seedInt(value: bigint, bits: 16 | 32, name: string): number {
  if (value < 0n || value >= 1n << BigInt(bits)) throw new RangeError(`${name} ${value} does not fit u${bits}`);
  return Number(value);
}

/** Caches PDAs per program; deriving one costs a few hashes and an on-curve check. */
export class PdaCache {
  private readonly cache = new Map<string, Promise<Address>>();

  constructor(readonly programId: Address) {}

  config(): Promise<Address> {
    return this.derive("config", () => findConfigPda({ programAddress: this.programId }));
  }

  eventAuthority(): Promise<Address> {
    return this.derive("event-authority", () => findEventAuthorityPda(this.programId));
  }

  period(p: bigint): Promise<Address> {
    return this.derive(`period:${p}`, () => findPeriodPda({ p: seedInt(p, 32, "period") }, { programAddress: this.programId }));
  }

  slot(p: bigint, i: bigint): Promise<Address> {
    return this.derive(`slot:${p}:${i}`, () =>
      findSlotPda({ p: seedInt(p, 32, "period"), i: seedInt(i, 16, "band") }, { programAddress: this.programId }),
    );
  }

  /** Drop cached period and slot PDAs below `minPeriod` so the cache stays small. */
  prune(minPeriod: bigint): void {
    for (const key of this.cache.keys()) {
      const [kind, p] = key.split(":");
      if ((kind === "period" || kind === "slot") && p !== undefined && BigInt(p) < minPeriod) this.cache.delete(key);
    }
  }

  private derive(key: string, find: () => Promise<ProgramDerivedAddress>): Promise<Address> {
    let hit = this.cache.get(key);
    if (!hit) {
      // Promise.resolve().then: a RangeError from seedInt becomes a rejection, like a failed derivation.
      hit = Promise.resolve()
        .then(find)
        .then(([address]) => address);
      hit.catch(() => this.cache.delete(key));
      this.cache.set(key, hit);
    }
    return hit;
  }
}
