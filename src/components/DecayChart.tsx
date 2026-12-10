"use client";

import {
  AreaSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  createChart,
  type UTCTimestamp,
} from "lightweight-charts";
import { Activity, Clock, ExternalLink } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import type { DecayCurveResult, OhlcvCandle } from "@/lib/math/decay";
import {
  COINGECKO_ATTRIBUTION_TEXT,
  COINGECKO_ATTRIBUTION_URL,
  type DelaySec,
  type ExecutableDelaySec,
} from "@/lib/presets";
import type { AuditAnchorMode } from "@/lib/services/audit-service";

interface DecayChartProps {
  readonly curve: DecayCurveResult | null;
  readonly ohlcvBackdrop: readonly OhlcvCandle[];
  readonly activeDelaySec: ExecutableDelaySec;
  readonly onSelectDelay: (delay: ExecutableDelaySec) => void;
  readonly anchorMode: AuditAnchorMode;
  readonly anchorModeNote: string | null;
  readonly tokenSymbol: string;
  readonly loading: boolean;
}

const DELAY_LABELS: Readonly<Record<DelaySec, string>> = {
  0: "+0s (Block 0)",
  5: "+5s",
  15: "+15s",
  60: "+60s",
  300: "+5m",
};

function formatPct(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return "—";
  const pct = val * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`;
}

export function DecayChart({
  curve,
  ohlcvBackdrop,
  activeDelaySec,
  onSelectDelay,
  anchorMode,
  anchorModeNote,
  tokenSymbol,
  loading,
}: DecayChartProps) {
  const chartContainerRef = useRef<HTMLDivElement | null>(null);

  // Deduplicate & sort OHLCV candles ascending for lightweight-charts v5
  const cleanCandles = useMemo(() => {
    const byTs = new Map<number, OhlcvCandle>();
    for (const c of ohlcvBackdrop) {
      if (Number.isFinite(c.timestamp) && Number.isFinite(c.close) && c.close > 0) {
        byTs.set(Math.floor(c.timestamp), c);
      }
    }
    return Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
  }, [ohlcvBackdrop]);

  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el || cleanCandles.length === 0) return;

    const chart = createChart(el, {
      width: el.clientWidth || 520,
      height: 155,
      layout: {
        background: { type: ColorType.Solid, color: "#0a0f16" },
        textColor: "#94a3b8",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        fontSize: 10,
      },
      grid: {
        vertLines: { color: "rgba(30, 41, 59, 0.45)" },
        horzLines: { color: "rgba(30, 41, 59, 0.45)" },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: {
        borderColor: "#1e293b",
        scaleMargins: { top: 0.14, bottom: 0.24 },
      },
      timeScale: {
        borderColor: "#1e293b",
        timeVisible: true,
        secondsVisible: false,
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true },
      handleScale: { mouseWheel: true, pinch: true },
    });

    // lightweight-charts v5 API: chart.addSeries(AreaSeries, opts)
    const minClose = Math.min(...cleanCandles.map((c) => c.close));
    const dynamicPrecision =
      minClose < 0.05 && minClose > 0
        ? Math.min(12, Math.max(6, Math.ceil(-Math.log10(minClose)) + 3))
        : 4;
    const dynamicMinMove = Number((10 ** -dynamicPrecision).toFixed(dynamicPrecision));

    const priceSeries = chart.addSeries(AreaSeries, {
      lineColor: "#22d3ee",
      topColor: "rgba(34, 211, 238, 0.22)",
      bottomColor: "rgba(34, 211, 238, 0.01)",
      lineWidth: 2,
      priceFormat: {
        type: "price",
        precision: dynamicPrecision,
        minMove: dynamicMinMove,
      },
    });

    const volumeSeries = chart.addSeries(HistogramSeries, {
      color: "rgba(100, 116, 139, 0.35)",
      priceFormat: { type: "volume" },
      priceScaleId: "",
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.78, bottom: 0 },
    });

    priceSeries.setData(
      cleanCandles.map((c) => ({
        time: c.timestamp as UTCTimestamp,
        value: c.close,
      }))
    );

    volumeSeries.setData(
      cleanCandles.map((c) => ({
        time: c.timestamp as UTCTimestamp,
        value: c.volume,
        color:
          c.close >= c.open
            ? "rgba(16, 185, 129, 0.25)"
            : "rgba(239, 68, 68, 0.25)",
      }))
    );

    chart.timeScale().fitContent();

    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width && width > 0) {
        chart.applyOptions({ width });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [cleanCandles]);

  // SVG plot coordinates for the 5-bucket Execution-Delay Alpha-Decay Curve
  const decayPlot = useMemo(() => {
    const buckets = curve?.buckets ?? [];
    const values = buckets
      .map((b) => b.medianReturn)
      .filter((v): v is number => v !== null && Number.isFinite(v));

    const rawMin = values.length > 0 ? Math.min(0, ...values) : -0.02;
    const rawMax = values.length > 0 ? Math.max(0, ...values) : 0.02;
    const pad = Math.max(0.005, (rawMax - rawMin) * 0.22);
    const minY = rawMin - pad;
    const maxY = rawMax + pad;
    const spanY = Math.max(1e-6, maxY - minY);

    const width = 520;
    const height = 148;
    const padLeft = 46;
    const padRight = 22;
    const padTop = 16;
    const padBottom = 26;
    const innerW = width - padLeft - padRight;
    const innerH = height - padTop - padBottom;

    const toY = (val: number) => padTop + ((maxY - val) / spanY) * innerH;
    const zeroY = toY(0);

    const points = buckets.map((bucket, idx) => {
      const x =
        buckets.length > 1
          ? padLeft + (idx / (buckets.length - 1)) * innerW
          : padLeft + innerW / 2;
      const y = bucket.medianReturn !== null ? toY(bucket.medianReturn) : zeroY;
      return { bucket, x, y };
    });

    const linePath = points
      .filter((p) => p.bucket.medianReturn !== null)
      .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(" ");

    return { width, height, padLeft, padRight, zeroY, minY, maxY, points, linePath };
  }, [curve]);

  const block0Median = curve?.buckets.find((b) => b.delaySec === 0)?.medianReturn ?? null;
  const activeMedian =
    curve?.buckets.find((b) => b.delaySec === activeDelaySec)?.medianReturn ?? null;
  const decayDelta =
    block0Median !== null && activeMedian !== null
      ? activeMedian - block0Median
      : null;

  return (
    <section className="flex flex-col rounded-lg border border-slate-800/90 bg-[#0b1017] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-cyan-400" />
            <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-100">
              Execution-Delay Alpha-Decay Curve ({curve?.horizon ?? "1h"} Hold)
            </h2>
          </div>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Median forward return from tick-replayed entries across +0s to +5m delay buckets
          </p>
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px]">
          {decayDelta !== null ? (
            <span
              className={`rounded border px-2 py-0.5 tabular-nums ${
                decayDelta < 0
                  ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                  : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
              }`}
            >
              Δ (+0s→+{activeDelaySec === 300 ? "5m" : `${activeDelaySec}s`}):{" "}
              {formatPct(decayDelta)}
            </span>
          ) : null}
          <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-300">
            n = {curve?.realizedEventCount ?? 0} realized
            {curve && curve.openEventCount > 0 ? ` · ${curve.openEventCount} open` : ""}
          </span>
        </div>
      </div>

      {anchorMode === "pool_whale_flow_24h" && anchorModeNote ? (
        <div className="mt-2.5 flex items-center gap-2 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
          <Clock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span>{anchorModeNote}</span>
        </div>
      ) : null}

      {/* Decay Curve SVG Plot */}
      <div className="mt-3 rounded border border-slate-800/80 bg-[#0a0f16] p-2">
        {loading && !curve ? (
          <div className="h-[148px] animate-pulse rounded bg-slate-800/50" />
        ) : (
          <svg
            viewBox={`0 0 ${decayPlot.width} ${decayPlot.height}`}
            className="h-[152px] w-full overflow-visible"
            role="img"
            aria-label="Execution-delay alpha-decay curve"
          >
            {/* Zero reference line */}
            <line
              x1={decayPlot.padLeft}
              x2={decayPlot.width - decayPlot.padRight}
              y1={decayPlot.zeroY}
              y2={decayPlot.zeroY}
              stroke="#475569"
              strokeDasharray="4 4"
              strokeWidth="1"
            />
            <text
              x={decayPlot.padLeft - 6}
              y={decayPlot.zeroY + 3}
              textAnchor="end"
              fill="#64748b"
              fontSize="9"
              fontFamily="monospace"
            >
              0.0%
            </text>
            <text
              x={decayPlot.padLeft - 6}
              y={18}
              textAnchor="end"
              fill="#64748b"
              fontSize="9"
              fontFamily="monospace"
            >
              {formatPct(decayPlot.maxY)}
            </text>
            <text
              x={decayPlot.padLeft - 6}
              y={decayPlot.height - 26}
              textAnchor="end"
              fill="#64748b"
              fontSize="9"
              fontFamily="monospace"
            >
              {formatPct(decayPlot.minY)}
            </text>

            {/* Connecting curve */}
            {decayPlot.linePath ? (
              <path
                d={decayPlot.linePath}
                fill="none"
                stroke="#22d3ee"
                strokeWidth="2.2"
              />
            ) : null}

            {/* Bucket bars & clickable nodes */}
            {decayPlot.points.map(({ bucket, x, y }) => {
              const isSelected = bucket.delaySec === activeDelaySec;
              const isPos = (bucket.medianReturn ?? 0) >= 0;
              const barTop = Math.min(y, decayPlot.zeroY);
              const barH = Math.max(2, Math.abs(y - decayPlot.zeroY));
              const clickable = bucket.delaySec !== 0;

              return (
                <g
                  key={bucket.delaySec}
                  onClick={() => {
                    if (clickable) {
                      onSelectDelay(bucket.delaySec as ExecutableDelaySec);
                    }
                  }}
                  className={clickable ? "cursor-pointer" : undefined}
                >
                  {bucket.medianReturn !== null ? (
                    <rect
                      x={x - 16}
                      y={barTop}
                      width={32}
                      height={barH}
                      rx={3}
                      fill={
                        isSelected
                          ? isPos
                            ? "rgba(16, 185, 129, 0.35)"
                            : "rgba(239, 68, 68, 0.35)"
                          : isPos
                            ? "rgba(16, 185, 129, 0.14)"
                            : "rgba(239, 68, 68, 0.14)"
                      }
                      stroke={isSelected ? "#22d3ee" : "transparent"}
                      strokeWidth={isSelected ? 1.2 : 0}
                    />
                  ) : null}

                  <circle
                    cx={x}
                    cy={y}
                    r={isSelected ? 5.5 : 4}
                    fill={
                      bucket.medianReturn === null
                        ? "#475569"
                        : isPos
                          ? "#10b981"
                          : "#ef4444"
                    }
                    stroke={isSelected ? "#f8fafc" : "#0a0f16"}
                    strokeWidth={isSelected ? 2 : 1.5}
                  />

                  <text
                    x={x}
                    y={y < decayPlot.zeroY ? y - 9 : y + 14}
                    textAnchor="middle"
                    fill={isSelected ? "#f8fafc" : "#cbd5e1"}
                    fontSize="10"
                    fontWeight={isSelected ? "700" : "500"}
                    fontFamily="monospace"
                  >
                    {formatPct(bucket.medianReturn)}
                  </text>

                  <text
                    x={x}
                    y={decayPlot.height - 6}
                    textAnchor="middle"
                    fill={isSelected ? "#22d3ee" : "#94a3b8"}
                    fontSize="10"
                    fontWeight={isSelected ? "700" : "400"}
                    fontFamily="monospace"
                  >
                    {DELAY_LABELS[bucket.delaySec]}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>

      {/* Interactive Bucket Strip */}
      <div className="mt-2.5 grid grid-cols-5 gap-1.5">
        {(curve?.buckets ?? []).map((b) => {
          const isSelected = b.delaySec === activeDelaySec;
          const clickable = b.delaySec !== 0;
          const pos = (b.medianReturn ?? 0) > 0;
          return (
            <button
              key={b.delaySec}
              type="button"
              disabled={!clickable}
              onClick={() => clickable && onSelectDelay(b.delaySec as ExecutableDelaySec)}
              className={`rounded border px-2 py-1.5 text-left font-mono transition ${
                isSelected
                  ? "border-cyan-400/70 bg-cyan-500/10"
                  : clickable
                    ? "border-slate-800 bg-[#0f1621] hover:border-slate-700"
                    : "border-slate-800/70 bg-[#0c1118] opacity-85"
              }`}
            >
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span>{b.delaySec === 300 ? "+5m" : `+${b.delaySec}s`}</span>
                <span>{b.winRate !== null ? `${Math.round(b.winRate * 100)}% W` : "—"}</span>
              </div>
              <div
                className={`mt-0.5 text-xs font-semibold tabular-nums ${
                  b.medianReturn === null
                    ? "text-slate-500"
                    : pos
                      ? "text-emerald-400"
                      : "text-rose-400"
                }`}
              >
                {formatPct(b.medianReturn)}
              </div>
              <div
                className="mt-0.5 truncate whitespace-nowrap text-[9px] text-slate-500"
                title={`${b.tickFillCount} tick fills, ${b.fallbackFillCount} 1m OHLCV fallbacks`}
              >
                {b.tickFillCount}T · {b.fallbackFillCount}F
              </div>
            </button>
          );
        })}
      </div>

      {/* lightweight-charts v5 1m OHLCV Backdrop */}
      <div className="mt-3">
        <div className="mb-1 flex items-center justify-between text-[10px] font-mono text-slate-400">
          <span>${tokenSymbol} 1m OHLCV Backdrop (Latest {cleanCandles.length} bars)</span>
          <span>lightweight-charts v5</span>
        </div>
        <div
          ref={chartContainerRef}
          className="h-[155px] w-full overflow-hidden rounded border border-slate-800/80 bg-[#0a0f16]"
        />
      </div>

      {/* Mandatory CoinGecko Attribution inside chart card */}
      <div className="mt-2.5 flex items-center justify-between border-t border-slate-800/70 pt-2 text-[11px] text-slate-400">
        <span>Deterministic median replay — Halvera Math Engine</span>
        <a
          href={COINGECKO_ATTRIBUTION_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-medium text-emerald-400 hover:text-emerald-300"
        >
          <span>{COINGECKO_ATTRIBUTION_TEXT}</span>
          <ExternalLink className="h-3 w-3" />
        </a>
      </div>
    </section>
  );
}
