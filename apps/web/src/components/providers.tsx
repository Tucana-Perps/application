"use client";

import { ClientProvider } from "@solana/react";
import { useConnectedWallet, useDisconnect } from "@solana/kit-plugin-wallet/react";
import { QueryClient, QueryClientProvider, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast, Toaster } from "sonner";
import { roundToObservation } from "@/lib/chainlink";
import { createDataSource } from "@/lib/data";
import type { DataEvent, UserAction } from "@/lib/data/types";
import { formatUsdc } from "@/lib/format";
import { AppContext, qk, type AccountState, type AppContextValue } from "@/lib/hooks";
import { PriceFeed } from "@/lib/price-feed";
import { getAppClient, type AppClient } from "@/lib/solana-client";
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
            // Account subscriptions push changes; polling keeps screens fresh while they are down.
            staleTime: 10_000,
            refetchInterval: 15_000,
            refetchOnWindowFocus: true,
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
  const [data] = useState(() => createDataSource(client));
  const [feed] = useState(() => new PriceFeed(client));

  const connected = useConnectedWallet(client);
  const { dispatch: disconnectWallet } = useDisconnect(client);
  const account: AccountState = useMemo(() => {
    if (connected) return { address: connected.account.address, source: "wallet", walletName: connected.wallet.name };
    return { address: null, source: null, walletName: null };
  }, [connected]);

  const [walletOpen, setWalletOpen] = useState(false);
  const [slot, setSlot] = useState<{ p: bigint; i: bigint } | null>(null);
  const [reviewing, setReviewing] = useState<UserAction | null>(null);

  // Live Chainlink feed → display (a stand-in until Config.last_obs is readable).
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


  const value: AppContextValue = useMemo(
    () => ({
      client,
      data,
      feed,
      account,
      openWalletDialog: () => setWalletOpen(true),
      disconnect: () => disconnectWallet(),
      openSlot: (p, i) => setSlot({ p, i }),
      review: (action) => {
        if (!account.address) setWalletOpen(true);
        else setReviewing(action);
      },
    }),
    [client, data, feed, account, disconnectWallet],
  );

  return (
    <AppContext.Provider value={value}>
      {children}
      <WalletDialog open={walletOpen} onOpenChange={setWalletOpen} />
      <SlotDrawer slot={slot} onClose={() => setSlot(null)} />
      <TxReviewDialog action={reviewing} onClose={() => setReviewing(null)} />
    </AppContext.Provider>
  );
}
