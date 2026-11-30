"use client";

import { LogOut, Wallet } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { formatPrice, formatUsdc, shortAddress } from "@/lib/format";
import { useApp, useChainStatus, useNowSec, usePrice, useWalletBalance } from "@/lib/hooks";
import { DEVNET_PARAMS } from "@/lib/params";
import { explorerAddressUrl } from "@/lib/solana-client";
import { cn } from "@/lib/utils";
import { FaucetLinks } from "./faucet-links";
import { TourButton } from "./onboarding-tour";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

const NAV = [
  { href: "/", label: "Land", tour: "nav-land" },
  { href: "/my-land", label: "My land", tour: "nav-my-land" },
  { href: "/pools", label: "Pools", tour: "nav-pools" },
];

export function DevnetBanner() {
  const { data: status } = useChainStatus();
  const dataText = !status
    ? "on-chain program"
    : status.rpc === "unreachable"
      ? "RPC unreachable"
      : status.initialized
        ? "on-chain program"
        : "program not initialized";
  return (
    <div data-tour="devnet-banner" className="sticky top-0 z-40 flex h-7 items-center overflow-hidden border-b border-live/40 bg-[oklch(0.2_0.03_70)] text-[11px] font-semibold tracking-[0.16em] text-live uppercase">
      <div className="devnet-stripes h-full w-10 shrink-0" aria-hidden />
      <div className="flex min-w-0 flex-1 items-center justify-center gap-3 px-3">
        <span>Devnet</span>
        <span className="text-live/60 hidden sm:inline">Devnet USDC has no value</span>
        <span className="text-live/60 hidden md:inline">·</span>
        <span className="text-live/60 hidden md:inline">Data: {dataText}</span>
      </div>
      <div className="devnet-stripes h-full w-10 shrink-0" aria-hidden />
    </div>
  );
}

export function PriceTicker() {
  const price = usePrice();
  const now = useNowSec();
  const [last, setLast] = useState<{ answer: bigint; dir: "up" | "down" | null }>({ answer: 0n, dir: null });
  const round = price.round;
  if (round && round.answer !== last.answer) {
    // Adjusting state while rendering (React's documented pattern for "previous value").
    setLast({ answer: round.answer, dir: last.answer === 0n ? null : round.answer > last.answer ? "up" : "down" });
  }
  const age = round && now ? now - round.timestamp : null;
  const stale = age !== null && age > DEVNET_PARAMS.maxStalenessSecs;
  const status = price.status === "error" ? "error" : !round ? "connecting" : stale ? "stale" : "live";

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div data-tour="price" className="flex items-center gap-2.5" aria-live="polite">
          <span className={cn("relative flex size-2", status === "live" ? "text-live" : status === "stale" ? "text-down" : "text-faint")}>
            {status === "live" && <span className="absolute inline-flex size-full animate-ping rounded-full bg-current opacity-50" />}
            <span className="relative inline-flex size-2 rounded-full bg-current" />
          </span>
          <div className="leading-tight">
            <div
              className={cn(
                "font-mono text-[15px] font-semibold tabular",
                last.dir === "up" && "text-up",
                last.dir === "down" && "text-down",
                !round && "text-faint",
              )}
            >
              {round ? formatPrice(round.answer) : "$––,–––.––"}
            </div>
            <div className="text-faint text-[10px] tracking-wider uppercase">
              BTC/USD · Chainlink{age !== null ? ` · ${age}s ago` : ""}
              {status === "stale" && " · stale"}
              {status === "error" && " · feed error"}
            </div>
          </div>
        </div>
      </TooltipTrigger>
      <TooltipContent>
        {price.error ? (
          <span className="text-danger">{price.error}</span>
        ) : round ? (
          <span>
            Chainlink devnet feed 6PxB…kFJe, round {round.roundId} via {price.via}. The program settles rent on this same feed.
          </span>
        ) : (
          "Connecting to the Chainlink devnet feed…"
        )}
      </TooltipContent>
    </Tooltip>
  );
}

function AccountButton() {
  const { account, openWalletDialog, disconnect } = useApp();
  const { data: balance } = useWalletBalance(account.address);
  if (!account.address) {
    return (
      <Button size="sm" onClick={openWalletDialog} data-tour="wallet">
        <Wallet /> Connect
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-1.5">
      <FaucetLinks compact />
      <a
        data-tour="wallet"
        href={explorerAddressUrl(account.address)}
        target="_blank"
        rel="noopener noreferrer"
        className="flex h-8 items-center gap-2 rounded-md border border-border-strong bg-panel px-2.5 font-mono text-xs tabular"
      >
        <span className="text-mine">{shortAddress(account.address)}</span>
        <span className="text-muted-foreground hidden sm:inline">{balance !== undefined ? `${formatUsdc(balance)} USDC` : "…"}</span>
      </a>
      <Button size="icon-sm" variant="ghost" onClick={disconnect} aria-label="Disconnect">
        <LogOut />
      </Button>
    </div>
  );
}

export function AppHeader() {
  const pathname = usePathname();
  return (
    <header className="border-b border-border bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="mx-auto flex h-14 max-w-[1680px] items-center gap-3 px-4 sm:gap-6">
        <Link href="/" className="flex shrink-0 items-center gap-2">
          <span className="grid size-6 grid-cols-2 gap-px rounded-[3px] bg-border p-px" aria-hidden>
            <span className="rounded-[1px] bg-live" />
            <span className="rounded-[1px] bg-panel-2" />
            <span className="rounded-[1px] bg-panel-2" />
            <span className="rounded-[1px] bg-mine" />
          </span>
          <span className="hidden font-mono text-sm font-semibold tracking-[0.22em] sm:inline">PRICELAND</span>
        </Link>
        <nav className="flex items-center gap-0.5">
          {NAV.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              data-tour={n.tour}
              className={cn(
                "rounded-md px-2.5 py-1.5 text-sm tracking-wide transition-colors",
                pathname === n.href ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-4">
          <div className="hidden md:block">
            <PriceTicker />
          </div>
          <TourButton />
          <AccountButton />
        </div>
      </div>
      <div className="border-t border-border px-4 py-1.5 md:hidden">
        <PriceTicker />
      </div>
    </header>
  );
}
