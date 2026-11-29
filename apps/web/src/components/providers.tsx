"use client";

import { ClientProvider } from "@solana/react";
import { useConnectedWallet, useDisconnect } from "@solana/kit-plugin-wallet/react";
import { QueryClient, QueryClientProvider, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { toast, Toaster } from "sonner";
import { roundToObservation } from "@/lib/chainlink";
import { createDataSource } from "@/lib/data";
import { DEMO_ACCOUNT } from "@/lib/data/mock-data";
import type { DataEvent, UserAction } from "@/lib/data/types";
import { publicEnv } from "@/lib/env";
import { formatUsdc, shortAddress } from "@/lib/format";
import { AppContext, qk, type AccountState, type AppContextValue } from "@/lib/hooks";
import { PriceFeed } from "@/lib/price-feed";
import { getAppClient, type AppClient } from "@/lib/solana-client";
import { FaucetDialog } from "./faucet-dialog";
import { SlotDrawer } from "./slot-drawer";
import { TooltipProvider } from "./ui/tooltip";
import { TxReviewDialog } from "./tx-review-dialog";
import { WalletDialog } from "./wallet-dialog";

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => getAppClient());
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Mock pushes every change as an event; chain also polls until subscriptions exist.
            staleTime: publicEnv.dataSource === "mock" ? Infinity : 10_000,
            refetchInterval: publicEnv.dataSource === "mock" ? false : 15_000,
            refetchOnWindowFocus: publicEnv.dataSource === "chain",
            retry: 1,
          },
        },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <ClientProvider client={client}>
        <TooltipProvider delayDuration={150}>
          <AppProvider client={client}>{children}</AppProvider>
          <Toaster theme="dark" position="bottom-right" toastOptions={{ className: "font-sans" }} />
        </TooltipProvider>
      </ClientProvider>
    </QueryClientProvider>
  );
}

function keysFor(e: DataEvent): QueryKey[] {
  switch (e.scope) {
    case "config":
      return [qk.config()];
    case "slots":
      return [["pl", "slots"], qk.slot(e.p, e.i), qk.history(e.p, e.i), ["pl", "owned"]];
    case "periods":
      return [["pl", "periods"]];
    case "player":
      return [qk.player(e.user)];
    case "wallet":
      return [qk.wallet(e.user)];
    case "unlocks":
      return [qk.unlocks()];
    case "all":
      return [["pl"]];
    default:
      return [];
  }
}

function AppProvider({ client, children }: { client: AppClient; children: ReactNode }) {
  const queryClient = useQueryClient();
  // Both are inert until used (no fetches or timers in constructors), so SSR stays clean.
  const [data] = useState(() => createDataSource(publicEnv.dataSource, client));
  const [feed] = useState(() => new PriceFeed(client));

  const connected = useConnectedWallet(client);
  const { dispatch: disconnectWallet } = useDisconnect(client);
  const [demo, setDemo] = useState(false);
  const account: AccountState = useMemo(() => {
    if (demo) return { address: DEMO_ACCOUNT, source: "demo", walletName: "Demo account" };
    if (connected) return { address: connected.account.address, source: "wallet", walletName: connected.wallet.name };
    return { address: null, source: null, walletName: null };
  }, [demo, connected]);

  const [walletOpen, setWalletOpen] = useState(false);
  const [faucetOpen, setFaucetOpen] = useState(false);
  const [slot, setSlot] = useState<{ p: bigint; i: bigint } | null>(null);
  const [reviewing, setReviewing] = useState<UserAction | null>(null);

  // Live Chainlink feed → display, and → mock checkpoints.
  useEffect(() => {
    const off = feed.onRound((round) => data.ingestObservation(roundToObservation(round)));
    feed.start();
    return () => {
      off();
      feed.stop();
    };
  }, [feed, data]);

  // Data events → query invalidations (batched), plus outbid notices for this player.
  useEffect(() => {
    void data.ready();
    const pending = new Map<string, QueryKey>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = data.subscribe((e) => {
      if (e.scope === "outbid") {
        if (e.user === account.address) {
          toast.warning(`Outbid on band #${e.i}`, {
            description: `${formatUsdc(e.amount)} USDC moved to your refund balance.`,
          });
        }
        return;
      }
      for (const k of keysFor(e)) pending.set(JSON.stringify(k), k);
      timer ??= setTimeout(() => {
        timer = null;
        for (const k of pending.values()) void queryClient.invalidateQueries({ queryKey: k });
        pending.clear();
      }, 60);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [data, queryClient, account.address]);

  // Mock: the first address to connect inherits the seeded demo player's land.
  useEffect(() => {
    if (account.address && data.adoptViewer) data.adoptViewer(account.address);
  }, [account.address, data]);

  const requestFaucet = useCallback(() => {
    if (!account.address) {
      setWalletOpen(true);
      return;
    }
    if (data.kind === "chain") {
      setFaucetOpen(true);
      return;
    }
    const user = account.address;
    data
      .requestFaucet(user, null)
      .then((r) => toast.success(`+${formatUsdc(r.amount)} demo USDC`, { description: "Mock faucet: credited locally." }))
      .catch((e: unknown) => toast.error("Faucet failed", { description: String(e) }));
  }, [account.address, data]);

  const value: AppContextValue = useMemo(
    () => ({
      client,
      data,
      feed,
      account,
      openWalletDialog: () => setWalletOpen(true),
      selectDemoAccount: () => {
        setDemo(true);
        setWalletOpen(false);
        toast.message(`Using demo account ${shortAddress(DEMO_ACCOUNT)}`, { description: "Mock mode only. Nothing can be signed." });
      },
      disconnect: () => {
        if (demo) setDemo(false);
        else disconnectWallet();
      },
      openSlot: (p, i) => setSlot({ p, i }),
      review: (action) => {
        if (!account.address) setWalletOpen(true);
        else setReviewing(action);
      },
      requestFaucet,
    }),
    [client, data, feed, account, demo, disconnectWallet, requestFaucet],
  );

  return (
    <AppContext.Provider value={value}>
      {children}
      <WalletDialog open={walletOpen} onOpenChange={setWalletOpen} />
      <FaucetDialog open={faucetOpen} onOpenChange={setFaucetOpen} />
      <SlotDrawer slot={slot} onClose={() => setSlot(null)} />
      <TxReviewDialog action={reviewing} onClose={() => setReviewing(null)} />
    </AppContext.Provider>
  );
}
