import type { AppClient } from "../solana-client";
import { ChainData } from "./chain-data";
import { MockData } from "./mock-data";
import type { DataSourceKind, PriceLandData } from "./types";

export type * from "./types";

/** NEXT_PUBLIC_DATA_SOURCE=mock|chain picks the implementation (default mock). */
export function createDataSource(kind: DataSourceKind, client: AppClient): PriceLandData {
  return kind === "chain" ? new ChainData(client) : new MockData();
}
