import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHAINLINK_STORE_PROGRAM,
  RuleError,
  band,
  base64ToBytes,
  decodeChainlinkSolana,
  fromChainlinkSolana,
  fromHyperliquidPrecompile,
  hyperliquidPrice,
  hyperliquidRawFromAbi,
  type ErrorName,
} from "../src/index.js";
import { DEVNET, here, readJson } from "./helpers.js";

interface Fixture {
  address: string;
  owner: string;
  data: string;
  expected: Record<string, string>;
}

const fx = readJson(resolve(here, "fixtures/chainlink-devnet-btc-usd.json")) as unknown as Fixture;
const bytes = () => new Uint8Array(Buffer.from(fx.data, "base64"));
const DEVNET_FEED = "6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe";

function throwsRule(f: () => unknown, name: ErrorName): void {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(RuleError);
    expect((e as RuleError).name).toBe(name);
    return;
  }
  throw new Error(`expected ${name}`);
}

function writeLE(buf: Uint8Array, offset: number, size: number, value: bigint): void {
  let v = value < 0n ? (1n << BigInt(size * 8)) + value : value;
  for (let k = 0; k < size; k++) {
    buf[offset + k] = Number(v & 0xffn);
    v >>= 8n;
  }
}

describe("fromChainlinkSolana: real devnet BTC/USD account", () => {
  it("decodes the header and the latest transmission", () => {
    const feed = decodeChainlinkSolana(bytes());
    expect(feed.description).toBe(fx.expected.description);
    expect(feed.version).toBe(2n);
    expect(feed.decimals).toBe(8n);
    expect(feed.latestRoundId).toBe(BigInt(fx.expected.latestRoundId as string));
    expect(feed.liveLength).toBe(1n);
    expect(feed.liveCursor).toBe(0n);
    expect(feed.latest).toEqual({
      slot: BigInt(fx.expected.slot as string),
      timestamp: BigInt(fx.expected.timestamp as string),
      answer: BigInt(fx.expected.answer as string),
    });
  });

  it("returns the observation (price in 1e-8 USD, round timestamp)", () => {
    const obs = fromChainlinkSolana(bytes(), {
      address: fx.address,
      feed: DEVNET_FEED,
      owner: fx.owner,
    });
    expect(obs).toEqual({ price: 5_919_483_061_240n, time: 1_795_870_518n });
    // $59,194.83, inside the band range
    expect(band(DEVNET.bands, obs.price)).toBe(4082n);
  });

  it("our base64 decoder matches Node's", () => {
    expect(base64ToBytes(fx.data)).toEqual(bytes());
    expect(base64ToBytes("")).toEqual(new Uint8Array(0));
    expect(base64ToBytes("AQID")).toEqual(new Uint8Array([1, 2, 3]));
    expect(base64ToBytes("AQI=")).toEqual(new Uint8Array([1, 2]));
  });
});


describe("fromChainlinkSolana: rejections", () => {
  it("wrong address or owner", () => {
    throwsRule(() => fromChainlinkSolana(bytes(), { address: CHAINLINK_STORE_PROGRAM, feed: DEVNET_FEED }), "OracleWrongAccount");
    throwsRule(() => fromChainlinkSolana(bytes(), { owner: "11111111111111111111111111111111" }), "OracleWrongOwner");
    expect(() => fromChainlinkSolana(bytes(), { owner: CHAINLINK_STORE_PROGRAM })).not.toThrow();
  });

  it("wrong discriminator or truncated data", () => {
    const b = bytes();
    b[0] = 0;
    throwsRule(() => fromChainlinkSolana(b), "OracleWrongAccount");
    throwsRule(() => fromChainlinkSolana(bytes().subarray(0, 199)), "OracleWrongAccount");
    throwsRule(() => fromChainlinkSolana(bytes().subarray(0, 247)), "OracleWrongAccount");
  });

  it("decimals other than 8", () => {
    const b = bytes();
    b[138] = 6;
    throwsRule(() => fromChainlinkSolana(b), "OracleBadDecimals");
  });

  it("answer ≤ 0, or no round yet", () => {
    for (const answer of [0n, -1n, -5_919_483_061_240n]) {
      const b = bytes();
      writeLE(b, 216, 16, answer);
      throwsRule(() => fromChainlinkSolana(b), "OracleBadAnswer");
    }
    const b = bytes();
    writeLE(b, 143, 4, 0n); // latest_round_id = 0
    throwsRule(() => fromChainlinkSolana(b), "OracleBadAnswer");
  });

  it("answer beyond u64 is MathOverflow", () => {
    const b = bytes();
    writeLE(b, 216, 16, 1n << 64n);
    throwsRule(() => fromChainlinkSolana(b), "MathOverflow");
  });

  it("reads the latest record of a longer ring buffer (cursor points at the next write)", () => {
    const base = bytes();
    const b = new Uint8Array(200 + 3 * 48);
    b.set(base.subarray(0, 200));
    writeLE(b, 148, 4, 3n); // live_length
    for (let k = 0; k < 3; k++) {
      writeLE(b, 200 + 48 * k, 8, BigInt(1000 + k));
      writeLE(b, 200 + 48 * k + 8, 4, BigInt(1_795_870_000 + k));
      writeLE(b, 200 + 48 * k + 16, 16, BigInt(6_000_000_000_000 + k));
    }
    writeLE(b, 152, 4, 1n); // cursor 1 → latest is index 0
    expect(fromChainlinkSolana(b)).toEqual({ price: 6_000_000_000_000n, time: 1_795_870_000n });
    writeLE(b, 152, 4, 0n); // cursor 0 → latest is index 2
    expect(fromChainlinkSolana(b)).toEqual({ price: 6_000_000_000_002n, time: 1_795_870_002n });
    writeLE(b, 148, 4, 0n);
    throwsRule(() => fromChainlinkSolana(b), "OracleWrongAccount");
  });
});

describe("fromHyperliquidPrecompile", () => {
  it("price = raw × 10^(2 + szDecimals): raw 599810, BTC szDecimals 5 → $59,981.0", () => {
    expect(hyperliquidPrice(599_810n, 5n)).toBe(5_998_100_000_000n);
    expect(fromHyperliquidPrecompile(599_810n, 5n, 1_795_870_518n)).toEqual({ price: 5_998_100_000_000n, time: 1_795_870_518n });
    expect(hyperliquidPrice(1n, 0n)).toBe(100n);
  });

  it("rejects a zero price and out-of-range values", () => {
    throwsRule(() => hyperliquidPrice(0n, 5n), "OracleBadAnswer");
    throwsRule(() => hyperliquidPrice(-1n, 5n), "OracleBadAnswer");
    throwsRule(() => hyperliquidPrice(1n << 62n, 5n), "MathOverflow");
    throwsRule(() => hyperliquidPrice(1n, 7n), "OracleBadDecimals");
  });

  it("decodes the precompile's ABI word", () => {
    expect(hyperliquidRawFromAbi("0x0000000000000000000000000000000000000000000000000000000000092702")).toBe(599_810n);
    expect(hyperliquidRawFromAbi("92702")).toBe(599_810n);
    expect(() => hyperliquidRawFromAbi("0xzz")).toThrow();
  });
});
