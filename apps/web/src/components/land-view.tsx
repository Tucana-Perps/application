"use client";

import { useState } from "react";
import { band as bandOf } from "@/lib/bands";
import { formatHour, formatUsdc } from "@/lib/format";
import { useConfig, useNowSec, usePeriods, usePrice } from "@/lib/hooks";
import { DEVNET_PARAMS } from "@/lib/params";
import { periodOf, periodStart, poolOf } from "@/lib/rules";
import { LandGrid } from "./land-grid";
import { PriceChart } from "./price-chart";

const P = DEVNET_PARAMS;

export function LandView() {
  const price = usePrice();
  const { data: config } = useConfig();
  const [selected, setSelected] = useState<bigint | null>(null);
  const liveBand = price.round ? bandOf(price.round.answer, P.bands) : (config?.lastObs?.band ?? null);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <div data-tour="chart" className="h-[260px] overflow-hidden rounded-lg border border-border bg-panel/70">
          <PriceChart centerBand={liveBand} athBand={config?.athBand ?? null} selectedBand={selected} />
        </div>
        <HowItWorks />
      </div>
      <LandGrid onSelectBand={setSelected} />
    </div>
  );
}

function HowItWorks() {
  const now = useNowSec();
  const pNow = now ? periodOf(P, now) : null;
  const { data: periods } = usePeriods(pNow !== null ? { from: pNow, to: pNow } : null);
  const pool = poolOf(P, periods?.[0]?.sumTop ?? 0n).pool;
  return (
    <aside className="hidden flex-col justify-between gap-3 rounded-lg border border-border bg-panel/70 p-4 text-sm lg:flex">
      <div>
        <div className="label mb-1.5">How the land works</div>
        <ol className="text-muted-foreground space-y-1.5 text-[13px] leading-snug">
          <li>
            <span className="text-foreground">Rows</span> are 0.1% price bands, <span className="text-foreground">columns</span> are hours.
          </li>
          <li>Each cell is auctioned until its hour starts. In the last 10 minutes anyone can lock it at 1.2× the top bid.</li>
          <li>
            Winning bids form the hour&apos;s <span className="text-live">rent pool</span>, paid to owners for the time BTC sits in their band.
          </li>
        </ol>
      </div>
      <div data-tour="rent-pool" className="rounded-md border border-live/30 bg-live-dim/50 px-3 py-2">
        <div className="label">Pool now{pNow !== null ? ` · ${formatHour(periodStart(P, pNow))}` : ""}</div>
        <div className="text-live font-mono text-xl tabular">{formatUsdc(pool)} USDC</div>
      </div>
    </aside>
  );
}
