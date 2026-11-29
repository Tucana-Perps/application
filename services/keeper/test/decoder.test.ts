import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decodeTransmissions, FeedDecodeError, TRANSMISSIONS_DISCRIMINATOR } from "../src/feed/decoder.js";
import { buildTransmissions, FEED, loadFixture, STORE_PROGRAM } from "./helpers.js";

describe("decodeTransmissions", () => {
  it("decodes the real devnet BTC/USD account fetched with getAccountInfo", () => {
    const fixture = loadFixture();
    expect(fixture.address).toBe(FEED);
    expect(fixture.value.owner).toBe(STORE_PROGRAM);

    const data = Buffer.from(fixture.value.data[0], "base64");
    expect(data.length).toBe(fixture.value.space);

    const round = decodeTransmissions(data);
    expect(round).toEqual({
      version: 2,
      description: "BTC / USD",
      decimals: 8,
      roundId: 42062851,
      slot: 527234846n,
      timestamp: 1795870653n,
      answer: 5922565000000n, // $59,225.65000000
    });
    // The round was written shortly before the RPC context slot it was read at.
    expect(round.slot).toBeLessThanOrEqual(BigInt(fixture.context.slot));
    expect(new Date(Number(round.timestamp) * 1000).toISOString().slice(0, 10)).toBe(
      fixture.fetchedAt.slice(0, 10),
    );
  });

  it("uses the Anchor discriminator of the Transmissions account", () => {
    const expected = createHash("sha256").update("account:Transmissions").digest().subarray(0, 8);
    expect(Buffer.from(TRANSMISSIONS_DISCRIMINATOR)).toEqual(expected);
  });

  it("reads the latest entry of a live ring buffer (cursor points at the next write)", () => {
    const rounds = [
      { slot: 30n, timestamp: 1_700_000_030n, answer: 300n },
      { slot: 10n, timestamp: 1_700_000_010n, answer: 100n },
      { slot: 20n, timestamp: 1_700_000_020n, answer: 200n },
    ];
    // Next write goes to index 1, so the latest is index 0.
    expect(decodeTransmissions(buildTransmissions({ rounds, liveCursor: 1 })).answer).toBe(300n);
    // Next write goes to index 0, so the latest is the last index.
    expect(decodeTransmissions(buildTransmissions({ rounds, liveCursor: 0 })).answer).toBe(200n);
  });

  it("decodes negative and wide i128 answers", () => {
    const wide = (1n << 70n) + 5n;
    expect(decodeTransmissions(buildTransmissions({ rounds: [{ slot: 1n, timestamp: 1n, answer: wide }] })).answer).toBe(wide);
    expect(decodeTransmissions(buildTransmissions({ rounds: [{ slot: 1n, timestamp: 1n, answer: -42n }] })).answer).toBe(-42n);
  });

  it("rejects malformed accounts", () => {
    const good = buildTransmissions({ rounds: [{ slot: 1n, timestamp: 1n, answer: 1n }] });
    expect(() => decodeTransmissions(good.subarray(0, 100))).toThrow(FeedDecodeError);

    const wrongDisc = good.slice();
    wrongDisc[0] = 0;
    expect(() => decodeTransmissions(wrongDisc)).toThrow(/not a Transmissions account/);

    expect(() => decodeTransmissions(buildTransmissions({ rounds: [{ slot: 1n, timestamp: 1n, answer: 1n }], roundId: 0 }))).toThrow(
      /no rounds/,
    );

    const lying = good.slice();
    new DataView(lying.buffer).setUint32(148, 5, true); // claims 5 live entries, has 1
    expect(() => decodeTransmissions(lying)).toThrow(/too short/);
  });
});
