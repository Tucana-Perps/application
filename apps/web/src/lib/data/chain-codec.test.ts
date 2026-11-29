import {
  getBidPlacedEventEncoder,
  getConfigEncoder,
  getLockedEventEncoder,
  getBandsUnlockedEventEncoder,
  getPeriodEncoder,
  getPlayerEncoder,
  getSlotEncoder,
  PRICELAND_PROGRAM_ADDRESS,
} from "@priceland/client-solana";
import { getAddressDecoder, getBase58Decoder, none, some, type Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { DEVNET_PARAMS } from "../params";
import {
  decodeProgramAccount,
  EVENT_IX_TAG,
  eventsFromTransaction,
  bidRecordsFrom,
  findEventAuthorityPda,
  toEngineConfig,
  toEnginePeriod,
  toEngineSlot,
  unlockRecordsFrom,
  type JsonTransaction,
} from "./chain-codec";

const program = PRICELAND_PROGRAM_ADDRESS;
const addr = (seed: number) => getAddressDecoder().decode(Uint8Array.from({ length: 32 }, (_, k) => (seed * 13 + k) & 0xff));
const ALICE = addr(1);
const BOB = addr(2);
const ZERO = getAddressDecoder().decode(new Uint8Array(32));

const slotBytes = (over: Partial<Parameters<ReturnType<typeof getSlotEncoder>["encode"]>[0]> = {}) =>
  getSlotEncoder().encode({
    p: 42,
    i: 4082,
    topBidder: BOB,
    topBid: 11_000_000n,
    bidders: [ALICE, BOB, ZERO],
    bidderCount: 2,
    locked: false,
    secs: 120n,
    claimed: false,
    rentPayer: ALICE,
    bump: 254,
    ...over,
  });

describe("decodeProgramAccount", () => {
  it("decodes a Slot owned by the program and maps it to the engine shape", () => {
    const d = decodeProgramAccount(program, { owner: program, data: slotBytes() });
    expect(d?.kind).toBe("slot");
    if (d?.kind !== "slot") return;
    expect(toEngineSlot(d.data)).toEqual({
      p: 42n,
      i: 4082n,
      topBidder: BOB,
      topBid: 11_000_000n,
      bidders: [ALICE, BOB],
      bidderCount: 2n,
      locked: false,
      secs: 120n,
      claimed: false,
    });
  });

  it("refuses the wrong owner, the wrong size and unknown discriminators", () => {
    const data = slotBytes();
    expect(decodeProgramAccount(program, { owner: addr(7), data })).toBeNull();
    expect(decodeProgramAccount(program, { owner: program, data: data.slice(0, data.length - 1) })).toBeNull();
    expect(decodeProgramAccount(program, { owner: program, data: Uint8Array.from([...data, 0]) })).toBeNull();
    expect(decodeProgramAccount(program, { owner: program, data: new Uint8Array(data.length) })).toBeNull();
    expect(decodeProgramAccount(program, null)).toBeNull();
  });

  it("decodes Period and Player", () => {
    const period = getPeriodEncoder().encode({
      p: 42,
      sumTop: 5n,
      ownedSecs: 1n,
      unownedSecs: 2n,
      bidSlotCount: 3n,
      claimedCount: 0n,
      claimedTotal: 0n,
      settled: false,
      pool: 0n,
      entitlement: 0n,
      swept: false,
      bump: 255,
    });
    const d = decodeProgramAccount(program, { owner: program, data: period });
    expect(d?.kind === "period" && toEnginePeriod(d.data)).toMatchObject({ p: 42n, sumTop: 5n, bidSlotCount: 3n });
    const player = decodeProgramAccount(program, { owner: program, data: getPlayerEncoder().encode({ refundAmount: 9n, bump: 250 }) });
    expect(player?.kind === "player" && player.data.refundAmount).toBe(9n);
  });

  it("round-trips the rulebook params through the Config account", () => {
    const P = DEVNET_PARAMS;
    const data = getConfigEncoder().encode({
      admin: ALICE,
      usdcMint: addr(3),
      oracleFeed: addr(4),
      escrow: addr(5),
      params: P,
      rulebookVersion: "1.0.0",
      athBand: 4100,
      lastObs: some({ time: 1_795_900_000n, price: 5_917_390_000_000n, band: 4082 }),
      ledger: { treasury: 7n, eventPool: 8n },
      paused: false,
      bump: 255,
      escrowBump: 254,
    });
    const d = decodeProgramAccount(program, { owner: program, data });
    expect(d?.kind).toBe("config");
    if (d?.kind !== "config") return;
    const view = toEngineConfig(d.data);
    expect(view.config.params).toEqual(P);
    expect(view.config.lastObs).toEqual({ time: 1_795_900_000n, price: 5_917_390_000_000n, band: 4082n });
    expect(view.config.athBand).toBe(4100n);
    expect(view.usdcMint).toBe(addr(3));
    expect(view.escrow).toBe(addr(5));
    const noObs = getConfigEncoder().encode({ ...d.data, lastObs: none() });
    const d2 = decodeProgramAccount(program, { owner: program, data: noObs });
    expect(d2?.kind === "config" && toEngineConfig(d2.data).config.lastObs).toBeNull();
  });
});

describe("events from emit_cpi inner instructions", () => {
  const b58 = getBase58Decoder();
  const cpi = (payload: Uint8Array) => b58.decode(Uint8Array.from([...EVENT_IX_TAG, ...payload]));

  async function tx(innerData: string[], over: { authority?: Address; err?: unknown } = {}): Promise<JsonTransaction> {
    const eventAuthority = over.authority ?? (await findEventAuthorityPda(program));
    return {
      blockTime: 1_795_900_123n,
      meta: {
        err: over.err ?? null,
        innerInstructions: [{ instructions: innerData.map((data) => ({ programIdIndex: 1, accounts: [2], data })) }],
        loadedAddresses: { writable: [], readonly: [] },
      },
      transaction: { message: { accountKeys: [ALICE, program, eventAuthority] }, signatures: ["sig"] },
    };
  }

  it("decodes BidPlaced, Locked and BandsUnlocked", async () => {
    const ea = await findEventAuthorityPda(program);
    const t = await tx([
      cpi(getBidPlacedEventEncoder().encode({ user: ALICE, p: 42, i: 4082, amount: 12n, refunded: some(BOB), refundAmount: 11n }) as Uint8Array),
      cpi(getLockedEventEncoder().encode({ user: BOB, p: 42, i: 4082, lockBid: 15n, fee: 1n }) as Uint8Array),
      cpi(getBandsUnlockedEventEncoder().encode({ fromBand: 4101, toBand: 4105 }) as Uint8Array),
    ]);
    const events = eventsFromTransaction(t, program, ea);
    expect(events).toEqual([
      { type: "BidPlaced", user: ALICE, p: 42n, i: 4082n, amount: 12n, refunded: BOB, refundAmount: 11n },
      { type: "Locked", user: BOB, p: 42n, i: 4082n, lockBid: 15n, fee: 1n },
      { type: "BandsUnlocked", fromBand: 4101n, toBand: 4105n },
    ]);
    expect(bidRecordsFrom(events, 42n, 4082n, 5n, "sig")).toEqual([
      { p: 42n, i: 4082n, user: ALICE, amount: 12n, kind: "bid", fee: 0n, time: 5n, signature: "sig" },
      { p: 42n, i: 4082n, user: BOB, amount: 15n, kind: "lock", fee: 1n, time: 5n, signature: "sig" },
    ]);
    expect(bidRecordsFrom(events, 42n, 4083n, 5n, "sig")).toEqual([]);
    expect(unlockRecordsFrom(events, 5n, "sig")).toEqual([{ fromBand: 4101n, toBand: 4105n, time: 5n, signature: "sig" }]);
  });

  it("ignores failed transactions, foreign event authorities and untagged data", async () => {
    const ea = await findEventAuthorityPda(program);
    const payload = cpi(getBandsUnlockedEventEncoder().encode({ fromBand: 1, toBand: 2 }) as Uint8Array);
    expect(eventsFromTransaction(await tx([payload], { err: { InstructionError: [0, "Custom"] } }), program, ea)).toEqual([]);
    expect(eventsFromTransaction(await tx([payload], { authority: addr(8) }), program, ea)).toEqual([]);
    const untagged = b58.decode(getBandsUnlockedEventEncoder().encode({ fromBand: 1, toBand: 2 }) as Uint8Array);
    expect(eventsFromTransaction(await tx([untagged]), program, ea)).toEqual([]);
    expect(eventsFromTransaction(await tx(["not base58 0OIl"]), program, ea)).toEqual([]);
  });
});
