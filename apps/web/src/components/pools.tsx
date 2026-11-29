"use client";

import { Mountain } from "lucide-react";
import { lower } from "@/lib/bands";
import { formatBps, formatDateTime, formatHour, formatPrice, formatShare, formatUsdc, who } from "@/lib/format";
import { useApp, useChainStatus, useConfig, useNowSec, usePeriods, useSlot, useUnlocks } from "@/lib/hooks";
import { DEVNET_PARAMS } from "@/lib/params";
import { periodOf, periodStart, poolOf } from "@/lib/rules";
import { cn } from "@/lib/utils";

const P = DEVNET_PARAMS;

function Card({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-lg border border-border bg-panel p-4", className)}>
      <h2 className="label mb-3">{title}</h2>
      {children}
    </section>
  );
}

function Big({ value, unit, tone }: { value: string; unit?: string; tone?: "live" | "mine" | "locked" }) {
  return (
    <div className={cn("font-mono text-3xl tabular", tone === "live" && "text-live", tone === "mine" && "text-mine", tone === "locked" && "text-locked")}>
      {value} {unit && <span className="text-muted-foreground text-sm">{unit}</span>}
    </div>
  );
}

export function Pools() {
  const { data: status } = useChainStatus();
  const now = useNowSec();
  const { account } = useApp();
  const { data: config } = useConfig();
  const pNow = now ? periodOf(P, now) : null;
  const { data: periods } = usePeriods(pNow !== null ? { from: pNow, to: pNow + P.openAheadPeriods } : null);
  const { data: unlocks } = useUnlocks();
  const earningBand = config?.lastObs?.band ?? null;
  const { data: earningSlot } = useSlot(pNow, earningBand);

  if (!config || pNow === null) {
    return <div className="text-muted-foreground animate-pulse font-mono text-sm">Loading pools…</div>;
  }

  const current = periods?.find((x) => x.p === pNow) ?? null;
  const split = poolOf(P, current?.sumTop ?? 0n);
  const elapsed = now - periodStart(P, pNow);
  const owned = current?.ownedSecs ?? 0n;
  const unowned = current?.unownedSecs ?? 0n;
  const uncredited = elapsed > owned + unowned ? elapsed - owned - unowned : 0n;
  const eventAccruing = (split.pool * unowned) / P.periodLen;
  const upcoming = (periods ?? []).filter((x) => x.p > pNow);
  const maxSum = upcoming.reduce((m, x) => (x.sumTop > m ? x.sumTop : m), 1n);
  const pct = (n: bigint) => `${Number((n * 10000n) / P.periodLen) / 100}%`;

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card title={`Rent pool · this hour (${formatHour(periodStart(P, pNow))})`} className="lg:col-span-2">
        <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
          <div>
            <Big value={formatUsdc(split.pool)} unit="USDC" tone="live" />
            <div className="text-muted-foreground mt-1 text-xs">
              {formatUsdc(current?.sumTop ?? 0n)} in winning bids − {formatBps(P.takeBps, 0)} take ({formatUsdc(split.take)})
            </div>
          </div>
          <div>
            <div className="font-mono text-lg tabular">{formatUsdc((split.pool * 60n) / P.periodLen, { decimals: 4 })}</div>
            <div className="text-muted-foreground text-xs">USDC per minute to whoever owns the price</div>
          </div>
          <div>
            <div className="font-mono text-lg tabular">{current ? current.bidSlotCount.toString() : "0"}</div>
            <div className="text-muted-foreground text-xs">owned slots this hour</div>
          </div>
        </div>
        <div className="mt-5">
          <div className="flex h-3 overflow-hidden rounded-sm bg-background">
            <div className="bg-live" style={{ width: pct(owned) }} title="credited to owners" />
            <div className="bg-locked/70" style={{ width: pct(unowned) }} title="unowned: to the event pool" />
            <div className="bg-border-strong" style={{ width: pct(uncredited) }} title="not yet credited" />
          </div>
          <div className="text-muted-foreground mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs">
            <span>
              <span className="text-live">■</span> owners {formatShare(owned, P.periodLen)}
            </span>
            <span>
              <span className="text-locked">■</span> unowned → event pool {formatShare(unowned, P.periodLen)}
            </span>
            <span>■ pending {formatShare(uncredited, P.periodLen)}</span>
            <span className="ml-auto">{formatShare(elapsed, P.periodLen)} of the hour elapsed</span>
          </div>
        </div>
        {earningBand !== null && (
          <p className="text-muted-foreground mt-4 text-sm">
            Price is in band <span className="text-foreground font-mono">#{earningBand.toString()}</span> (
            {formatPrice(lower(earningBand, P.bands), 0)}).{" "}
            {earningSlot?.topBidder ? (
              <>
                Rent is flowing to{" "}
                <span className={cn("font-mono", earningSlot.topBidder === account.address ? "text-mine" : "text-foreground")}>
                  {earningSlot.topBidder === account.address ? "you" : who(earningSlot.topBidder)}
                </span>
                .
              </>
            ) : (
              "Nobody owns it, so this time pays the event pool."
            )}
          </p>
        )}
      </Card>

      <div className="grid gap-4">
        <Card title="Event pool">
          <Big value={formatUsdc(config.ledger.eventPool)} unit="USDC" tone="locked" />
          <p className="text-muted-foreground mt-1 text-xs">
            Unowned time, gaps and rounding dust from settled periods. +{formatUsdc(eventAccruing)} accruing this hour. Payout rules come
            after the hackathon; for now it only accumulates.
          </p>
        </Card>
        <Card title="Treasury">
          <Big value={formatUsdc(config.ledger.treasury)} unit="USDC" />
          <p className="text-muted-foreground mt-1 text-xs">The 10% take from settled periods plus 5% lock fees. The admin can withdraw only this figure.</p>
        </Card>
      </div>

      <Card title="Pools forming · next 24 hours" className="lg:col-span-2">
        <div className="flex h-36 items-end gap-1">
          {upcoming.map((x) => (
            <div key={`${x.p}`} className="group flex h-full flex-1 flex-col items-center justify-end gap-1" title={`${formatHour(periodStart(P, x.p))}: ${formatUsdc(x.sumTop)} USDC`}>
              <div className="w-full rounded-t-[2px] bg-live/70 transition-colors group-hover:bg-live" style={{ height: `${Math.max(2, Number((x.sumTop * 100n) / maxSum))}%` }} />
            </div>
          ))}
        </div>
        <div className="text-faint mt-1 flex justify-between font-mono text-[10px]">
          <span>{upcoming[0] ? formatHour(periodStart(P, upcoming[0].p)) : ""}</span>
          <span>{upcoming.at(-1) ? formatHour(periodStart(P, upcoming.at(-1)!.p)) : ""}</span>
        </div>
        <p className="text-muted-foreground mt-2 text-xs">Sum of current top bids per hour. Each becomes that hour&apos;s rent pool when its auctions close.</p>
      </Card>

      <Card title="Frontier land">
        {!status?.initialized ? (
          <p className="text-faint text-sm">
            {status?.rpc === "unreachable" ? "Cannot reach the devnet RPC." : "Program not initialized on this cluster: no all-time-high band yet."}
          </p>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <Mountain className="text-live size-5" />
              <span className="font-mono text-lg tabular">{formatPrice(lower(config.athBand + 1n, P.bands), 0)}</span>
            </div>
            <p className="text-muted-foreground mt-1 text-xs">
              Bands above #{config.athBand.toString()} (the all-time-high band) are frontier. They unlock for good when BTC first reaches them.
            </p>
            <div className="label mt-4 mb-2">Unlocks</div>
            {!unlocks || unlocks.length === 0 ? (
              <p className="text-faint text-sm">No new bands unlocked yet.</p>
            ) : (
              <ol className="max-h-48 space-y-1 overflow-y-auto">
                {unlocks.map((u, k) => (
                  <li key={k} className="flex justify-between font-mono text-xs tabular">
                    <span>
                      #{u.fromBand.toString()}
                      {u.toBand !== u.fromBand && `–#${u.toBand}`} · {formatPrice(lower(u.toBand, P.bands), 0)}
                    </span>
                    <span className="text-muted-foreground">{formatDateTime(u.time)}</span>
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
