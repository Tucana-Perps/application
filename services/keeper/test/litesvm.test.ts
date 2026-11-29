// End to end against the real program in LiteSVM: the Keeper plans, derives PDAs and builds
// public_checkpoint / public_open_period with the generated client, and priceland.so executes them.
// Config and the Chainlink feed are written directly (no admin_initialize, no USDC mint needed).
//
// Needs target/deploy/priceland.so (`anchor build`), or PRICELAND_SO=/path/to/priceland.so.
// Skipped when neither exists.

import { existsSync } from "node:fs";
import {
  decodeConfig,
  decodePeriod,
  findConfigPda,
  getConfigEncoder,
  PRICELAND_PROGRAM_ADDRESS,
} from "@priceland/client-solana";
import { periodStart } from "@priceland/engine";
import {
  address,
  appendTransactionMessageInstructions,
  createTransactionMessage,
  generateKeyPairSigner,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import type { LiteSVM } from "litesvm";
import { beforeAll, describe, expect, it } from "vitest";
import type { ChainConfig, ConfigReader } from "../src/chain-config.js";
import { chainConfigFrom } from "../src/chain-config.js";
import type { FeedRound } from "../src/feed/watcher.js";
import { newStatus } from "../src/health.js";
import { Keeper, type ChainReader } from "../src/keeper.js";
import { createLogger, silentLogger, type Logger } from "../src/log.js";
import { PdaCache } from "../src/pdas.js";
import { programErrorName, PROGRAM_ERRORS } from "../src/sender/errors.js";
import { createPricelandInstructions, type PricelandInstructionBuilders } from "../src/sender/program.js";
import type { CheckpointSender, SendOutcome } from "../src/sender/types.js";
import { buildTransmissions, devnetParams, FEED, repoPath, STORE_PROGRAM } from "./helpers.js";

const SO = process.env.PRICELAND_SO ?? repoPath("target/deploy/priceland.so");
const HAVE_SO = existsSync(SO);

const PROGRAM = PRICELAND_PROGRAM_ADDRESS;
const { params } = devnetParams();
const T = (p: bigint) => periodStart(params, p);
const PRICE_4083 = 5_922_565_000_000n; // band 4083
const PRICE_4090 = 5_964_000_000_000n; // band 4090

/** Sends the keeper's instructions to LiteSVM, mapping failures to the same outcomes as ProgramSender. */
class LiteSvmSender implements CheckpointSender {
  readonly mode = "send" as const;
  constructor(
    private readonly svm: LiteSVM,
    private readonly payer: KeyPairSigner,
    private readonly builders: PricelandInstructionBuilders,
  ) {}

  checkpoint({ accounts }: Parameters<CheckpointSender["checkpoint"]>[0]): Promise<SendOutcome> {
    return this.send(this.builders.publicCheckpoint({ payer: this.payer, accounts }), PROGRAM_ERRORS.OracleNotNewer);
  }

  openPeriod({ p, accounts }: Parameters<CheckpointSender["openPeriod"]>[0]): Promise<SendOutcome> {
    return this.send(this.builders.publicOpenPeriod({ payer: this.payer, p, accounts }), PROGRAM_ERRORS.PeriodAlreadyOpen);
  }

  private async send(ix: Instruction, ignore: number): Promise<SendOutcome> {
    this.svm.expireBlockhash(); // identical transactions would otherwise be AlreadyProcessed
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(this.payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: this.svm.latestBlockhash(), lastValidBlockHeight: 1_000_000n }, m),
      (m) => appendTransactionMessageInstructions([ix], m),
    );
    const tx = await signTransactionMessageWithSigners(message);
    const result = this.svm.sendTransaction(tx);
    if (!("err" in result)) return { status: "sent", signature: "litesvm" };
    const code = customCode(result.err());
    const name = programErrorName(code);
    if (code === ignore) return { status: "ignored", code, name: name ?? String(code) };
    return { status: "rejected", code, name, message: result.toString(), logs: result.meta().logs().slice(-8) };
  }
}

function customCode(err: unknown): number | null {
  if (typeof err !== "object" || err === null || !("err" in err) || typeof err.err !== "function") return null;
  const inner: unknown = (err as { err(): unknown }).err();
  return typeof inner === "object" && inner !== null && "code" in inner && typeof inner.code === "number" ? inner.code : null;
}

describe.skipIf(!HAVE_SO)("keeper against priceland.so in LiteSVM", () => {
  let svm: LiteSVM;
  let payer: KeyPairSigner;
  const pdas = new PdaCache(PROGRAM);
  let configAddress: Address;

  const setNow = (now: bigint) => {
    const clock = svm.getClock();
    clock.unixTimestamp = now;
    svm.setClock(clock);
  };
  const writeFeed = (time: bigint, answer: bigint) => {
    const data = buildTransmissions({ rounds: [{ slot: 1n, timestamp: time, answer }], roundId: Number(time % 100_000n) });
    svm.setAccount({
      address: address(FEED),
      data,
      executable: false,
      lamports: lamports(svm.minimumBalanceForRentExemption(BigInt(data.length))),
      programAddress: address(STORE_PROGRAM),
      space: BigInt(data.length),
    });
  };
  const round = (time: bigint, answer: bigint): FeedRound => ({
    version: 2,
    description: "BTC / USD",
    decimals: 8,
    roundId: Number(time % 100_000n),
    slot: time,
    timestamp: time,
    answer,
    source: "poll",
    receivedAtMs: Number(time) * 1000,
  });
  const config = (): ChainConfig => {
    const account = svm.getAccount(configAddress);
    if (!account.exists) throw new Error("no Config");
    return chainConfigFrom(decodeConfig(account).data);
  };
  const period = async (p: bigint) => {
    const account = svm.getAccount(await pdas.period(p));
    return account.exists ? decodePeriod(account).data : null;
  };
  const configReader: ConfigReader = { read: async () => config() };
  const chainReader = (): ChainReader => ({
    async ownedBy(addresses, owner) {
      return addresses.map((a) => {
        const account = svm.getAccount(a);
        return account.exists && account.programAddress === owner;
      });
    },
    async balance() {
      return 0n;
    },
  });
  const makeKeeper = (nowSec: () => bigint, reader: ConfigReader | null, log: Logger = silentLogger) =>
    new Keeper({
      params,
      programId: PROGRAM,
      programIdIsPlaceholder: false,
      oracle: address(FEED),
      pdas,
      sender: new LiteSvmSender(svm, payer, createPricelandInstructions(PROGRAM)),
      chain: chainReader(),
      status: newStatus("send", 0),
      log,
      payer: payer.address,
      configReader: reader,
      nowMs: () => Number(nowSec()) * 1000,
    });

  beforeAll(async () => {
    const { LiteSVM } = await import("litesvm");
    svm = new LiteSVM();
    svm.addProgramFromFile(PROGRAM, SO);
    payer = await generateKeyPairSigner();
    svm.airdrop(payer.address, lamports(100_000_000_000n));

    const [cfgAddress, bump] = await findConfigPda();
    configAddress = cfgAddress;
    const encoded = getConfigEncoder().encode({
      admin: payer.address,
      usdcMint: payer.address,
      oracleFeed: address(FEED),
      escrow: payer.address,
      params,
      rulebookVersion: "1.0.0",
      athBand: 0,
      lastObs: null,
      ledger: { treasury: 0n, eventPool: 0n },
      paused: false,
      bump,
      escrowBump: 0,
    });
    // Room for last_obs to become Some (Anchor writes Config back after each checkpoint).
    const data = new Uint8Array(encoded.length + 64);
    data.set(encoded);
    svm.setAccount({
      address: configAddress,
      data,
      executable: false,
      lamports: lamports(svm.minimumBalanceForRentExemption(BigInt(data.length))),
      programAddress: PROGRAM,
      space: BigInt(data.length),
    });
  });

  it("checkpoints with no lastObs, in the same period, across a boundary into an unopened period", async () => {
    let now = T(13n) + 3590n;
    setNow(now);
    const keeper = makeKeeper(() => now, configReader);
    expect(await keeper.refreshLastCheckpoint()).toBe(true);
    expect(keeper.previousCheckpoint).toBeNull();

    // Only period 13 is open; 14 stays unopened.
    const open = await new LiteSvmSender(svm, payer, createPricelandInstructions(PROGRAM)).openPeriod({
      p: 13n,
      start: T(13n),
      accounts: { config: configAddress, period: await pdas.period(13n) },
    });
    expect(open).toEqual({ status: "sent", signature: "litesvm" });
    expect((await period(13n))?.p).toBe(13);

    // 1. No lastObs: four fixed accounts only.
    writeFeed(T(13n) + 3580n, PRICE_4083);
    keeper.onRound(round(T(13n) + 3580n, PRICE_4083));
    await keeper.idle();
    expect(config().lastObs).toEqual({ time: T(13n) + 3580n, band: 4083n, price: PRICE_4083 });

    // 2. Same period: 15 s credited to period 13 (band 4083 is unowned).
    now = T(13n) + 3596n;
    setNow(now);
    writeFeed(T(13n) + 3595n, PRICE_4083);
    keeper.onRound(round(T(13n) + 3595n, PRICE_4083));
    await keeper.idle();
    expect(config().lastObs?.time).toBe(T(13n) + 3595n);
    expect((await period(13n))?.unownedSecs).toBe(15n);

    // 3. Across the boundary into unopened period 14: 5 s to period 13, period 14 skipped.
    now = T(14n) + 5n;
    setNow(now);
    writeFeed(T(14n) + 3n, PRICE_4083);
    keeper.onRound(round(T(14n) + 3n, PRICE_4083));
    await keeper.idle();
    expect(config().lastObs?.time).toBe(T(14n) + 3n);
    expect((await period(13n))?.unownedSecs).toBe(20n);
    expect(await period(14n)).toBeNull();
    expect(keeper.previousCheckpoint).toEqual({ time: T(14n) + 3n, band: 4083n, price: PRICE_4083 });
  });

  it("a second keeper syncs from Config.last_obs; a stale keeper recovers from ConstraintSeeds", async () => {
    let now = T(14n) + 7n;
    setNow(now);
    const lines: string[] = [];
    const a = makeKeeper(() => now, configReader, createLogger({ sink: (l) => lines.push(l) }));
    await a.refreshLastCheckpoint(); // A: lastObs T(14)+3, band 4083
    // B starts without reading Config (no record): the program rejects its round with OracleNotNewer.
    const b = makeKeeper(() => now, configReader);
    b.onRound(round(T(14n) + 3n, PRICE_4083));
    await b.idle();
    expect(b.previousCheckpoint?.time).toBe(T(14n) + 3n); // synced from the chain after OracleNotNewer

    // B lands a round in band 4090; A still thinks the last band is 4083.
    writeFeed(T(14n) + 6n, PRICE_4090);
    b.onRound(round(T(14n) + 6n, PRICE_4090));
    await b.idle();
    expect(config().lastObs).toEqual({ time: T(14n) + 6n, band: 4090n, price: PRICE_4090 });
    expect(a.previousCheckpoint?.band).toBe(4083n);

    // A's slot(14, 4083) does not match last_obs.band → ConstraintSeeds → re-read → retry lands.
    now = T(14n) + 10n;
    setNow(now);
    writeFeed(T(14n) + 9n, PRICE_4083);
    a.onRound(round(T(14n) + 9n, PRICE_4083));
    await a.idle();
    expect(config().lastObs?.time).toBe(T(14n) + 9n);
    expect(lines.filter((l) => l.includes("re-reading")).map((l) => l.includes("reason=ConstraintSeeds"))).toEqual([true]);
    expect(lines.some((l) => l.includes("rejected in simulation"))).toBe(false);
    expect(a.previousCheckpoint).toEqual({ time: T(14n) + 9n, band: 4083n, price: PRICE_4083 });
  });

  it("opens every period in the window with public_open_period", async () => {
    const now = T(14n) + 20n;
    setNow(now);
    const keeper = makeKeeper(() => now, configReader);
    await keeper.openTick();
    for (let p = 14n; p <= 14n + params.openAheadPeriods; p++) expect((await period(p))?.p, `period ${p}`).toBe(Number(p));
    expect(await period(15n + params.openAheadPeriods)).toBeNull();
    // Already-open periods are found on chain and not re-sent.
    await keeper.openTick();
  });
});
