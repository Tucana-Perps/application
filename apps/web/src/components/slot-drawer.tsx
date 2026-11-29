"use client";

import { Gavel, Lock, Mountain, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { lower } from "@/lib/bands";
import { formatBps, formatClock, formatCountdown, formatDateTime, formatHour, formatPrice, formatUsdc, parseUsdc } from "@/lib/format";
import { who } from "@/lib/data/mock-data";
import { useApp, useBidHistory, useConfig, useNowMs, useNowSec, usePeriods, useSlot } from "@/lib/hooks";
import { DEVNET_PARAMS } from "@/lib/params";
import {
  auctionOpensAt,
  isBiddable,
  isCovered,
  lockCost,
  lockWindowStart,
  minNextBid,
  periodEnd,
  periodStart,
  rentView,
  slotPhase,
  type SlotPhase,
} from "@/lib/rules";
import { cn } from "@/lib/utils";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "./ui/sheet";

const P = DEVNET_PARAMS;

export const PHASE_LABEL: Record<SlotPhase, string> = {
  "not-open": "Not open",
  open: "Auction open",
  "lock-window": "Lock window",
  locked: "Locked",
  live: "Earning now",
  ended: "Period ended",
};

function Stat({ k, v, className }: { k: string; v: React.ReactNode; className?: string }) {
  return (
    <div className="min-w-0">
      <div className="label">{k}</div>
      <div className={cn("truncate font-mono text-sm tabular", className)}>{v}</div>
    </div>
  );
}

export function SlotDrawer({ slot, onClose }: { slot: { p: bigint; i: bigint } | null; onClose: () => void }) {
  return (
    <Sheet open={slot !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent aria-describedby={undefined}>{slot && <SlotPanel key={`${slot.p},${slot.i}`} p={slot.p} i={slot.i} />}</SheetContent>
    </Sheet>
  );
}

function SlotPanel({ p, i }: { p: bigint; i: bigint }) {
  const { account, review } = useApp();
  const now = useNowSec();
  const nowMs = useNowMs();
  const { data: config } = useConfig();
  const { data: slot } = useSlot(p, i);
  const { data: periods } = usePeriods({ from: p, to: p });
  const { data: history } = useBidHistory(p, i);
  const period = periods?.[0] ?? null;
  const lastObs = config?.lastObs ?? null;
  const phase = slotPhase(P, p, slot ?? null, now);
  const T = periodStart(P, p);
  const frontier = config ? i > config.athBand : false;
  const mine = slot?.topBidder != null && slot.topBidder === account.address;
  const hasTop = slot?.topBidder != null;

  const min = useMemo(() => minNextBid(P, slot ?? null, i, lastObs?.band ?? null), [slot, i, lastObs?.band]);
  const minText = formatUsdc(min.min, { decimals: 2, rounding: "ceil" });
  // Until the player types, the field follows the live minimum.
  const [typed, setTyped] = useState<string | null>(null);
  const touched = typed !== null;
  const amountText = typed ?? minText;
  const amount = parseUsdc(amountText);
  const amountError = amount === null ? "Enter an amount in USDC" : amount < min.min ? `At least ${minText} USDC` : null;

  const lock = hasTop ? lockCost(P, slot!.topBid) : null;
  const inLockWindow = phase === "lock-window";
  const rent = slot && period && (phase === "live" || phase === "ended") ? rentView(P, period, slot, lastObs, nowMs) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-border px-5 pt-5 pb-4">
        <div className="flex flex-wrap items-center gap-1.5 pr-8">
          <Badge variant={phase === "live" ? "live" : phase === "locked" ? "locked" : "default"}>{PHASE_LABEL[phase]}</Badge>
          {frontier && (
            <Badge variant="live">
              <Mountain /> Frontier
            </Badge>
          )}
          {mine && <Badge variant="mine">Yours</Badge>}
        </div>
        <SheetTitle className="mt-2 font-mono text-xl font-semibold tabular">
          {formatPrice(lower(i, P.bands))} <span className="text-faint">→</span> {formatPrice(lower(i + 1n, P.bands))}
        </SheetTitle>
        <SheetDescription className="text-muted-foreground mt-0.5 text-sm">
          Band #{i.toString()} · {formatDateTime(T)}–{formatHour(periodEnd(P, p))} (local) · period {p.toString()}
        </SheetDescription>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
          <Stat k="Top bid" v={hasTop ? `${formatUsdc(slot!.topBid)} USDC` : "none"} className={hasTop ? "text-foreground" : "text-faint"} />
          <Stat k="Owner" v={hasTop ? (mine ? "You" : who(slot!.topBidder!)) : "unowned"} className={mine ? "text-mine" : undefined} />
          <Stat k="Bidders" v={hasTop ? (slot!.bidderCount >= 3n ? "3+" : slot!.bidderCount.toString()) : "0"} />
          <Stat
            k="From price"
            v={lastObs ? `${(i > lastObs.band ? i - lastObs.band : lastObs.band - i).toString()} bands ${i > lastObs.band ? "above" : i < lastObs.band ? "below" : "(here)"}` : "–"}
          />
          {phase !== "live" && phase !== "ended" && (
            <>
              <Stat k="Auction ends" v={now ? formatCountdown(T - now) : "–"} className="text-live" />
              <Stat
                k={inLockWindow ? "Lock window" : "Lock window in"}
                v={now ? (inLockWindow ? `${formatClock(T - now)} left` : formatCountdown(lockWindowStart(P, p) - now)) : "–"}
              />
            </>
          )}
        </div>

        {phase === "not-open" && (
          <p className="text-muted-foreground text-sm">Bidding opens {formatCountdown(auctionOpensAt(P, p) - now)} from now (24 periods ahead).</p>
        )}

        {rent && (
          <section className="rounded-md border border-border bg-background/40 p-3">
            <div className="label mb-1">Rent {phase === "live" ? "so far" : "earned"}</div>
            <div className={cn("font-mono text-2xl tabular", rent.earningNow ? "text-live" : "text-foreground")}>
              {formatUsdc(rent.projected, { decimals: 4 })} <span className="text-muted-foreground text-sm">USDC</span>
            </div>
            <p className="text-muted-foreground mt-1 text-xs">
              Pool {formatUsdc(rent.pool)} USDC for the hour, paid by time BTC spends in each band. {slot!.secs.toString()} s credited.
              {rent.earningNow && " Price is in this band now."}
            </p>
            {phase === "ended" && mine && (
              <Button
                className="mt-3 w-full"
                variant="mine"
                disabled={slot!.claimed || !isCovered(P, p, lastObs)}
                onClick={() => review({ type: "ClaimRent", p, i })}
              >
                {slot!.claimed ? "Claimed" : isCovered(P, p, lastObs) ? "Claim rent" : "Waiting for the closing checkpoint"}
              </Button>
            )}
          </section>
        )}

        {isBiddable(phase) && (
          <section className="space-y-2">
            <div className="flex items-end justify-between">
              <label htmlFor="bid" className="label">
                Your bid (USDC)
              </label>
              <button type="button" className="text-live text-xs hover:underline" onClick={() => setTyped(null)}>
                min {minText}
              </button>
            </div>
            <div className="flex gap-2">
              <Input
                id="bid"
                inputMode="decimal"
                autoComplete="off"
                value={amountText}
                aria-invalid={amountError !== null}
                onChange={(e) => setTyped(e.target.value)}
              />
              <Button disabled={amountError !== null} onClick={() => amount !== null && review({ type: "Bid", p, i, amount })}>
                <Gavel /> {mine ? "Raise" : "Bid"}
              </Button>
            </div>
            {amountError && touched && <p className="text-danger text-xs">{amountError}</p>}
            <RaiseExplainer breakdown={min.breakdown} />
          </section>
        )}

        {(isBiddable(phase) || phase === "locked") && (
          <section className="space-y-2 rounded-md border border-locked/30 bg-locked-dim/40 p-3">
            <div className="flex items-center gap-2">
              <Lock className="text-locked size-4" />
              <span className="font-medium">Lock this auction</span>
            </div>
            {phase === "locked" ? (
              <p className="text-muted-foreground text-sm">Locked: the auction has ended and {mine ? "you own" : "the locker owns"} this slot.</p>
            ) : lock ? (
              <>
                <div className="grid grid-cols-3 gap-2 font-mono text-xs tabular">
                  <div>
                    <div className="label">Lock bid L</div>
                    {formatUsdc(lock.lockBid, { rounding: "ceil" })}
                  </div>
                  <div>
                    <div className="label">Fee F</div>
                    {formatUsdc(lock.fee, { rounding: "ceil" })}
                  </div>
                  <div>
                    <div className="label">Max cost</div>
                    <span className="text-locked">{formatUsdc(lock.total, { rounding: "ceil" })}</span>
                  </div>
                </div>
                <p className="text-muted-foreground text-xs">
                  L = 1.2 × top bid becomes the winning bid (it goes into the rent pool); F = 5% of L goes to the treasury.
                  The lock ends the auction at once. The program rejects it if L + F would exceed the max cost you approve.
                </p>
                <Button
                  variant="locked"
                  className="w-full"
                  disabled={!inLockWindow}
                  onClick={() => review({ type: "Lock", p, i, maxCost: lock.total })}
                >
                  {inLockWindow ? `Lock for ${formatUsdc(lock.total, { rounding: "ceil" })} USDC` : `Opens in ${formatCountdown(lockWindowStart(P, p) - now)}`}
                </Button>
              </>
            ) : (
              <p className="text-muted-foreground text-xs">A lock needs a top bid to beat. Place the first bid instead.</p>
            )}
          </section>
        )}

        <section>
          <div className="label mb-2">Bid history</div>
          {!history || history.length === 0 ? (
            <p className="text-faint text-sm">No bids yet.</p>
          ) : (
            <ol className="space-y-1">
              {history.map((h, k) => (
                <li key={`${h.time}-${k}`} className="flex items-center justify-between gap-2 font-mono text-xs tabular">
                  <span className="text-muted-foreground w-12">{formatHour(h.time)}</span>
                  <span className={cn("flex-1 truncate", h.user === account.address && "text-mine")}>
                    {h.user === account.address ? "You" : who(h.user)}
                  </span>
                  {h.kind === "lock" && (
                    <Badge variant="locked">
                      <Lock /> lock
                    </Badge>
                  )}
                  <span className={k === 0 ? "text-foreground" : "text-muted-foreground"}>{formatUsdc(h.amount)}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}

function RaiseExplainer({ breakdown }: { breakdown: ReturnType<typeof minNextBid>["breakdown"] }) {
  if (!breakdown) {
    return (
      <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
        <Sparkles className="mt-0.5 size-3 shrink-0" /> First bid: the minimum is {formatUsdc(P.minBid)} USDC.
      </p>
    );
  }
  const b = breakdown;
  return (
    <div className="text-muted-foreground rounded-md border border-border bg-background/40 p-2.5 text-xs">
      <div className="mb-1">
        Minimum raise <span className="text-foreground font-mono">{formatBps(b.raiseBps)}</span> over the top bid, rounded up:
      </div>
      <div className="grid grid-cols-[1fr_auto] gap-x-3 font-mono tabular">
        <span>quiet-slot raise</span>
        <span>{formatBps(b.maxRaiseBps)}</span>
        <span>{b.bidderCount >= 3n ? "3+" : b.bidderCount.toString()} bidder{b.bidderCount === 1n ? "" : "s"} so far</span>
        <span>−{formatBps(b.bidderDiscountBps)}</span>
        <span>{b.distance === null ? "no checkpoint yet" : `${b.distance} bands from price`}</span>
        <span>−{formatBps(b.distanceDiscountBps)}</span>
      </div>
      <div className="mt-1">Busier slots near the price need smaller raises (5% minimum, 10% maximum).</div>
    </div>
  );
}
