import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/chainlink-btc-usd-devnet.json";
import {
  BTC_USD_DEVNET_FEED,
  CHAINLINK_STORE_PROGRAM,
  ChainlinkDecodeError,
  decodeChainlinkFeed,
  roundToObservation,
  type FeedAccount,
} from "./chainlink";

function fixtureAccount(): FeedAccount {
  return {
    address: fixture.address,
    owner: fixture.owner,
    data: Uint8Array.from(Buffer.from(fixture.dataBase64, "base64")),
  };
}

function expectCode(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ChainlinkDecodeError);
    expect((e as ChainlinkDecodeError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe("decodeChainlinkFeed (fixture fetched from devnet 2026-11-28)", () => {
  it("decodes the latest round", () => {
    const round = decodeChainlinkFeed(fixtureAccount());
    expect(round.description).toBe(fixture.expected.description);
    expect(round.decimals).toBe(fixture.expected.decimals);
    expect(round.version).toBe(fixture.expected.version);
    expect(round.roundId).toBe(fixture.expected.latestRoundId);
    expect(round.answer).toBe(BigInt(fixture.expected.answer));
    expect(round.timestamp).toBe(BigInt(fixture.expected.timestamp));
    expect(round.slot).toBe(BigInt(fixture.expected.transmissionSlot));
  });

  it("produces a rulebook observation", () => {
    const obs = roundToObservation(decodeChainlinkFeed(fixtureAccount()));
    expect(obs).toEqual({ price: 5_917_390_000_000n, time: 1_795_870_347n });
  });

  it("the fixture is the configured devnet feed and owner", () => {
    expect(fixture.address).toBe(BTC_USD_DEVNET_FEED);
    expect(fixture.owner).toBe(CHAINLINK_STORE_PROGRAM);
  });

  it("rejects a different account address", () => {
    expectCode(() => decodeChainlinkFeed({ ...fixtureAccount(), address: CHAINLINK_STORE_PROGRAM }), "OracleWrongAccount");
  });

  it("rejects an account not owned by the Chainlink store program", () => {
    expectCode(
      () => decodeChainlinkFeed({ ...fixtureAccount(), owner: "11111111111111111111111111111111" }),
      "OracleWrongOwner",
    );
  });

  it("rejects a bad discriminator or a short account", () => {
    const acc = fixtureAccount();
    acc.data[0] = 0;
    expectCode(() => decodeChainlinkFeed(acc), "OracleBadLayout");
    expectCode(() => decodeChainlinkFeed({ ...fixtureAccount(), data: fixtureAccount().data.subarray(0, 200) }), "OracleBadLayout");
  });

  it("rejects decimals other than 8", () => {
    const acc = fixtureAccount();
    acc.data[138] = 9;
    expectCode(() => decodeChainlinkFeed(acc), "OracleBadDecimals");
  });

  it("rejects a zero or negative answer", () => {
    const zero = fixtureAccount();
    zero.data.fill(0, 216, 232);
    expectCode(() => decodeChainlinkFeed(zero), "OracleBadAnswer");
    const negative = fixtureAccount();
    negative.data.fill(0xff, 216, 232);
    expectCode(() => decodeChainlinkFeed(negative), "OracleBadAnswer");
  });

  it("rejects a feed with no rounds", () => {
    const acc = fixtureAccount();
    acc.data.fill(0, 143, 147);
    expectCode(() => decodeChainlinkFeed(acc), "OracleNoRound");
  });

  it("follows the live cursor in a multi-entry ring buffer", () => {
    // Build a 3-entry live buffer: cursor 1 means the latest entry is index 0.
    const base = fixtureAccount().data;
    const data = new Uint8Array(200 + 3 * 48);
    data.set(base.subarray(0, 200));
    const view = new DataView(data.buffer);
    view.setUint32(148, 3, true); // live_length
    view.setUint32(152, 1, true); // live_cursor
    const write = (idx: number, ts: number, answer: bigint) => {
      view.setUint32(200 + idx * 48 + 8, ts, true);
      view.setBigUint64(200 + idx * 48 + 16, answer, true);
    };
    write(0, 300, 7_000_000_000_000n);
    write(1, 100, 5_000_000_000_000n);
    write(2, 200, 6_000_000_000_000n);
    const round = decodeChainlinkFeed({ address: fixture.address, owner: fixture.owner, data });
    expect(round.timestamp).toBe(300n);
    expect(round.answer).toBe(7_000_000_000_000n);
  });
});
