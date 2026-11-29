import type { AppClient } from "../solana-client";
import { ChainData } from "./chain-data";
import type { PriceLandData } from "./types";

export type * from "./types";

/** The app always reads the deployed program. */
export function createDataSource(client: AppClient): PriceLandData {
  return new ChainData(client);
}
