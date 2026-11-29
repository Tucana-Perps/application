"use client";

import type { UserId } from "@priceland/engine";
import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, useSyncExternalStore } from "react";
import type { BandRange, PeriodRange, PriceLandData, UserAction } from "./data/types";
import type { PriceFeed, PriceSnapshot } from "./price-feed";
import type { AppClient } from "./solana-client";

// ---------- app context ----------

export interface AccountState {
  /** The acting address: the connected wallet. */
  address: UserId | null;
  source: "wallet" | null;
  walletName: string | null;
}

export interface AppContextValue {
  client: AppClient;
  data: PriceLandData;
  feed: PriceFeed;
  account: AccountState;
  openWalletDialog: () => void;
  disconnect: () => void;
  openSlot: (p: bigint, i: bigint) => void;
  /** Build, simulate and show the review dialog; the player confirms from there. */
  review: (action: UserAction) => void;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside <Providers>");
  return ctx;
}

// ---------- clocks ----------

function makeTicker(ms: number) {
  let now = 0;
  const listeners = new Set<() => void>();
  let id: ReturnType<typeof setInterval> | null = null;
  return {
    subscribe(l: () => void) {
      listeners.add(l);
      if (!id) {
        now = Date.now();
        id = setInterval(() => {
          now = Date.now();
          for (const x of listeners) x();
        }, ms);
      }
      return () => {
        listeners.delete(l);
        if (listeners.size === 0 && id) {
          clearInterval(id);
          id = null;
        }
      };
    },
    // Stable between ticks, as useSyncExternalStore requires.
    get: () => {
      if (now === 0) now = Date.now();
      return now;
    },
  };
}

const secondTicker = makeTicker(1000);
const fastTicker = makeTicker(200);
const secOf = (ms: number) => Math.floor(ms / 1000);

/** Wall-clock Unix seconds, ticking each second. 0 on the server (renders show placeholders). */
export function useNowSec(): bigint {
  const s = useSyncExternalStore(secondTicker.subscribe, () => secOf(secondTicker.get()), () => 0);
  return BigInt(s);
}

/** Wall-clock ms at 5 Hz, for rent counters. */
export function useNowMs(): bigint {
  const ms = useSyncExternalStore(fastTicker.subscribe, fastTicker.get, () => 0);
  return BigInt(ms);
}

// ---------- live price ----------

const serverPrice: PriceSnapshot = { status: "connecting", round: null, receivedAt: 0, via: null, error: null };

export function usePrice(): PriceSnapshot {
  const { feed } = useApp();
  return useSyncExternalStore(feed.subscribe, feed.getSnapshot, () => serverPrice);
}

// ---------- data queries ----------
// Keys never contain bigints (TanStack hashes keys with JSON.stringify).

export const qk = {
  config: () => ["pl", "config"] as const,
  status: () => ["pl", "config", "status"] as const,
  periods: (r: PeriodRange) => ["pl", "periods", `${r.from}`, `${r.to}`] as const,
  slots: (r: PeriodRange, b?: BandRange) => ["pl", "slots", `${r.from}`, `${r.to}`, `${b?.from ?? ""}`, `${b?.to ?? ""}`] as const,
  slot: (p: bigint, i: bigint) => ["pl", "slot", `${p}`, `${i}`] as const,
  history: (p: bigint, i: bigint) => ["pl", "history", `${p}`, `${i}`] as const,
  player: (u: string) => ["pl", "player", u] as const,
  owned: (u: string) => ["pl", "owned", u] as const,
  wallet: (u: string) => ["pl", "wallet", u] as const,
  unlocks: () => ["pl", "unlocks"] as const,
};

export function useConfig() {
  const { data } = useApp();
  return useQuery({ queryKey: qk.config(), queryFn: () => data.getConfig() });
}

/** Whether the program is initialized on this cluster, and the USDC mint it pins. */
export function useChainStatus() {
  const { data } = useApp();
  return useQuery({ queryKey: qk.status(), queryFn: () => data.getStatus() });
}

export function usePeriods(range: PeriodRange | null) {
  const { data } = useApp();
  return useQuery({
    queryKey: range ? qk.periods(range) : ["pl", "periods", "none"],
    queryFn: () => data.getPeriods(range!),
    enabled: range !== null,
    placeholderData: (prev) => prev,
  });
}

export function useSlots(range: PeriodRange | null, bands?: BandRange) {
  const { data } = useApp();
  return useQuery({
    queryKey: range ? qk.slots(range, bands) : ["pl", "slots", "none"],
    queryFn: () => data.getSlots(range!, bands),
    enabled: range !== null,
    placeholderData: (prev) => prev,
  });
}

export function useSlot(p: bigint | null, i: bigint | null) {
  const { data } = useApp();
  return useQuery({
    queryKey: p !== null && i !== null ? qk.slot(p, i) : ["pl", "slot", "none"],
    queryFn: () => data.getSlot(p!, i!),
    enabled: p !== null && i !== null,
  });
}

export function useBidHistory(p: bigint | null, i: bigint | null) {
  const { data } = useApp();
  return useQuery({
    queryKey: p !== null && i !== null ? qk.history(p, i) : ["pl", "history", "none"],
    queryFn: () => data.getBidHistory(p!, i!),
    enabled: p !== null && i !== null,
  });
}

export function usePlayer(user: string | null) {
  const { data } = useApp();
  return useQuery({
    queryKey: user ? qk.player(user) : ["pl", "player", "none"],
    queryFn: () => data.getPlayer(user!),
    enabled: user !== null,
  });
}

export function useOwnedSlots(user: string | null) {
  const { data } = useApp();
  return useQuery({
    queryKey: user ? qk.owned(user) : ["pl", "owned", "none"],
    queryFn: () => data.getOwnedSlots(user!),
    enabled: user !== null,
  });
}

export function useWalletBalance(user: string | null) {
  const { data } = useApp();
  return useQuery({
    queryKey: user ? qk.wallet(user) : ["pl", "wallet", "none"],
    queryFn: () => data.getWalletBalance(user!),
    enabled: user !== null,
  });
}

export function useUnlocks() {
  const { data } = useApp();
  return useQuery({ queryKey: qk.unlocks(), queryFn: () => data.getFrontierUnlocks() });
}
