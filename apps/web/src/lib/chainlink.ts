// Chainlink Data Feed (OCR2 store program) decoder for the browser.
//
// Reads the `Transmissions` account of the Chainlink store program, the same account the
// `public_checkpoint` instruction reads on-chain (spec 3.2). The web app uses it only for display;
// settlement always happens on-chain. Layout (chainlink-solana `programs/store/src/state.rs`):
//
//   0   [8]  Anchor discriminator = sha256("account:Transmissions")[0..8]
//   8   u8   version              9   u8  state
//   10  [32] owner                42  [32] proposed_owner       74 [32] writer
//   106 [32] description (UTF-8, NUL padded)
//   138 u8   decimals             139 u32 flagging_threshold
//   143 u32  latest_round_id      147 u8  granularity
//   148 u32  live_length          152 u32 live_cursor           156 u32 historical_cursor
//   200      live ring buffer of `live_length` Transmission records (48 bytes each), then history
//
//   Transmission: 0 u64 slot | 8 u32 timestamp | 12 u32 pad | 16 i128 answer | 32 [16] pad
//
// The latest round is live[(live_cursor + live_length - 1) % live_length], as in the store
// program's `latest()`. All integers are little-endian.

import type { Observation } from "@priceland/engine";

export const CHAINLINK_STORE_PROGRAM = "HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny";
export const BTC_USD_DEVNET_FEED = "6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe";
export const FEED_DECIMALS = 8;

const DISCRIMINATOR = Uint8Array.from([0x60, 0xb3, 0x45, 0x42, 0x80, 0x81, 0x49, 0x75]);
const OFFSET = {
  version: 8,
  description: 106,
  decimals: 138,
  latestRoundId: 143,
  liveLength: 148,
  liveCursor: 152,
} as const;
const HEADER_SIZE = 200;
const TRANSMISSION_SIZE = 48;
const U64_MAX = (1n << 64n) - 1n;

export type ChainlinkErrorCode =
  | "OracleWrongAccount"
  | "OracleWrongOwner"
  | "OracleBadDecimals"
  | "OracleBadAnswer"
  | "OracleBadLayout"
  | "OracleNoRound";

export class ChainlinkDecodeError extends Error {
  constructor(
    readonly code: ChainlinkErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ChainlinkDecodeError";
  }
}

export interface FeedAccount {
  /** The account address the bytes came from. */
  address: string;
  /** The account owner as reported by the RPC. */
  owner: string;
  data: Uint8Array;
}

export interface FeedExpectation {
  feed: string;
  program: string;
  decimals: number;
}

export const DEVNET_BTC_USD: FeedExpectation = {
  feed: BTC_USD_DEVNET_FEED,
  program: CHAINLINK_STORE_PROGRAM,
  decimals: FEED_DECIMALS,
};

export interface ChainlinkRound {
  /** Latest answer, in 10^-decimals USD (1e-8 for BTC/USD). Always > 0 and fits u64. */
  answer: bigint;
  decimals: number;
  /** Round transmission timestamp, Unix seconds. */
  timestamp: bigint;
  /** Solana slot of the transmission. */
  slot: bigint;
  roundId: number;
  description: string;
  version: number;
}

function readI128LE(view: DataView, offset: number): bigint {
  const lo = view.getBigUint64(offset, true);
  const hi = view.getBigInt64(offset + 8, true);
  return (hi << 64n) | lo;
}

/**
 * Validates and decodes a Chainlink feed account. Checks, in order: the address is the configured
 * feed, the owner is the Chainlink store program (both checked before any byte is read), the
 * discriminator and size, decimals, that a round exists, and that the answer is positive.
 */
export function decodeChainlinkFeed(
  account: FeedAccount,
  expected: FeedExpectation = DEVNET_BTC_USD,
): ChainlinkRound {
  if (account.address !== expected.feed) {
    throw new ChainlinkDecodeError("OracleWrongAccount", `Account ${account.address} is not the configured feed`);
  }
  if (account.owner !== expected.program) {
    throw new ChainlinkDecodeError("OracleWrongOwner", `Feed owner ${account.owner} is not the Chainlink store program`);
  }
  const { data } = account;
  if (data.length < HEADER_SIZE + TRANSMISSION_SIZE) {
    throw new ChainlinkDecodeError("OracleBadLayout", `Feed account too small (${data.length} bytes)`);
  }
  for (let k = 0; k < DISCRIMINATOR.length; k++) {
    if (data[k] !== DISCRIMINATOR[k]) {
      throw new ChainlinkDecodeError("OracleBadLayout", "Not a Chainlink Transmissions account");
    }
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const decimals = view.getUint8(OFFSET.decimals);
  if (decimals !== expected.decimals) {
    throw new ChainlinkDecodeError("OracleBadDecimals", `Feed decimals are ${decimals}, expected ${expected.decimals}`);
  }
  const roundId = view.getUint32(OFFSET.latestRoundId, true);
  const liveLength = view.getUint32(OFFSET.liveLength, true);
  const liveCursor = view.getUint32(OFFSET.liveCursor, true);
  if (roundId === 0 || liveLength === 0) {
    throw new ChainlinkDecodeError("OracleNoRound", "Feed has no rounds yet");
  }
  const index = (liveCursor + liveLength - 1) % liveLength;
  const at = HEADER_SIZE + index * TRANSMISSION_SIZE;
  if (at + TRANSMISSION_SIZE > data.length) {
    throw new ChainlinkDecodeError("OracleBadLayout", "Live buffer index outside the account");
  }
  const slot = view.getBigUint64(at, true);
  const timestamp = BigInt(view.getUint32(at + 8, true));
  const answer = readI128LE(view, at + 16);
  if (answer <= 0n || answer > U64_MAX) {
    throw new ChainlinkDecodeError("OracleBadAnswer", `Feed answer ${answer} is not a positive u64`);
  }
  const descBytes = data.subarray(OFFSET.description, OFFSET.description + 32);
  const end = descBytes.indexOf(0);
  const description = new TextDecoder().decode(end === -1 ? descBytes : descBytes.subarray(0, end));
  return {
    answer,
    decimals,
    timestamp,
    slot,
    roundId,
    description,
    version: view.getUint8(OFFSET.version),
  };
}

/** The adapter output the rulebook consumes: price in 1e-8 USD, time in Unix seconds. */
export function roundToObservation(round: ChainlinkRound): Observation {
  return { price: round.answer, time: round.timestamp };
}
