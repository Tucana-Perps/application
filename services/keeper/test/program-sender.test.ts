// ProgramSender pipeline against a fake RPC. No cluster is contacted, nothing is signed with a
// real key: the signer below returns a zero signature.

import {
  address,
  getSolanaErrorFromTransactionError,
  getTransactionMessageComputeUnitLimit,
  getTransactionMessageComputeUnitPrice,
  type Address,
  type Instruction,
  type Rpc,
  type RpcSubscriptions,
  type SolanaRpcApi,
  type SolanaRpcSubscriptionsApi,
  type TransactionPartialSigner,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { silentLogger } from "../src/log.js";
import { ProgramSender, type PricelandInstructionBuilders, type SendAndConfirm } from "../src/sender/program.js";
import type { CheckpointRequest, OpenPeriodRequest } from "../src/sender/types.js";
import { FEED } from "./helpers.js";

const PROGRAM = address("AZuv7MoUQ3PvcNSbcK131F1giGyyKQCcCGoiXNgCYnCW");
const PAYER = address(FEED); // any valid address; it never signs anything real
const BLOCKHASH = "AZuv7MoUQ3PvcNSbcK131F1giGyyKQCcCGoiXNgCYnCW";

const fakeSigner: TransactionPartialSigner = {
  address: PAYER as Address,
  signTransactions: async (txs) => txs.map(() => ({ [PAYER]: new Uint8Array(64) }) as never),
};

const ix: Instruction = { programAddress: PROGRAM, accounts: [], data: Uint8Array.of(1) };
const builders: PricelandInstructionBuilders = { publicCheckpoint: () => ix, publicOpenPeriod: () => ix };

type SimValue = { err: unknown; logs: string[] | null; unitsConsumed?: bigint };

function fakeRpc(sims: SimValue[]) {
  const calls = { blockhash: 0, simulate: 0 };
  const rpc = {
    getLatestBlockhash: () => ({
      send: async () => {
        calls.blockhash++;
        return { value: { blockhash: BLOCKHASH, lastValidBlockHeight: 100n + BigInt(calls.blockhash) } };
      },
    }),
    simulateTransaction: () => ({
      send: async () => ({ value: sims[Math.min(calls.simulate++, sims.length - 1)] }),
    }),
  };
  return { rpc: rpc as unknown as Rpc<SolanaRpcApi>, calls };
}

function sender(sims: SimValue[], send: SendAndConfirm) {
  const { rpc, calls } = fakeRpc(sims);
  const s = new ProgramSender({
    rpc,
    rpcSubscriptions: {} as RpcSubscriptions<SolanaRpcSubscriptionsApi>,
    payer: fakeSigner,
    builders,
    log: silentLogger,
    priorityFeeMicroLamports: 1000n,
    retryDelayMs: 1,
    sendAndConfirm: send,
  });
  return { s, calls };
}

const checkpointReq = {} as CheckpointRequest;
const openReq = { p: 13n } as OpenPeriodRequest;
const ok: SimValue = { err: null, logs: [], unitsConsumed: 20_000n };

describe("ProgramSender", () => {
  it("simulates, sets a priority fee and a compute limit from the simulation, then sends", async () => {
    const sent: unknown[] = [];
    const { s, calls } = sender([ok], (async (tx) => {
      sent.push(tx);
    }) as SendAndConfirm);
    const out = await s.checkpoint(checkpointReq);
    expect(out.status).toBe("sent");
    expect(calls.simulate).toBe(1);
    expect(calls.blockhash).toBe(2); // one for simulation, a fresh one for signing
    expect(sent).toHaveLength(1);
  });

  it("puts the compute budget on the message", async () => {
    let seen: unknown = null;
    const { rpc } = fakeRpc([ok]);
    const spy = {
      ...rpc,
      simulateTransaction: (...args: unknown[]) => {
        seen = args[0];
        return (rpc as unknown as { simulateTransaction: () => unknown }).simulateTransaction();
      },
    } as unknown as Rpc<SolanaRpcApi>;
    const messages: unknown[] = [];
    const s = new ProgramSender({
      rpc: spy,
      rpcSubscriptions: {} as RpcSubscriptions<SolanaRpcSubscriptionsApi>,
      payer: fakeSigner,
      builders,
      log: silentLogger,
      priorityFeeMicroLamports: 1234n,
      sendAndConfirm: (async (tx) => {
        messages.push(tx);
      }) as SendAndConfirm,
    });
    expect((await s.openPeriod(openReq)).status).toBe("sent");
    expect(typeof seen).toBe("string"); // base64 wire transaction
    // Decode what was sent back into a message and check the compute budget instructions.
    const { getCompiledTransactionMessageDecoder, decompileTransactionMessage } = await import("@solana/kit");
    const tx = messages[0] as { messageBytes: Uint8Array };
    const msg = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(tx.messageBytes));
    expect(getTransactionMessageComputeUnitPrice(msg as never)).toBe(1234n);
    expect(getTransactionMessageComputeUnitLimit(msg)).toBe(Math.ceil(20_000 * 1.2) + 1_000);
  });

  it("ignores OracleNotNewer from simulation without sending", async () => {
    let sends = 0;
    const { s } = sender([{ err: { InstructionError: [2, { Custom: 6022 }] }, logs: ["Program log: AnchorError"] }], (async () => {
      sends++;
    }) as SendAndConfirm);
    expect(await s.checkpoint(checkpointReq)).toEqual({ status: "ignored", code: 6022, name: "OracleNotNewer" });
    expect(sends).toBe(0);
  });

  it("reports other program errors as rejected, with logs, without sending", async () => {
    let sends = 0;
    const { s } = sender([{ err: { InstructionError: [2, { Custom: 6021 }] }, logs: ["a", "b"] }], (async () => {
      sends++;
    }) as SendAndConfirm);
    const out = await s.checkpoint(checkpointReq);
    expect(out).toMatchObject({ status: "rejected", code: 6021, name: "OracleStale", logs: ["a", "b"] });
    expect(sends).toBe(0);
  });

  it("treats PeriodAlreadyOpen as ignored for public_open_period", async () => {
    const { s } = sender([{ err: { InstructionError: [2, { Custom: 6005 }] }, logs: [] }], (async () => {}) as SendAndConfirm);
    expect(await s.openPeriod(openReq)).toMatchObject({ status: "ignored", name: "PeriodAlreadyOpen" });
  });

  it("retries transport failures with a fresh blockhash", async () => {
    let attempts = 0;
    const { s, calls } = sender([ok], (async () => {
      attempts++;
      if (attempts < 3) throw new Error("block height exceeded");
    }) as SendAndConfirm);
    expect((await s.checkpoint(checkpointReq)).status).toBe("sent");
    expect(attempts).toBe(3);
    expect(calls.blockhash).toBe(6);
    expect(calls.simulate).toBe(3);
  });

  it("ignores OracleNotNewer raised at send time (preflight)", async () => {
    const { s } = sender([ok], (async () => {
      throw new Error("preflight", { cause: getSolanaErrorFromTransactionError({ InstructionError: [2, { Custom: 6022 }] }) });
    }) as SendAndConfirm);
    expect((await s.checkpoint(checkpointReq)).status).toBe("ignored");
  });

  it("gives up after maxAttempts", async () => {
    const { s } = sender([ok], (async () => {
      throw new Error("fetch failed");
    }) as SendAndConfirm);
    expect(await s.checkpoint(checkpointReq)).toEqual({ status: "failed", message: "fetch failed" });
  });
});
