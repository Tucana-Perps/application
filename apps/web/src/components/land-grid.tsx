"use client";

import type { Period, Slot } from "@priceland/engine";
import { ChevronLeft, ChevronRight, Crosshair, Lock, Mountain } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { band as bandOf, lower } from "@/lib/bands";
import { formatClock, formatCountdown, formatHour, formatPrice, formatUsdcCompact, who } from "@/lib/format";
import { useApp, useChainStatus, useConfig, useNowSec, usePeriods, usePrice, useSlots } from "@/lib/hooks";
import { DEVNET_PARAMS } from "@/lib/params";
import { periodOf, periodStart, slotPhase, type SlotPhase } from "@/lib/rules";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";

const P = DEVNET_PARAMS;
const ROWS_ABOVE = 20;
const ROWS_BELOW = 19;
const COLS = 24;
const ROW_H = 46;

interface Column {
  p: bigint;
  phase: SlotPhase; // phase of an unlocked slot in this period
  label: string;
  date: string;
  status: string;
  current: boolean;
  sumTop: bigint | null;
}

function columnStatus(phase: SlotPhase, p: bigint, now: bigint): string {
  const T = periodStart(P, p);
  switch (phase) {
    case "live":
      return `live · ${formatCountdown(T + P.periodLen - now)} left`;
    case "ended":
      return "ended";
    case "lock-window":
      return `lock · ${formatClock(T - now)}`;
    case "not-open":
      return "not open";
    default:
      return `ends ${formatCountdown(T - now)}`;
  }
}

export function LandGrid({ onSelectBand }: { onSelectBand?: (i: bigint) => void }) {
  const { account, openSlot } = useApp();
  const now = useNowSec();
  const price = usePrice();
  const { data: config } = useConfig();
  const { data: status } = useChainStatus();
  const [offset, setOffset] = useState(0);
  const [pinnedCenter, setPinnedCenter] = useState<bigint | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const pNow = now ? periodOf(P, now) : null;
  const liveBand = price.round ? bandOf(price.round.answer, P.bands) : (config?.lastObs?.band ?? null);
  const center = pinnedCenter ?? liveBand;
  // The frontier comes from Config.ath_band only: nothing is shown until the program is initialized.
  const athBand = status?.initialized ? (config?.athBand ?? null) : null;
  const earningBand = config?.lastObs?.band ?? null;

  const range = pNow !== null ? { from: pNow + BigInt(offset), to: pNow + BigInt(offset + COLS - 1) } : null;
  const bands = center !== null ? { from: center - BigInt(ROWS_BELOW), to: center + BigInt(ROWS_ABOVE) } : undefined;
  const { data: slots } = useSlots(range && bands ? range : null, bands);
  const { data: periods } = usePeriods(range);

  const slotMap = useMemo(() => {
    const m = new Map<string, Slot>();
    for (const s of slots ?? []) m.set(`${s.p},${s.i}`, s);
    return m;
  }, [slots]);
  const periodMap = useMemo(() => {
    const m = new Map<string, Period>();
    for (const per of periods ?? []) m.set(`${per.p}`, per);
    return m;
  }, [periods]);

  const columns: Column[] = useMemo(() => {
    if (!range || !now) return [];
    const out: Column[] = [];
    for (let p = range.from; p <= range.to; p++) {
      const phase = slotPhase(P, p, null, now);
      const T = periodStart(P, p);
      out.push({
        p,
        phase,
        label: formatHour(T),
        date: new Date(Number(T) * 1000).toLocaleDateString("en-GB", { day: "2-digit", month: "short" }),
        status: columnStatus(phase, p, now),
        current: p === pNow,
        sumTop: periodMap.get(`${p}`)?.sumTop ?? null,
      });
    }
    return out;
  }, [range?.from, range?.to, now, pNow, periodMap]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => {
    if (center === null) return [];
    const out: bigint[] = [];
    for (let k = ROWS_ABOVE; k >= -ROWS_BELOW; k--) {
      const i = center + BigInt(k);
      if (i >= 0n && i < P.bands.bandCount) out.push(i);
    }
    return out;
  }, [center]);

  // Keep the live row in view when following the price.
  const centered = useRef(false);
  const gridShown = range !== null && config !== undefined && rows.length > 0;
  useEffect(() => {
    if (!scroller.current || !gridShown || centered.current) return;
    centered.current = true;
    const el = scroller.current;
    el.scrollTop = ROWS_ABOVE * ROW_H - el.clientHeight / 2 + ROW_H;
  }, [gridShown]);

  const select = useCallback(
    (p: bigint, i: bigint) => {
      onSelectBand?.(i);
      openSlot(p, i);
    },
    [onSelectBand, openSlot],
  );

  if (!range || center === null || !config) {
    return (
      <div className="flex h-[60vh] items-center justify-center rounded-lg border border-border bg-panel/60">
        <span className="text-muted-foreground animate-pulse font-mono text-sm">Surveying the land around the live price…</span>
      </div>
    );
  }

  return (
    <div data-tour="grid" className="flex min-h-0 flex-col rounded-lg border border-border bg-panel/70">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div className="flex items-center gap-1">
          <Button size="icon-sm" variant="ghost" aria-label="Earlier periods" disabled={offset <= -6} onClick={() => setOffset((o) => o - 3)}>
            <ChevronLeft />
          </Button>
          <Button size="sm" variant={offset === 0 ? "secondary" : "ghost"} onClick={() => setOffset(0)}>
            Now
          </Button>
          <Button size="icon-sm" variant="ghost" aria-label="Later periods" disabled={offset >= 1} onClick={() => setOffset((o) => o + 1)}>
            <ChevronRight />
          </Button>
        </div>
        <div className="flex items-center gap-1">
          <Button size="sm" variant={pinnedCenter === null ? "secondary" : "ghost"} onClick={() => setPinnedCenter(null)}>
            <Crosshair /> Follow price
          </Button>
          {athBand !== null && (
            <Button size="sm" variant="ghost" onClick={() => setPinnedCenter(athBand + 12n)}>
              <Mountain /> Frontier
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setPinnedCenter((c) => (c ?? center) + 10n)} aria-label="Scroll bands up">
            +10
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setPinnedCenter((c) => (c ?? center) - 10n)} aria-label="Scroll bands down">
            −10
          </Button>
        </div>
        <Legend />
      </div>

      <div ref={scroller} className="relative max-h-[min(72dvh,960px)] min-h-[320px] overflow-auto overscroll-contain">
        <div className="grid w-max" style={{ gridTemplateColumns: `112px repeat(${columns.length}, 92px)` }}>
          {/* header row */}
          <div className="sticky top-0 left-0 z-30 flex flex-col justify-end border-r border-b border-border bg-panel px-2 py-1.5">
            <span className="label">Band / hour</span>
          </div>
          {columns.map((c) => (
            <div
              key={`h${c.p}`}
              data-tour={c.phase === "open" || c.phase === "lock-window" ? "hour" : undefined}
              className={cn(
                "sticky top-0 z-20 border-b border-l border-border bg-panel px-2 py-1.5",
                c.current && "bg-[oklch(0.22_0.03_75)]",
                c.phase === "ended" && "opacity-70",
              )}
            >
              <div className="flex items-baseline justify-between">
                <span className={cn("font-mono text-[13px] font-semibold tabular", c.current && "text-live")}>{c.label}</span>
                <span className="text-faint text-[9.5px]">{c.date}</span>
              </div>
              <div
                className={cn(
                  "truncate font-mono text-[9.5px] tracking-wide uppercase tabular",
                  c.phase === "lock-window" ? "text-live" : c.current ? "text-live/80" : "text-muted-foreground",
                )}
              >
                {c.status}
              </div>
              <div className="text-faint truncate font-mono text-[9.5px] tabular">pool {c.sumTop !== null ? formatUsdcCompact(c.sumTop) : "–"}</div>
            </div>
          ))}

          {rows.map((i) => {
            const isLive = i === liveBand;
            const frontier = athBand !== null && i > athBand;
            return (
              <Row
                key={`r${i}`}
                i={i}
                isLive={isLive}
                frontier={frontier}
                livePrice={isLive ? (price.round?.answer ?? null) : null}
                columns={columns}
                slotMap={slotMap}
                me={account.address}
                earningBand={earningBand}
                now={now}
                onSelect={select}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Legend() {
  const item = (cls: string, label: string) => (
    <span className="flex items-center gap-1.5">
      <span className={cn("inline-block size-2.5 rounded-[2px]", cls)} />
      {label}
    </span>
  );
  return (
    <div className="text-muted-foreground ml-auto hidden flex-wrap items-center gap-3 text-[11px] lg:flex">
      {item("bg-live", "live price")}
      {item("bg-mine", "yours")}
      {item("bg-locked", "locked")}
      {item("frontier-hatch border border-live/40", "frontier")}
    </div>
  );
}

interface RowProps {
  i: bigint;
  isLive: boolean;
  frontier: boolean;
  livePrice: bigint | null;
  columns: Column[];
  slotMap: Map<string, Slot>;
  me: string | null;
  earningBand: bigint | null;
  now: bigint;
  onSelect: (p: bigint, i: bigint) => void;
}

function Row({ i, isLive, frontier, livePrice, columns, slotMap, me, earningBand, now, onSelect }: RowProps) {
  const lo = lower(i, P.bands);
  const hi = lower(i + 1n, P.bands);
  const pos = livePrice !== null ? Number(((livePrice - lo) * 1000n) / (hi - lo)) / 10 : null;
  return (
    <>
      <div
        data-tour={isLive ? "live-row" : undefined}
        className={cn(
          "sticky left-0 z-10 flex flex-col justify-center border-r border-b border-border bg-panel px-2",
          frontier && "frontier-hatch bg-panel",
          isLive && "bg-[oklch(0.24_0.04_75)]",
        )}
        style={{ height: ROW_H }}
      >
        <div className="flex items-center justify-between gap-1">
          <span className={cn("font-mono text-[12.5px] tabular", isLive ? "text-live font-semibold" : "text-foreground")}>
            {formatPrice(livePrice ?? lo, 0)}
          </span>
          {frontier && <Mountain className="text-live size-3" aria-label="frontier" />}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-faint font-mono text-[9.5px] tabular">#{i.toString()}</span>
          {pos !== null && (
            <span className="relative h-1 flex-1 rounded-full bg-live/20" title="position inside the band">
              <span className="absolute top-1/2 size-1.5 -translate-y-1/2 rounded-full bg-live" style={{ left: `calc(${pos}% - 3px)` }} />
            </span>
          )}
        </div>
      </div>
      {columns.map((c) => {
        const slot = slotMap.get(`${c.p},${i}`) ?? null;
        return (
          <Cell
            key={`${c.p},${i}`}
            p={c.p}
            i={i}
            slot={slot}
            phase={slot?.locked && (c.phase === "open" || c.phase === "lock-window") ? "locked" : c.phase}
            current={c.current}
            isLive={isLive}
            frontier={frontier}
            mine={slot?.topBidder != null && slot.topBidder === me}
            earning={c.current && earningBand === i}
            countdown={c.phase === "open" || c.phase === "lock-window" ? countdownShort(periodStart(P, c.p) - now, c.phase) : ""}
            onSelect={onSelect}
          />
        );
      })}
    </>
  );
}

/** Cells tick per minute (the column header carries the per-second countdown). */
function countdownShort(secs: bigint, phase: SlotPhase): string {
  if (phase === "lock-window") return formatClock(secs);
  if (secs < 60n) return `${secs}s`;
  const h = secs / 3600n;
  const m = (secs % 3600n) / 60n;
  return h > 0n ? `${h}h${m.toString().padStart(2, "0")}m` : `${m}m`;
}

interface CellProps {
  p: bigint;
  i: bigint;
  slot: Slot | null;
  phase: SlotPhase;
  current: boolean;
  isLive: boolean;
  frontier: boolean;
  mine: boolean;
  earning: boolean;
  countdown: string;
  onSelect: (p: bigint, i: bigint) => void;
}

const Cell = memo(function Cell({ p, i, slot, phase, current, isLive, frontier, mine, earning, countdown, onSelect }: CellProps) {
  const top = slot?.topBidder ? slot.topBid : null;
  // Flash when the top bid changes after the first render.
  const [seen, setSeen] = useState(top);
  const [flash, setFlash] = useState(0);
  if (top !== seen) {
    setSeen(top);
    setFlash((f) => f + 1);
  }

  let status: React.ReactNode;
  if (phase === "locked") status = <span className="text-locked flex items-center gap-0.5"><Lock className="size-2.5" />locked</span>;
  else if (phase === "live") status = earning ? <span className="text-live">● earning</span> : top !== null ? <span>{slot!.secs.toString()}s</span> : <span>unowned</span>;
  else if (phase === "ended") status = top === null ? "–" : slot!.claimed ? "paid" : mine ? <span className="text-mine">claim</span> : `${slot!.secs.toString()}s`;
  else if (phase === "lock-window") status = <span className="text-live">lock {countdown}</span>;
  else if (phase === "not-open") status = "";
  else status = countdown;

  const owner = top === null ? "" : mine ? "you" : who(slot!.topBidder!);

  return (
    <button
      type="button"
      onClick={() => onSelect(p, i)}
      data-tour={isLive && (phase === "open" || phase === "lock-window") ? "cell" : undefined}
      aria-label={`Band ${i}, period ${p}${top !== null ? `, top bid ${formatUsdcCompact(top)} USDC` : ", no bids"}`}
      className={cn(
        "group relative flex flex-col items-stretch justify-center border-b border-l border-border px-1.5 text-left font-mono leading-[1.15] tabular transition-colors outline-none",
        "hover:bg-accent focus-visible:bg-accent focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
        frontier && "frontier-hatch",
        isLive && "bg-live-dim",
        current && "bg-[oklch(0.2_0.02_75/0.5)]",
        phase === "ended" && "opacity-60",
        phase === "locked" && "locked-hatch",
        mine && "bg-mine-dim shadow-[inset_2px_0_0_var(--mine)]",
        earning && "glow-live z-[1]",
      )}
      style={{ height: ROW_H }}
    >
      <span
        key={flash}
        className={cn(
          "-mx-1 rounded-sm px-1 text-[12px] font-semibold",
          flash > 0 && "animate-bid-flash",
          top === null ? "text-faint font-normal" : mine ? "text-mine" : "text-foreground",
        )}
      >
        {top === null ? (phase === "open" || phase === "lock-window" ? "+ bid" : "·") : formatUsdcCompact(top)}
      </span>
      <span className="text-muted-foreground truncate text-[9.5px]">{owner}</span>
      <span className="text-faint truncate text-[9.5px] tracking-wide uppercase">{status}</span>
    </button>
  );
}, cellEqual);

function cellEqual(a: CellProps, b: CellProps): boolean {
  return (
    a.p === b.p &&
    a.i === b.i &&
    a.phase === b.phase &&
    a.current === b.current &&
    a.isLive === b.isLive &&
    a.frontier === b.frontier &&
    a.mine === b.mine &&
    a.earning === b.earning &&
    a.countdown === b.countdown &&
    a.onSelect === b.onSelect &&
    a.slot?.topBid === b.slot?.topBid &&
    a.slot?.topBidder === b.slot?.topBidder &&
    a.slot?.locked === b.slot?.locked &&
    a.slot?.secs === b.slot?.secs &&
    a.slot?.claimed === b.slot?.claimed
  );
}
