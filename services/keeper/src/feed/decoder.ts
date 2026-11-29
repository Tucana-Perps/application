// Decoder for a Chainlink Solana data feed account (the OCR2 "store" program's `Transmissions`).
//
// Account layout (little-endian), as written by store program HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny
// and read by the `chainlink_solana` crate's direct account read:
//
//   0   [8]   Anchor discriminator = sha256("account:Transmissions")[0..8]
//   8   u8    version
//   9   u8    state
//   10  [32]  owner
//   42  [32]  proposed_owner
//   74  [32]  writer
//   106 [32]  description (UTF-8, NUL padded), e.g. "BTC / USD"
//   138 u8    decimals
//   139 u32   flagging_threshold
//   143 u32   latest_round_id
//   147 u8    granularity
//   148 u32   live_length
//   152 u32   live_cursor        (next slot to write in the live ring buffer)
//   156 u32   historical_cursor
//   …         header is padded to 8 + 192 = 200 bytes
//   200       live ring buffer: live_length × Transmission (48 bytes each), then the historical buffer
//
//   Transmission: slot u64 @0, timestamp u32 @8, padding u32 @12, answer i128 @16, padding u64 ×2 @32
//
// The latest round is live[(live_cursor + live_length − 1) % live_length].

export const TRANSMISSIONS_DISCRIMINATOR = Uint8Array.from([0x60, 0xb3, 0x45, 0x42, 0x80, 0x81, 0x49, 0x75]);
export const HEADER_END = 8 + 192;
export const TRANSMISSION_SIZE = 48;

export interface ChainlinkRound {
  version: number;
  description: string;
  decimals: number;
  roundId: number;
  /** Slot in which the round was written. */
  slot: bigint;
  /** Round timestamp, Unix seconds. */
  timestamp: bigint;
  /** Signed answer; with decimals = 8 it is in 1e-8 USD, the rulebook's price unit. */
  answer: bigint;
}

export class FeedDecodeError extends Error {
  constructor(message: string) {
    super(`feed decode: ${message}`);
    this.name = "FeedDecodeError";
  }
}

export function decodeTransmissions(data: Uint8Array): ChainlinkRound {
  if (data.length < HEADER_END + TRANSMISSION_SIZE) {
    throw new FeedDecodeError(`account too short (${data.length} bytes)`);
  }
  for (let k = 0; k < TRANSMISSIONS_DISCRIMINATOR.length; k++) {
    if (data[k] !== TRANSMISSIONS_DISCRIMINATOR[k]) throw new FeedDecodeError("not a Transmissions account");
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const version = view.getUint8(8);
  const description = new TextDecoder().decode(data.subarray(106, 138)).replace(/\0+$/, "");
  const decimals = view.getUint8(138);
  const roundId = view.getUint32(143, true);
  const liveLength = view.getUint32(148, true);
  const liveCursor = view.getUint32(152, true);

  if (roundId === 0) throw new FeedDecodeError("feed has no rounds yet");
  if (liveLength === 0) throw new FeedDecodeError("live_length is 0");
  if (data.length < HEADER_END + liveLength * TRANSMISSION_SIZE) {
    throw new FeedDecodeError(`account too short for live_length ${liveLength}`);
  }

  const index = (liveCursor + liveLength - 1) % liveLength;
  const at = HEADER_END + index * TRANSMISSION_SIZE;
  const slot = view.getBigUint64(at, true);
  const timestamp = BigInt(view.getUint32(at + 8, true));
  const answerLo = view.getBigUint64(at + 16, true);
  const answerHi = view.getBigInt64(at + 24, true);
  const answer = (answerHi << 64n) | answerLo;

  return { version, description, decimals, roundId, slot, timestamp, answer };
}
