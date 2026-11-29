"use client";

import type { Period, Slot } from "@priceland/engine";
import { ArrowDownToLine, Droplets, Lock, Wallet } from "lucide-react";
import { useMemo } from "react";
import { lower } from "@/lib/bands";
import { formatCountdown, formatDateTime, formatPrice, formatUsdc } from "@/lib/format";
import { useApp, useConfig, useNowMs, useNowSec, useOwnedSlots, usePeriods, usePlayer, useWalletBalance } from "@/lib/hooks";
import { DEVNET_PARAMS } from "@/lib/params";
import { isCovered, periodOf, periodStart, rentView } from "@/lib/rules";
import { cn } from "@/lib/utils";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

const P = DEVNET_PARAMS;

export function MyLand() {
  const { account, openWalletDialog, requestFaucet, review } = useApp();
  const now = useNowSec();
  const { data: balance } = useWalletBalance(account.address);
  const { data: player } = usePlayer(account.address);
  const { data: owned } = useOwnedSlots(account.address);
  const pNow = now ? periodOf(P, now) : null;
  const minP = owned?.reduce((m, s) => (s.p < m ? s.p : m), pNow ?? 0n) ?? 0n;
  const maxP = owned?.reduce((m, s) => (s.p > m ? s.p : m), pNow ?? 0n) ?? 0n;
  const { data: periods } = usePeriods(owned && pNow !== null ? { from: minP, to: maxP } : null);
  const periodMap = useMemo(() => new Map((periods ?? []).map((x) => [`${x.p}`, x])), [periods]);

  if (!account.address) {
    return (
      <div className="mx-auto mt-16 max-w-md rounded-lg border border-border bg-panel p-6 text-center">
        <Wallet className="text-mine mx-auto mb-3 size-8" />
        <h2 className="text-lg font-semibold">Connect to see your land</h2>
        <p className="text-muted-foreground mt-1 text-sm">Your slots, the rent they earn while BTC sits in them, and your refunds.</p>
        <Button className="mt-4" onClick={openWalletDialog}>
          Connect wallet
        </Button>
      </div>
    );
  }

  const groups = { live: [] as Slot[], upcoming: [] as Slot[], past: [] as Slot[] };
  for (const s of owned ?? []) {
    if (pNow === null) break;
    if (s.p === pNow) groups.live.push(s);
    else if (s.p > pNow) groups.upcoming.push(s);
    else groups.past.push(s);
  }
  const refund = player?.refundAmount ?? 0n;

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Wallet" value={balance !== undefined ? formatUsdc(balance) : "…"} unit="demo USDC">
          <Button size="sm" variant="secondary" onClick={requestFaucet}>
            <Droplets className="text-mine" /> Faucet
          </Button>
        </StatCard>
        <StatCard label="Refund balance" value={formatUsdc(refund)} unit="USDC" hint="Outbid bids land here. Withdraw any time, even while paused.">
          <Button size="sm" variant="mine" disabled={refund === 0n} onClick={() => review({ type: "WithdrawRefund" })}>
            <ArrowDownToLine /> Withdraw
          </Button>
        </StatCard>
        <StatCard label="Slots held" value={String(owned?.length ?? 0)} unit="top bids" hint="Upcoming slots can still be outbid until their auction ends." />
      </div>

      <Section title="Earning now" empty="No land in the current period. Win a slot in an upcoming hour to start earning.">
        {groups.live.map((s) => (
          <SlotRow key={`${s.p},${s.i}`} slot={s} period={periodMap.get(`${s.p}`) ?? null} />
        ))}
      </Section>
      <Section title="Upcoming (winning)" empty="No upcoming slots. Pick a cell on the land grid and bid.">
        {groups.upcoming.map((s) => (
          <SlotRow key={`${s.p},${s.i}`} slot={s} period={periodMap.get(`${s.p}`) ?? null} />
        ))}
      </Section>
      <Section title="Past periods" empty="Nothing to claim yet.">
        {groups.past.map((s) => (
          <SlotRow key={`${s.p},${s.i}`} slot={s} period={periodMap.get(`${s.p}`) ?? null} />
        ))}
      </Section>
    </div>
  );
}

function StatCard({ label, value, unit, hint, children }: { label: string; value: string; unit: string; hint?: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-panel p-4">
      <div className="label">{label}</div>
      <div className="flex items-end justify-between gap-2">
        <div className="font-mono text-2xl tabular">
          {value} <span className="text-muted-foreground text-xs">{unit}</span>
        </div>
        {children}
      </div>
      {hint && <p className="text-faint text-xs">{hint}</p>}
    </div>
  );
}

function Section({ title, empty, children }: { title: string; empty: string; children: React.ReactNode[] }) {
  return (
    <section>
      <h2 className="label mb-2">
        {title} <span className="text-faint">({children.length})</span>
      </h2>
      {children.length === 0 ? (
        <p className="text-faint rounded-lg border border-dashed border-border p-4 text-sm">{empty}</p>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-panel">{children}</div>
      )}
    </section>
  );
}

function SlotRow({ slot, period }: { slot: Slot; period: Period | null }) {
  const { openSlot, review } = useApp();
  const { data: config } = useConfig();
  const now = useNowSec();
  const nowMs = useNowMs();
  const lastObs = config?.lastObs ?? null;
  const T = periodStart(P, slot.p);
  const started = now >= T;
  const rent = period && started ? rentView(P, period, slot, lastObs, nowMs) : null;
  const covered = isCovered(P, slot.p, lastObs);
  const ended = now >= T + P.periodLen;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <button type="button" onClick={() => openSlot(slot.p, slot.i)} className="min-w-0 flex-1 text-left">
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm tabular">
            {formatPrice(lower(slot.i, P.bands), 0)}–{formatPrice(lower(slot.i + 1n, P.bands), 0)}
          </span>
          <span className="text-faint font-mono text-xs">#{slot.i.toString()}</span>
          {slot.locked && (
            <Badge variant="locked">
              <Lock /> locked
            </Badge>
          )}
          {rent?.earningNow && <Badge variant="live">price here</Badge>}
        </div>
        <div className="text-muted-foreground text-xs">
          {formatDateTime(T)} · bid {formatUsdc(slot.topBid)} USDC
          {!started && ` · auction ends in ${formatCountdown(T - now)}`}
        </div>
      </button>
      {rent && (
        <div className="text-right">
          <div className={cn("font-mono text-lg tabular", rent.earningNow ? "text-live" : "text-foreground")}>{formatUsdc(rent.projected, { decimals: 4 })}</div>
          <div className="text-faint text-[10px] tracking-wider uppercase">
            rent · {slot.secs.toString()}s of {P.periodLen.toString()}s
          </div>
        </div>
      )}
      {ended && (
        <Button
          size="sm"
          variant="mine"
          disabled={slot.claimed || !covered}
          onClick={() => review({ type: "ClaimRent", p: slot.p, i: slot.i })}
        >
          {slot.claimed ? "Claimed" : covered ? "Claim" : "Awaiting checkpoint"}
        </Button>
      )}
    </div>
  );
}
