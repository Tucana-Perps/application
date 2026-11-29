"use client";

import {
  CandlestickSeries,
  ColorType,
  createChart,
  LineStyle,
  type CandlestickData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { lower } from "@/lib/bands";
import { formatDateTime, formatHour } from "@/lib/format";
import { fetchCandles, type Candle } from "@/lib/hyperliquid";
import { useApp } from "@/lib/hooks";
import { DEVNET_PARAMS } from "@/lib/params";

// TradingView lightweight-charts (Apache-2.0). The attribution logo stays on, as the licence asks.
// History: Hyperliquid 1m candles. Live: Chainlink devnet rounds folded into the current candle.
// Display only: settlement uses the Chainlink feed alone.

const COLORS = {
  text: "#8b95a3",
  grid: "rgba(255,255,255,0.04)",
  border: "#2a3038",
  up: "#3ccf8e",
  down: "#f0605a",
  band: "rgba(255,255,255,0.10)",
  live: "#f5b53d",
  mine: "#4fd6e3",
};

const HISTORY_SECS = 6 * 3600;
const toUsd = (price1e8: bigint) => Number(price1e8) / 1e8;

interface Props {
  /** Band the price is in (from the last checkpoint or live round). */
  centerBand: bigint | null;
  athBand: bigint | null;
  selectedBand: bigint | null;
}

export function PriceChart({ centerBand, athBand, selectedBand }: Props) {
  const { feed } = useApp();
  const el = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const barsRef = useRef<CandlestickData<UTCTimestamp>[]>([]);
  const [status, setStatus] = useState<"loading" | "ok" | "error">("loading");

  useEffect(() => {
    if (!el.current) return;
    const chart = createChart(el.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: COLORS.text,
        fontFamily: "var(--font-plex-mono), ui-monospace, monospace",
        fontSize: 11,
        attributionLogo: true,
      },
      grid: { vertLines: { color: COLORS.grid }, horzLines: { visible: false } },
      rightPriceScale: { borderColor: COLORS.border, scaleMargins: { top: 0.12, bottom: 0.08 } },
      // Local time, matching the land grid's hour columns (the library defaults to UTC).
      timeScale: {
        borderColor: COLORS.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6,
        tickMarkFormatter: (t: Time) => formatHour(BigInt(t as number)),
      },
      crosshair: { horzLine: { color: COLORS.live, labelBackgroundColor: "#3a2e12" }, vertLine: { color: "#444b55" } },
      localization: {
        priceFormatter: (p: number) => `$${Math.round(p).toLocaleString("en-US")}`,
        timeFormatter: (t: Time) => formatDateTime(BigInt(t as number)),
      },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: COLORS.up,
      downColor: COLORS.down,
      wickUpColor: COLORS.up,
      wickDownColor: COLORS.down,
      borderVisible: false,
      priceLineColor: COLORS.live,
      priceFormat: { type: "price", precision: 0, minMove: 1 },
    });
    chartRef.current = chart;
    seriesRef.current = series;

    const toBar = (c: Candle): CandlestickData<UTCTimestamp> => ({
      time: c.time as UTCTimestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    });

    let cancelled = false;
    const load = async (initial: boolean) => {
      const end = Date.now();
      try {
        const candles = await fetchCandles({ startTime: end - HISTORY_SECS * 1000, endTime: end, signal: AbortSignal.timeout(10_000) });
        if (cancelled || candles.length === 0) return;
        const fresh = candles.map(toBar);
        const live = barsRef.current.at(-1);
        // Keep the live (Chainlink-folded) current candle; take Hyperliquid's for the rest.
        const merged = live ? [...fresh.filter((b) => b.time < live.time), live] : fresh;
        barsRef.current = merged;
        series.setData(merged);
        if (initial) chart.timeScale().scrollToRealTime();
        setStatus("ok");
      } catch {
        if (!cancelled && initial) setStatus("error");
      }
    };
    void load(true);
    const refresh = setInterval(() => void load(false), 60_000);

    const off = feed.onRound((round) => {
      const price = toUsd(round.answer);
      const minute = (Math.floor(Number(round.timestamp) / 60) * 60) as UTCTimestamp;
      const bars = barsRef.current;
      const last = bars.at(-1);
      if (last && minute < last.time) return;
      const bar =
        last && last.time === minute
          ? { ...last, high: Math.max(last.high, price), low: Math.min(last.low, price), close: price }
          : { time: minute, open: last?.close ?? price, high: Math.max(price, last?.close ?? price), low: Math.min(price, last?.close ?? price), close: price };
      if (last && last.time === minute) bars[bars.length - 1] = bar;
      else bars.push(bar);
      series.update(bar);
    });

    return () => {
      cancelled = true;
      clearInterval(refresh);
      off();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [feed]);

  // Band lines: faint land boundaries around the price, the live band, the frontier edge, the selection.
  useEffect(() => {
    const series = seriesRef.current;
    if (!series || centerBand === null) return;
    const P = DEVNET_PARAMS.bands;
    const lines: IPriceLine[] = [];
    const add = (price: bigint, color: string, title = "", style = LineStyle.Dotted, width: 1 | 2 = 1) =>
      lines.push(series.createPriceLine({ price: toUsd(price), color, lineWidth: width, lineStyle: style, axisLabelVisible: title !== "", title }));
    for (let i = centerBand - 12n; i <= centerBand + 13n; i++) {
      if (i === centerBand || i === centerBand + 1n) continue;
      add(lower(i, P), COLORS.band);
    }
    add(lower(centerBand, P), COLORS.live, `#${centerBand}`, LineStyle.Solid);
    add(lower(centerBand + 1n, P), COLORS.live, "", LineStyle.Solid);
    if (athBand !== null && athBand + 1n < P.bandCount) add(lower(athBand + 1n, P), COLORS.live, "FRONTIER", LineStyle.Dashed, 2);
    if (selectedBand !== null && selectedBand !== centerBand) {
      add(lower(selectedBand, P), COLORS.mine, `#${selectedBand}`, LineStyle.Solid);
      add(lower(selectedBand + 1n, P), COLORS.mine, "", LineStyle.Solid);
    }
    return () => {
      for (const l of lines) series.removePriceLine(l);
    };
  }, [centerBand, athBand, selectedBand, status]);

  return (
    <div className="relative h-full w-full">
      <div ref={el} className="absolute inset-0" />
      <div className="pointer-events-none absolute top-2 left-3 z-10 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-mono text-xs font-semibold tracking-wider">BTC/USD · 1m</span>
        <span className="text-faint text-[10px] tracking-wider uppercase">
          Hyperliquid candles + Chainlink ticks · display only, settlement uses Chainlink
        </span>
        {status === "error" && <span className="text-down text-[10px] uppercase">history unavailable</span>}
      </div>
    </div>
  );
}
