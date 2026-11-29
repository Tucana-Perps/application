import { address, type Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import type { FeedRound } from "../src/feed/watcher.js";
import { newStatus } from "../src/health.js";
import { Keeper, type ChainReader } from "../src/keeper.js";
import { createLogger, silentLogger } from "../src/log.js";
import { PdaCache } from "../src/pdas.js";
import { periodStart } from "../src/rules/time.js";
import { DryRunSender } from "../src/sender/dry-run.js";
import { PROGRAM_ERRORS } from "../src/sender/errors.js";
import type { CheckpointRequest, CheckpointSender, KeeperMode, OpenPeriodRequest, SendOutcome } from "../src/sender/types.js";
import { devnetParams, FEED } from "./helpers.js";

const { params } = devnetParams();
const T = (p: bigint) => periodStart(params, p);
const PROGRAM = address("AZuv7MoUQ3PvcNSbcK131F1giGyyKQCcCGoiXNgCYnCW");
const PRICE_4083 = 5_922_565_000_000n;

class FakeSender implements CheckpointSender {
  checkpoints: CheckpointRequest[] = [];
  opens: OpenPeriodRequest[] = [];
  checkpointOutcome: SendOutcome = { status: "sent", signature: "sig" };
  openOutcome: (p: bigint) => SendOutcome = () => ({ status: "sent", signature: "sig" });
  delayMs = 0;
  constructor(readonly mode: KeeperMode = "send") {}
  async checkpoint(r: CheckpointRequest): Promise<SendOutcome> {
    this.checkpoints.push(r);
    if (this.delayMs) await new Promise((res) => setTimeout(res, this.delayMs));
    return this.checkpointOutcome;
  }
  async openPeriod(r: OpenPeriodRequest): Promise<SendOutcome> {
    this.opens.push(r);
    return this.openOutcome(r.p);
  }
}

const chain = (owned: (a: Address) => boolean = () => false): ChainReader & { calls: number } => {
  const c = {
    calls: 0,
    async ownedBy(addresses: Address[]) {
      c.calls++;
      return addresses.map(owned);
    },
    async balance() {
      return 3_000_000_000n;
    },
  };
  return c;
};

function round(time: bigint, price = PRICE_4083, roundId = Number(time % 100000n)): FeedRound {
  return {
    version: 2,
    description: "BTC / USD",
    decimals: 8,
    roundId,
    slot: time,
    timestamp: time,
    answer: price,
    source: "ws",
    receivedAtMs: Number(time) * 1000,
  };
}

function makeKeeper(sender: CheckpointSender, nowSec: bigint, opts: { placeholder?: boolean; chainReader?: ChainReader; log?: ReturnType<typeof createLogger> } = {}) {
  const status = newStatus(sender.mode, Number(nowSec) * 1000);
  const keeper = new Keeper({
    params,
    programId: PROGRAM,
    programIdIsPlaceholder: opts.placeholder ?? true,
    oracle: address(FEED),
    pdas: new PdaCache(PROGRAM),
    sender,
    chain: opts.chainReader ?? chain(),
    status,
    log: opts.log ?? silentLogger,
    payer: null,
    nowMs: () => Number(nowSec) * 1000,
  });
  return { keeper, status };
}

describe("Keeper checkpoints", () => {
  it("first round has no credited interval; later rounds pass the period and slot PDAs", async () => {
    const sender = new FakeSender();
    const t0 = T(13n) + 600n;
    const { keeper, status } = makeKeeper(sender, t0 + 1n);
    keeper.onRound(round(t0));
    await keeper.idle();
    keeper.onRound(round(t0 + 3n));
    await keeper.idle();

    expect(sender.checkpoints).toHaveLength(2);
    const [first, second] = sender.checkpoints;
    expect(first!.accounts.periods).toEqual([]);
    expect(first!.accounts.slots).toEqual([]);
    expect(second!.plan.slots).toEqual([{ p: 13n, i: 4083n }]);
    expect(second!.accounts.periods.map((x) => x.p)).toEqual([13n]);
    expect(second!.accounts.slots[0]!.address).toBe(await new PdaCache(PROGRAM).slot(13n, 4083n));
    expect(keeper.previousCheckpoint).toEqual({ time: t0 + 3n, band: 4083n, price: PRICE_4083 });
    expect(status.lastCheckpointAtMs).not.toBeNull();
    expect(status.lastRound?.time).toBe(t0 + 3n);
  });

  it("coalesces rounds that arrive while a checkpoint is in flight", async () => {
    const sender = new FakeSender();
    sender.delayMs = 20;
    const t0 = T(13n) + 600n;
    const { keeper } = makeKeeper(sender, t0 + 10n);
    keeper.onRound(round(t0));
    keeper.onRound(round(t0 + 3n));
    keeper.onRound(round(t0 + 6n));
    await keeper.idle();
    expect(sender.checkpoints.map((c) => c.plan.obs.time)).toEqual([t0, t0 + 6n]);
    // The second checkpoint credits the whole 6 s since the last one that landed.
    expect(sender.checkpoints[1]!.plan.creditedSecs).toBe(6n);
  });

  it("treats OracleNotNewer as done and keeps going", async () => {
    const sender = new FakeSender();
    sender.checkpointOutcome = { status: "ignored", code: PROGRAM_ERRORS.OracleNotNewer, name: "OracleNotNewer" };
    const t0 = T(13n) + 600n;
    const { keeper, status } = makeKeeper(sender, t0 + 1n);
    keeper.onRound(round(t0));
    await keeper.idle();
    expect(keeper.previousCheckpoint?.time).toBe(t0);
    expect(status.lastCheckpointAtMs).not.toBeNull();
  });

  it("does not advance after a rejection or failure", async () => {
    const sender = new FakeSender();
    sender.checkpointOutcome = { status: "rejected", code: 6002, name: "Paused", message: "paused" };
    const t0 = T(13n) + 600n;
    const { keeper, status } = makeKeeper(sender, t0 + 1n);
    keeper.onRound(round(t0));
    await keeper.idle();
    sender.checkpointOutcome = { status: "failed", message: "rpc down" };
    keeper.onRound(round(t0 + 3n));
    await keeper.idle();
    expect(keeper.previousCheckpoint).toBeNull();
    expect(status.lastCheckpointAtMs).toBeNull();
  });

  it("skips rounds the program would reject for their price", async () => {
    const sender = new FakeSender();
    const t0 = T(13n) + 600n;
    const { keeper } = makeKeeper(sender, t0 + 1n);
    keeper.onRound(round(t0, 0n));
    keeper.onRound(round(t0 + 3n, 1n)); // $0.00000001: below lower(0)
    await keeper.idle();
    expect(sender.checkpoints).toHaveLength(0);
  });

  it("stale rounds: dry-run skips, send mode leaves it to simulation", async () => {
    const t0 = T(13n) + 600n;
    const dry = new FakeSender("dry-run");
    const a = makeKeeper(dry, t0 + 100n);
    a.keeper.onRound(round(t0));
    await a.keeper.idle();
    expect(dry.checkpoints).toHaveLength(0);

    const live = new FakeSender("send");
    const b = makeKeeper(live, t0 + 100n);
    b.keeper.onRound(round(t0));
    await b.keeper.idle();
    expect(live.checkpoints).toHaveLength(1);
  });

  it("tolerates a local clock a little behind the oracle", async () => {
    const sender = new FakeSender("dry-run");
    const t0 = T(13n) + 600n;
    const { keeper } = makeKeeper(sender, t0 - 1n);
    keeper.onRound(round(t0));
    await keeper.idle();
    expect(sender.checkpoints).toHaveLength(1);
  });

  it("DryRunSender logs the instruction with its accounts", async () => {
    const lines: string[] = [];
    const log = createLogger({ sink: (l) => lines.push(l) });
    const t0 = T(14n) - 1n;
    const { keeper } = makeKeeper(new DryRunSender(log, null), t0 + 3n, { log });
    keeper.onRound(round(t0));
    keeper.onRound(round(t0 + 3n));
    await keeper.idle();
    const dry = lines.filter((l) => l.includes("dry-run public_checkpoint"));
    expect(dry).toHaveLength(2);
    expect(dry[1]).toContain("credited=p13:1s,p14:2s");
    expect(dry[1]).toContain("period[13]=");
    expect(dry[1]).toContain("period[14]=");
    expect(dry[1]).toContain("slot[13,4083]=");
    expect(dry[1]).toContain("slot[14,4083]=");
    expect(dry[1]).toContain(`oracle=${FEED}`);
  });
});

describe("Keeper period opening", () => {
  it("opens all 25 openable periods once", async () => {
    const sender = new FakeSender();
    const { keeper } = makeKeeper(sender, T(13n) + 5n);
    await keeper.openTick();
    expect(sender.opens.map((o) => o.p)).toEqual(Array.from({ length: 25 }, (_, k) => 13n + BigInt(k)));
    expect(sender.opens[0]!.start).toBe(T(13n));
    expect(sender.opens[0]!.accounts.period).toBe(await new PdaCache(PROGRAM).period(13n));
    await keeper.openTick();
    expect(sender.opens).toHaveLength(25);
  });

  it("skips periods already owned by the program on chain", async () => {
    const pdas = new PdaCache(PROGRAM);
    const open = new Set<string>([await pdas.period(13n), await pdas.period(15n)]);
    const reader = chain((a) => open.has(a));
    const sender = new FakeSender();
    const { keeper } = makeKeeper(sender, T(13n) + 5n, { placeholder: false, chainReader: reader });
    await keeper.openTick();
    const opened = sender.opens.map((o) => o.p);
    expect(opened).not.toContain(13n);
    expect(opened).not.toContain(15n);
    expect(opened).toHaveLength(23);
    expect(reader.calls).toBe(1);
  });

  it("does not query the chain with a placeholder program id", async () => {
    const reader = chain();
    const { keeper } = makeKeeper(new FakeSender(), T(13n) + 5n, { chainReader: reader });
    await keeper.openTick();
    expect(reader.calls).toBe(0);
  });

  it("counts PeriodAlreadyOpen as open, retries OutsideOpenWindow later, stops on failures", async () => {
    const sender = new FakeSender();
    sender.openOutcome = (p) => {
      if (p === 13n) return { status: "ignored", code: PROGRAM_ERRORS.PeriodAlreadyOpen, name: "PeriodAlreadyOpen" };
      if (p === 37n) return { status: "rejected", code: PROGRAM_ERRORS.OutsideOpenWindow, name: "OutsideOpenWindow", message: "" };
      return { status: "sent", signature: "s" };
    };
    const { keeper } = makeKeeper(sender, T(13n) + 5n);
    await keeper.openTick();
    expect(sender.opens).toHaveLength(25);
    sender.opens = [];
    await keeper.openTick();
    expect(sender.opens.map((o) => o.p)).toEqual([37n]);

    sender.openOutcome = () => ({ status: "failed", message: "insufficient funds" });
    const fresh = new FakeSender();
    fresh.openOutcome = () => ({ status: "failed", message: "insufficient funds" });
    const k2 = makeKeeper(fresh, T(13n) + 5n);
    await k2.keeper.openTick();
    expect(fresh.opens).toHaveLength(1);
  });
});
