// Decoding PriceLand program accounts and events into the engine's contract types.
//
// Security doc 5.1: on-chain data is untrusted input. Every account goes through `decodeProgramAccount`,
// which checks the owner (the PriceLand program), the 8-byte discriminator and the exact size, and
// only then runs the generated Codama decoder. Events are read only from successful transactions,
// only from self-CPIs into the program whose first account is its event-authority PDA (Anchor's
// emit_cpi; nobody else can sign for that PDA), and are decoded with the generated event decoders.

import {
  CONFIG_DISCRIMINATOR,
  getBandsUnlockedEventDecoder,
  getBidPlacedEventDecoder,
  getConfigDecoder,
  getLockedEventDecoder,
  getPeriodDecoder,
  getPeriodSize,
  getPlayerDecoder,
  getPlayerSize,
  getSlotDecoder,
  getSlotSize,
  BANDS_UNLOCKED_EVENT_DISCRIMINATOR,
  BID_PLACED_EVENT_DISCRIMINATOR,
  LOCKED_EVENT_DISCRIMINATOR,
  PERIOD_DISCRIMINATOR,
  PLAYER_DISCRIMINATOR,
  SLOT_DISCRIMINATOR,
  type Config as ChainConfig,
  type Period as ChainPeriod,
  type Player as ChainPlayer,
  type Slot as ChainSlot,
} from "@priceland/client-solana";
import type { Config, Period, Player, Slot } from "@priceland/engine";
import {
  containsBytes,
  getBase58Encoder,
  getProgramDerivedAddress,
  getUtf8Encoder,
  isSome,
  type Address,
  type ReadonlyUint8Array,
} from "@solana/kit";
import type { BidRecord, UnlockRecord } from "./types";

// ---------- layout facts used by getProgramAccounts filters ----------

/** Slot: discriminator (8) | p u32 | i u16 | top_bidder (32) | … */
export const SLOT_P_OFFSET = 8n;
export const SLOT_TOP_BIDDER_OFFSET = 14n;
export const SLOT_SIZE = BigInt(getSlotSize());

/** Anchor's emit_cpi instruction tag: sha256("anchor:event")[..8], little-endian u64 0x1d9acb512ea545e4. */
export const EVENT_IX_TAG: ReadonlyUint8Array = new Uint8Array([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);

export async function findEventAuthorityPda(programAddress: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({ programAddress, seeds: [getUtf8Encoder().encode("__event_authority")] });
  return pda;
}

// ---------- accounts ----------

export type DecodedAccount =
  | { kind: "config"; data: ChainConfig }
  | { kind: "period"; data: ChainPeriod }
  | { kind: "slot"; data: ChainSlot }
  | { kind: "player"; data: ChainPlayer };

/** The minimum an RPC account needs for decoding: owner and raw bytes. */
export interface RawAccount {
  owner: Address;
  data: ReadonlyUint8Array;
}

const FIXED: { kind: Exclude<DecodedAccount["kind"], "config">; disc: ReadonlyUint8Array; size: number }[] = [
  { kind: "slot", disc: SLOT_DISCRIMINATOR, size: getSlotSize() },
  { kind: "period", disc: PERIOD_DISCRIMINATOR, size: getPeriodSize() },
  { kind: "player", disc: PLAYER_DISCRIMINATOR, size: getPlayerSize() },
];

/** Owner, discriminator and size checks, then the generated decoder. Null for anything else. */
export function decodeProgramAccount(programAddress: Address, account: RawAccount | null): DecodedAccount | null {
  if (!account || account.owner !== programAddress) return null;
  const { data } = account;
  try {
    if (containsBytes(data, CONFIG_DISCRIMINATOR, 0)) {
      return { kind: "config", data: getConfigDecoder().decode(data) };
    }
    for (const f of FIXED) {
      if (!containsBytes(data, f.disc, 0)) continue;
      if (data.length !== f.size) return null;
      switch (f.kind) {
        case "slot":
          return { kind: "slot", data: getSlotDecoder().decode(data) };
        case "period":
          return { kind: "period", data: getPeriodDecoder().decode(data) };
        case "player":
          return { kind: "player", data: getPlayerDecoder().decode(data) };
      }
    }
  } catch {
    return null; // truncated or malformed: treat as absent
  }
  return null;
}

/** On-chain Config plus the addresses the app needs to build transactions. */
export interface ChainConfigView {
  config: Config;
  usdcMint: Address;
  escrow: Address;
  oracleFeed: Address;
}

export function toEngineConfig(c: ChainConfig): ChainConfigView {
  const p = c.params;
  const config: Config = {
    admin: c.admin,
    rulebookVersion: c.rulebookVersion,
    athBand: BigInt(c.athBand),
    lastObs: isSome(c.lastObs)
      ? { time: c.lastObs.value.time, price: c.lastObs.value.price, band: BigInt(c.lastObs.value.band) }
      : null,
    ledger: { treasury: c.ledger.treasury, eventPool: c.ledger.eventPool },
    paused: c.paused,
    params: {
      genesis: p.genesis,
      periodLen: p.periodLen,
      openAheadPeriods: p.openAheadPeriods,
      lockWindowSecs: p.lockWindowSecs,
      minBid: p.minBid,
      raise: {
        maxRaiseBps: p.raise.maxRaiseBps,
        bidderDiscountBps: p.raise.bidderDiscountBps.map((d) => ({ count: d.count, bps: d.bps })),
        distanceDiscountBps: p.raise.distanceDiscountBps.map((d) => ({ maxDistance: d.maxDistance, bps: d.bps })),
      },
      lockMultiplierBps: p.lockMultiplierBps,
      lockFeeBps: p.lockFeeBps,
      takeBps: p.takeBps,
      maxGapSecs: p.maxGapSecs,
      maxStalenessSecs: p.maxStalenessSecs,
      sweepDelaySecs: p.sweepDelaySecs,
      bands: { p0: p.bands.p0, r: p.bands.r, scale: p.bands.scale, bandCount: p.bands.bandCount },
    },
  };
  return { config, usdcMint: c.usdcMint, escrow: c.escrow, oracleFeed: c.oracleFeed };
}

export function toEnginePeriod(c: ChainPeriod): Period {
  return {
    p: BigInt(c.p),
    sumTop: c.sumTop,
    ownedSecs: c.ownedSecs,
    unownedSecs: c.unownedSecs,
    bidSlotCount: c.bidSlotCount,
    claimedCount: c.claimedCount,
    claimedTotal: c.claimedTotal,
    settled: c.settled,
    pool: c.pool,
    entitlement: c.entitlement,
    swept: c.swept,
  };
}

/** A Slot account exists only once bid on, so topBidder is always set. */
export function toEngineSlot(c: ChainSlot): Slot {
  const count = Math.min(c.bidderCount, c.bidders.length);
  return {
    p: BigInt(c.p),
    i: BigInt(c.i),
    topBidder: c.topBidder,
    topBid: c.topBid,
    bidders: c.bidders.slice(0, count),
    bidderCount: BigInt(count),
    locked: c.locked,
    secs: c.secs,
    claimed: c.claimed,
  };
}

export function toEnginePlayer(c: ChainPlayer): Player {
  return { refundAmount: c.refundAmount };
}

// ---------- events (emit_cpi inner instructions) ----------

/** The parts of a `getTransaction(…, { encoding: "json" })` result that event parsing reads. */
export interface JsonTransaction {
  blockTime: bigint | number | null;
  meta: {
    err: unknown;
    innerInstructions?: readonly { instructions: readonly { programIdIndex: number; accounts: readonly number[]; data: string }[] }[] | null;
    loadedAddresses?: { writable: readonly string[]; readonly: readonly string[] } | null;
  } | null;
  transaction: { message: { accountKeys: readonly string[] }; signatures: readonly string[] };
}

export type PricelandEventRecord =
  | { type: "BidPlaced"; user: Address; p: bigint; i: bigint; amount: bigint; refunded: Address | null; refundAmount: bigint }
  | { type: "Locked"; user: Address; p: bigint; i: bigint; lockBid: bigint; fee: bigint }
  | { type: "BandsUnlocked"; fromBand: bigint; toBand: bigint };

const bidPlaced = getBidPlacedEventDecoder();
const locked = getLockedEventDecoder();
const bandsUnlocked = getBandsUnlockedEventDecoder();

/** Decodes one event payload (discriminator + borsh), or null for events the app does not read. */
export function decodeEventPayload(payload: ReadonlyUint8Array): PricelandEventRecord | null {
  try {
    if (containsBytes(payload, BID_PLACED_EVENT_DISCRIMINATOR, 0)) {
      const e = bidPlaced.decode(payload);
      return {
        type: "BidPlaced",
        user: e.user,
        p: BigInt(e.p),
        i: BigInt(e.i),
        amount: e.amount,
        refunded: isSome(e.refunded) ? e.refunded.value : null,
        refundAmount: e.refundAmount,
      };
    }
    if (containsBytes(payload, LOCKED_EVENT_DISCRIMINATOR, 0)) {
      const e = locked.decode(payload);
      return { type: "Locked", user: e.user, p: BigInt(e.p), i: BigInt(e.i), lockBid: e.lockBid, fee: e.fee };
    }
    if (containsBytes(payload, BANDS_UNLOCKED_EVENT_DISCRIMINATOR, 0)) {
      const e = bandsUnlocked.decode(payload);
      return { type: "BandsUnlocked", fromBand: BigInt(e.fromBand), toBand: BigInt(e.toBand) };
    }
  } catch {
    return null;
  }
  return null;
}

const base58 = getBase58Encoder();

/** All PriceLand events a successful transaction emitted, in order. */
export function eventsFromTransaction(
  tx: JsonTransaction,
  programAddress: Address,
  eventAuthority: Address,
): PricelandEventRecord[] {
  if (!tx.meta || tx.meta.err) return [];
  const keys = [
    ...tx.transaction.message.accountKeys,
    ...(tx.meta.loadedAddresses?.writable ?? []),
    ...(tx.meta.loadedAddresses?.readonly ?? []),
  ];
  const out: PricelandEventRecord[] = [];
  for (const group of tx.meta.innerInstructions ?? []) {
    for (const ix of group.instructions) {
      if (keys[ix.programIdIndex] !== programAddress) continue;
      if (ix.accounts.length < 1 || keys[ix.accounts[0]!] !== eventAuthority) continue;
      let data: ReadonlyUint8Array;
      try {
        data = base58.encode(ix.data);
      } catch {
        continue;
      }
      if (data.length < 16 || !containsBytes(data, EVENT_IX_TAG, 0)) continue;
      const event = decodeEventPayload(data.slice(8));
      if (event) out.push(event);
    }
  }
  return out;
}

export function bidRecordsFrom(
  events: PricelandEventRecord[],
  p: bigint,
  i: bigint,
  time: bigint,
  signature: string | null,
): BidRecord[] {
  const out: BidRecord[] = [];
  for (const e of events) {
    if (e.type === "BidPlaced" && e.p === p && e.i === i) {
      out.push({ p, i, user: e.user, amount: e.amount, kind: "bid", fee: 0n, time, signature });
    } else if (e.type === "Locked" && e.p === p && e.i === i) {
      out.push({ p, i, user: e.user, amount: e.lockBid, kind: "lock", fee: e.fee, time, signature });
    }
  }
  return out;
}

export function unlockRecordsFrom(events: PricelandEventRecord[], time: bigint, signature: string | null): UnlockRecord[] {
  return events
    .filter((e): e is Extract<PricelandEventRecord, { type: "BandsUnlocked" }> => e.type === "BandsUnlocked")
    .map((e) => ({ fromBand: e.fromBand, toBand: e.toBand, time, signature }));
}
