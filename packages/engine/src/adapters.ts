// Oracle adapters (spec 3.2): turn a chain's oracle data into an Observation { price, time }.
// price is in 1e-8 USD and time in Unix seconds. The rule engine only ever sees observations.
import { fail } from "./errors.js";
import { U64_MAX, u64 } from "./math.js";
import type { Observation } from "./types.js";

// ---------------------------------------------------------------------------------------------
// Chainlink Data Feeds on Solana (OCR2 store program).
//
// Account layout, as read by the `chainlink_solana` crate 2.0.8 (`v2::read_feed_v2`):
//   [0, 8)      Anchor discriminator sha256("account:Transmissions")[0..8]
//   [8, 200)    header (Borsh, 152 bytes used, HEADER_SIZE = 192):
//                 version u8, state u8, owner, proposed_owner, writer (32 bytes each),
//                 description [u8; 32], decimals u8, flagging_threshold u32, latest_round_id u32,
//                 granularity u8, live_length u32, live_cursor u32, historical_cursor u32
//   [200, …)    live ring buffer of `live_length` Transmission records (48 bytes, repr(C)):
//                 slot u64, timestamp u32, _padding0 u32, answer i128, _padding1 u64, _padding2 u64
// The latest transmission is at index (live_cursor + live_length − 1) % live_length (the cursor
// points at the next write). Current feeds have live_length = 1, so it is the record at offset 200.
// All integers are little-endian.
// ---------------------------------------------------------------------------------------------

export const CHAINLINK_STORE_PROGRAM = "HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny";
export const CHAINLINK_TRANSMISSIONS_DISCRIMINATOR: readonly number[] = Object.freeze([96, 179, 69, 66, 128, 129, 73, 117]);
export const CHAINLINK_HEADER_OFFSET = 8;
export const CHAINLINK_HEADER_SIZE = 192;
export const CHAINLINK_TRANSMISSION_SIZE = 48;
const LIVE_OFFSET = CHAINLINK_HEADER_OFFSET + CHAINLINK_HEADER_SIZE;

export interface ChainlinkTransmission {
  slot: bigint;
  timestamp: bigint;
  answer: bigint;
}

export interface ChainlinkFeed {
  version: bigint;
  state: bigint;
  description: string;
  decimals: bigint;
  latestRoundId: bigint;
  liveLength: bigint;
  liveCursor: bigint;
  /** The latest transmission, or null if no round has been written (latest_round_id = 0). */
  latest: ChainlinkTransmission | null;
}

function readUint(data: Uint8Array, offset: number, bytes: number): bigint {
  let v = 0n;
  for (let k = bytes - 1; k >= 0; k--) v = (v << 8n) | BigInt(data[offset + k] ?? 0);
  return v;
}

function readU32Index(data: Uint8Array, offset: number): number {
  return ((data[offset] ?? 0) | ((data[offset + 1] ?? 0) << 8) | ((data[offset + 2] ?? 0) << 16) | ((data[offset + 3] ?? 0) << 24)) >>> 0;
}

function readI128(data: Uint8Array, offset: number): bigint {
  const v = readUint(data, offset, 16);
  return v >= 1n << 127n ? v - (1n << 128n) : v;
}

/**
 * Decodes a Chainlink Transmissions account. Throws OracleWrongAccount when the data is not one
 * (too short, wrong discriminator, empty or truncated ring buffer).
 */
export function decodeChainlinkSolana(data: Uint8Array): ChainlinkFeed {
  if (data.length < LIVE_OFFSET) fail("OracleWrongAccount", "account data shorter than the Transmissions header");
  for (let k = 0; k < 8; k++) {
    if (data[k] !== CHAINLINK_TRANSMISSIONS_DISCRIMINATOR[k]) fail("OracleWrongAccount", "not a Transmissions account");
  }
  const h = CHAINLINK_HEADER_OFFSET;
  let description = "";
  for (let k = 0; k < 32; k++) {
    const c = data[h + 98 + k] ?? 0;
    if (c === 0) break;
    description += String.fromCharCode(c);
  }
  const liveLength = readU32Index(data, h + 140);
  const liveCursor = readU32Index(data, h + 144);
  const latestRoundId = readUint(data, h + 135, 4);
  let latest: ChainlinkTransmission | null = null;
  if (latestRoundId !== 0n) {
    if (liveLength === 0) fail("OracleWrongAccount", "live_length is 0");
    const index = (liveCursor + liveLength - 1) % liveLength;
    const at = LIVE_OFFSET + index * CHAINLINK_TRANSMISSION_SIZE;
    if (data.length < at + CHAINLINK_TRANSMISSION_SIZE) fail("OracleWrongAccount", "ring buffer truncated");
    latest = {
      slot: readUint(data, at, 8),
      timestamp: readUint(data, at + 8, 4),
      answer: readI128(data, at + 16),
    };
  }
  return {
    version: readUint(data, h, 1),
    state: readUint(data, h + 1, 1),
    description,
    decimals: readUint(data, h + 130, 1),
    latestRoundId,
    liveLength: BigInt(liveLength),
    liveCursor: BigInt(liveCursor),
    latest,
  };
}

export interface ChainlinkCheckOptions {
  /** The account's address (base58). Checked against `feed` when both are given. */
  address?: string;
  /** The configured feed address (base58). */
  feed?: string;
  /** The account's owner program (base58). Checked against `program` when given. */
  owner?: string;
  /** The expected owner program; defaults to the Chainlink store program. */
  program?: string;
  /** Required decimals; defaults to 8. */
  decimals?: bigint;
}

/**
 * Chainlink Solana feed account → Observation { price: answer, time: round timestamp }.
 * Checks in the program's order: address (OracleWrongAccount), owner (OracleWrongOwner),
 * layout (OracleWrongAccount), decimals = 8 (OracleBadDecimals), a round exists and answer > 0
 * (OracleBadAnswer), answer fits u64 (MathOverflow). Staleness and ordering are rule checks
 * made by Checkpoint, not here.
 */
export function fromChainlinkSolana(data: Uint8Array, opts: ChainlinkCheckOptions = {}): Observation {
  if (opts.address !== undefined && opts.feed !== undefined && opts.address !== opts.feed) {
    fail("OracleWrongAccount", `${opts.address} is not the configured feed`);
  }
  if (opts.owner !== undefined && opts.owner !== (opts.program ?? CHAINLINK_STORE_PROGRAM)) {
    fail("OracleWrongOwner", `owner ${opts.owner}`);
  }
  const feed = decodeChainlinkSolana(data);
  if (feed.decimals !== (opts.decimals ?? 8n)) fail("OracleBadDecimals", `decimals ${feed.decimals}`);
  if (!feed.latest) fail("OracleBadAnswer", "no round yet");
  if (feed.latest.answer <= 0n) fail("OracleBadAnswer", `answer ${feed.latest.answer}`);
  return { price: u64(feed.latest.answer), time: feed.latest.timestamp };
}

/** Decodes base64 account data (as returned by getAccountInfo with encoding "base64"). */
export function base64ToBytes(b64: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = b64.replace(/[\s=]/g, "");
  const out = new Uint8Array((clean.length * 3) >> 2);
  let buffer = 0;
  let bits = 0;
  let n = 0;
  for (const ch of clean) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new Error(`invalid base64 character ${JSON.stringify(ch)}`);
    buffer = ((buffer << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (buffer >> bits) & 0xff;
    }
  }
  return out.subarray(0, n);
}

// ---------------------------------------------------------------------------------------------
// Hyperliquid (HyperEVM) oracle precompile 0x…0807, perp index 0 (BTC).
// The precompile returns raw in units of 10^−(6 − szDecimals) USD, so in 1e-8 USD the price is
// raw × 10^(2 + szDecimals). BTC szDecimals is 5: raw 599810 → 5_998_100_000_000 ($59,981.0).
// There is no oracle timestamp; time is block.timestamp.
// ---------------------------------------------------------------------------------------------

/** raw × 10^(2 + szDecimals). OracleBadAnswer if raw is 0; MathOverflow if it does not fit u64. */
export function hyperliquidPrice(raw: bigint, szDecimals: bigint): bigint {
  if (raw <= 0n) fail("OracleBadAnswer", `raw ${raw}`);
  if (raw > U64_MAX) fail("MathOverflow", "raw does not fit u64");
  if (szDecimals < 0n || szDecimals > 6n) fail("OracleBadDecimals", `szDecimals ${szDecimals}`);
  return u64(raw * 10n ** (2n + szDecimals));
}

/** Hyperliquid precompile reading → Observation { price: raw × 10^(2 + szDecimals), time: blockTimestamp }. */
export function fromHyperliquidPrecompile(raw: bigint, szDecimals: bigint, blockTimestamp: bigint): Observation {
  return { price: hyperliquidPrice(raw, szDecimals), time: u64(blockTimestamp) };
}

/** Decodes the precompile's ABI return value (a 32-byte uint64 word, hex with or without 0x). */
export function hyperliquidRawFromAbi(hex: string): bigint {
  const h = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (!/^[0-9a-fA-F]{1,64}$/.test(h)) throw new Error("expected a hex word of at most 32 bytes");
  return u64(BigInt(`0x${h}`));
}
