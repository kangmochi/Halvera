"use client";

import {
  AreaSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  createChart,
  type UTCTimestamp,
} from "lightweight-charts";
import { ChevronDown, ExternalLink } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DecayCurveResult, OhlcvCandle } from "@/lib/math/decay";
import type { EdgeGateEvaluation, QuoteLadderPoint } from "@/lib/math/sizing";
import {
  COINGECKO_ATTRIBUTION_TEXT,
  COINGECKO_ATTRIBUTION_URL,
  HOLD_HORIZONS,
  type DelaySec,
  type ExecutableDelaySec,
  type HoldHorizon,
} from "@/lib/presets";
import type { AuditAnchorMode } from "@/lib/services/audit-service";

export type AnalyticsTab = "decay" | "sizing" | "ohlcv";

interface TerminalChartsProps {
  readonly curve: DecayCurveResult | null;
  readonly ohlcvBackdrop: readonly OhlcvCandle[];
  readonly ladder: readonly QuoteLadderPoint[];
  readonly edgeGate: EdgeGateEvaluation | null;
  readonly userSizeUsd: number;
  readonly activeDelaySec: ExecutableDelaySec;
  readonly onSelectDelay: (delay: ExecutableDelaySec) => void;
  readonly horizon: HoldHorizon;
  readonly onSelectHorizon: (horizon: HoldHorizon) => void;
  readonly slippageBps: number;
  readonly anchorMode: AuditAnchorMode;
  readonly anchorModeNote: string | null;
  readonly tokenSymbol: string;
  readonly auditLoading: boolean;
  readonly quoteLoading: boolean;
  readonly telemetryMeta: string;
}

const EXECUTABLE_DELAYS: readonly ExecutableDelaySec[] = [5, 15, 60, 300];

const DELAY_SHORT_LABELS: Readonly<Record<DelaySec, string>> = {
  0: "+0s",
  5: "+5s",
  15: "+15s",
  60: "+60s",
  300: "+5m",
};

function formatSignedPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  const pct = val * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`;
}

function formatUnsignedPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return `${(val * 100).toFixed(2)}%`;
}

function formatCompactUsd(val: number): string {
  if (val >= 1_000) {
    const k = val / 1_000;
    return `$${Number.isInteger(k) ? k : k.toFixed(1)}k`;
  }
  return `$${val}`;
}

export function TerminalCharts({
  curve,
  ohlcvBackdrop,
  ladder,
  edgeGate,
  userSizeUsd,
  activeDelaySec,
  onSelectDelay,
  horizon,
  onSelectHorizon,
  slippageBps,
  anchorMode,
  anchorModeNote,
  tokenSymbol,
  auditLoading,
  quoteLoading,
  telemetryMeta,
}: TerminalChartsProps) {
  const [activeTab, setActiveTab] = useState<AnalyticsTab>("decay");
  const ohlcvContainerRef = useRef<HTMLDivElement | null>(null);

  const activeBucket = useMemo(
    () => curve?.buckets.find((b) => b.delaySec === activeDelaySec) ?? null,
    [curve, activeDelaySec]
  );

  // Deduplicated ascending OHLCV candles for lightweight-charts v5
  const cleanCandles = useMemo(() => {
    const byTs = new Map<number, OhlcvCandle>();
    for (const c of ohlcvBackdrop) {
      if (Number.isFinite(c.timestamp) && Number.isFinite(c.close) && c.close > 0) {
        byTs.set(Math.floor(c.timestamp), c);
      }
    }
    return Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
  }, [ohlcvBackdrop]);

  // Mount monochrome lightweight-charts v5 when 1m OHLCV tab is active
  useEffect(() => {
    if (activeTab !== "ohlcv") return;
    const el = ohlcvContainerRef.current;
    if (!el || cleanCandles.length === 0) return;

    const chart = createChart(el, {
      width: el.clientWidth || 640,
      height: 300,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "rgba(255,255,255,0.48)",
        fontFamily: "var(--font-ibm-mono), ui-monospace, monospace",
        fontSize: 10.5,
      },
      grid: {
        vertLines: { color: "rgba(255,255,255,0.045)" },
        horzLines: { color: "rgba(255,255,255,0.045)" },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "rgba(255,255,255,0.28)", width: 1, style: 2 },
        horzLine: { color: "rgba(255,255,255,0.28)", width: 1, style: 2 },
      },
      rightPriceScale: {
        borderColor: "rgba(255,255,255,0.08)",
        scaleMargins: { top: 0.12, bottom: 0.22 },
      },
      timeScale: {
        borderColor: "rgba(255,255,255,0.08)",
        timeVisible: true,
        secondsVisible: false,
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true },
      handleScale: { mouseWheel: true, pinch: true },
    });

    const minClose = Math.min(...cleanCandles.map((c) => c.close));
    const dynamicPrecision =
      minClose < 0.05 && minClose > 0
        ? Math.min(12, Math.max(6, Math.ceil(-Math.log10(minClose)) + 3))
        : 4;
    const dynamicMinMove = Number(
      (10 ** -dynamicPrecision).toFixed(dynamicPrecision)
    );

    const priceSeries = chart.addSeries(AreaSeries, {
      lineColor: "rgba(255,255,255,0.92)",
      topColor: "rgba(255,255,255,0.16)",
      bottomColor: "rgba(255,255,255,0.0)",
      lineWidth: 2,
      priceFormat: {
        type: "price",
        precision: dynamicPrecision,
        minMove: dynamicMinMove,
      },
    });

    const volumeSeries = chart.addSeries(HistogramSeries, {
      color: "rgba(255,255,255,0.16)",
      priceFormat: { type: "volume" },
      priceScaleId: "",
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.80, bottom: 0 },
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
            ? "rgba(255,255,255,0.22)"
            : "rgba(255,255,255,0.09)",
      }))
    );

    chart.timeScale().fitContent();

    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) chart.applyOptions({ width: Math.floor(w) });
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [activeTab, cleanCandles]);

  // ── Decay SVG geometry ────────────────────────────────────────────────
  const decayGeometry = useMemo(() => {
    const buckets = curve?.buckets ?? [];
    if (buckets.length === 0) return null;

    const W = 720;
    const H = 290;
    const padL = 60;
    const padR = 32;
    const padT = 36;
    const padB = 46;
    const innerPadX = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const finiteVals = buckets
      .map((b) => b.medianReturn)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const rawMin = finiteVals.length > 0 ? Math.min(0, ...finiteVals) : -0.02;
    const rawMax = finiteVals.length > 0 ? Math.max(0, ...finiteVals) : 0.02;
    const span = Math.max(0.008, rawMax - rawMin);
    const minVal = rawMin - span * 0.2;
    const maxVal = rawMax + span * 0.24;

    const toY = (v: number) =>
      padT + ((maxVal - v) / (maxVal - minVal)) * plotH;

    const zeroY = toY(0);

    const points = buckets.map((b, i) => {
      const x =
        buckets.length === 1
          ? padL + plotW / 2
          : padL + innerPadX + (i / (buckets.length - 1)) * (plotW - innerPadX * 2);
      const y = b.medianReturn !== null ? toY(b.medianReturn) : zeroY;
      return { bucket: b, x, y };
    });

    const polyline = points
      .filter((p) => p.bucket.medianReturn !== null)
      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");

    const validPts = points.filter((p) => p.bucket.medianReturn !== null);
    const areaPath =
      validPts.length >= 2
        ? `M ${validPts[0]!.x.toFixed(1)} ${zeroY.toFixed(1)} ` +
          validPts.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ") +
          ` L ${validPts[validPts.length - 1]!.x.toFixed(1)} ${zeroY.toFixed(1)} Z`
        : "";

    return { W, H, padL, padR, padT, padB, plotW, plotH, minVal, maxVal, zeroY, points, polyline, areaPath };
  }, [curve]);

  // ── Sizing SVG geometry ───────────────────────────────────────────────
  const sizingGeometry = useMemo(() => {
    const routable = ladder.filter(
      (p) => p.routable && p.rtCost !== null && Number.isFinite(p.rtCost)
    );
    if (routable.length === 0) return null;

    const W = 720;
    const H = 290;
    const padL = 60;
    const padR = 32;
    const padT = 32;
    const padB = 46;
    const innerPadX = 24;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const minSize = Math.max(1, routable[0]!.sizeUsd);
    const maxSize = Math.max(minSize * 2, routable[routable.length - 1]!.sizeUsd, userSizeUsd);
    const logMin = Math.log10(minSize);
    const logMax = Math.log10(maxSize);
    const toX = (sz: number) => {
      const clamped = Math.max(minSize, Math.min(maxSize, sz));
      const frac = logMax > logMin ? (Math.log10(clamped) - logMin) / (logMax - logMin) : 0.5;
      return padL + innerPadX + frac * (plotW - innerPadX * 2);
    };

    const medianR = edgeGate?.medianReturn ?? null;
    const costs = routable.map((p) => p.rtCost!);
    const maxYVal = Math.max(
      0.015,
      ...costs,
      medianR !== null && medianR > 0 ? medianR * 1.15 : 0
    ) * 1.18;
    const toY = (v: number) =>
      padT + ((maxYVal - Math.max(0, v)) / maxYVal) * plotH;

    const pts = routable.map((p) => ({
      point: p,
      x: toX(p.sizeUsd),
      y: toY(p.rtCost!),
    }));

    const polyline = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const areaPath =
      pts.length >= 2
        ? `M ${pts[0]!.x.toFixed(1)} ${(padT + plotH).toFixed(1)} ` +
          pts.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ") +
          ` L ${pts[pts.length - 1]!.x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
        : "";

    const edgeY =
      medianR !== null && medianR > 0 && medianR <= maxYVal ? toY(medianR) : null;
    const userX = toX(userSizeUsd);
    const userY =
      edgeGate?.rtCost !== null && edgeGate?.rtCost !== undefined
        ? toY(edgeGate.rtCost)
        : null;
    const sMaxX =
      edgeGate && edgeGate.sMaxUsd > 0 && edgeGate.sMaxUsd >= minSize
        ? toX(edgeGate.sMaxUsd)
        : null;

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      maxYVal,
      pts,
      polyline,
      areaPath,
      edgeY,
      medianR,
      userX,
      userY,
      sMaxX,
    };
  }, [ladder, edgeGate, userSizeUsd]);

  const block0 = curve?.buckets.find((b) => b.delaySec === 0)?.medianReturn ?? null;
  const decayDelta =
    block0 !== null && activeBucket?.medianReturn !== null && activeBucket?.medianReturn !== undefined
      ? activeBucket.medianReturn - block0
      : null;

  return (
    <section
      aria-label="Quantitative analytics workbench"
      className="glass glass-edge flex flex-col"
    >
      {/* ── Inline 4-Metric Stat Strip (Zero Duplicate Cards!) ─────────── */}
      <div className="grid grid-cols-2 divide-y divide-white/[0.08] border-b border-white/[0.08] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
        <div className="px-5 py-4">
          <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-white/40">
            Delayed Edge ({activeDelaySec === 300 ? "+5m" : `+${activeDelaySec}s`} · {horizon})
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span className="font-editorial text-[26px] leading-none text-white/95 tabular-nums">
              {auditLoading && !curve ? "…" : formatSignedPct(activeBucket?.medianReturn)}
            </span>
            <span className="font-mono text-[10px] text-white/40 tabular-nums">
              n={activeBucket?.sampleSize ?? 0}
              {activeBucket?.lowSample ? " · LOW" : ""}
            </span>
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-white/40">
            2-Leg RT Slippage
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span className="font-editorial text-[26px] leading-none text-white/95 tabular-nums">
              {quoteLoading && !edgeGate
                ? "…"
                : edgeGate?.rtCost !== null && edgeGate?.rtCost !== undefined
                  ? formatUnsignedPct(edgeGate.rtCost)
                  : "N/A"}
            </span>
            <span className="font-mono text-[10px] text-white/40 tabular-nums">
              ${userSizeUsd.toLocaleString("en-US")}
            </span>
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-white/40">
            Max Size (S_max)
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span className="font-editorial text-[26px] leading-none text-white/95 tabular-nums">
              {quoteLoading && !edgeGate
                ? "…"
                : `$${Math.floor(edgeGate?.sMaxUsd ?? 0).toLocaleString("en-US")}`}
            </span>
            <span className="font-mono text-[10px] text-white/40">
              EV=0%
            </span>
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-white/40">
            Net Expected Value
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span className="font-editorial text-[26px] leading-none text-white tabular-nums">
              {(auditLoading || quoteLoading) && !edgeGate
                ? "…"
                : formatSignedPct(edgeGate?.netEv)}
            </span>
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-white/45">
              {edgeGate?.state ?? "—"}
            </span>
          </div>
        </div>
      </div>

      {/* ── Unified Chart Controls Toolbar ──────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3">
        {/* Chart View Segmented Switch */}
        <div
          role="group"
          aria-label="Chart view"
          className="inline-flex rounded-full border border-white/[0.11] bg-white/[0.03] p-0.5 font-mono text-[11px]"
        >
          {(
            [
              ["decay", "Alpha Decay"],
              ["sizing", "Slippage & S_max"],
              ["ohlcv", "1m OHLCV"],
            ] as const
          ).map(([key, label]) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveTab(key)}
                className={`rounded-full px-3.5 py-1.5 transition-all ${
                  active
                    ? "bg-white text-[#09090b] font-medium"
                    : "text-white/55 hover:text-white"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Inline Contextual Delay & Horizon Controls (<1ms client recompute) */}
        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
          <div
            role="group"
            aria-label="Execution delay"
            className="inline-flex items-center rounded-full border border-white/[0.10] bg-white/[0.02] p-0.5"
          >
            {EXECUTABLE_DELAYS.map((d) => {
              const active = activeDelaySec === d;
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectDelay(d)}
                  className={`rounded-full px-2.5 py-1 transition-all ${
                    active
                      ? "bg-white text-[#09090b] font-medium"
                      : "text-white/50 hover:text-white"
                  }`}
                >
                  {d === 300 ? "+5m" : `+${d}s`}
                </button>
              );
            })}
          </div>

          <div
            role="group"
            aria-label="Hold horizon"
            className="inline-flex items-center rounded-full border border-white/[0.10] bg-white/[0.02] p-0.5"
          >
            {HOLD_HORIZONS.map((h) => {
              const active = horizon === h;
              return (
                <button
                  key={h}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectHorizon(h)}
                  className={`rounded-full px-2.5 py-1 transition-all ${
                    active
                      ? "bg-white text-[#09090b] font-medium"
                      : "text-white/50 hover:text-white"
                  }`}
                >
                  {h}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── Main Spacious Chart Viewport ────────────────────────────────── */}
      <div className="px-5 py-5">
        {activeTab === "decay" ? (
          <div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-white/45">
              <span>
                MEDIAN {horizon.toUpperCase()} FORWARD RETURN BY EXECUTION DELAY · CLICK +5S–+5M NODES TO SELECT
              </span>
              <span className="tabular-nums text-white/70">
                Δ(+0s→{activeDelaySec === 300 ? "+5m" : `+${activeDelaySec}s`}):{" "}
                {formatSignedPct(decayDelta)}
              </span>
            </div>

            {anchorMode === "pool_whale_flow_24h" && anchorModeNote ? (
              <div className="mb-4 rounded-[12px] border border-dashed border-white/[0.16] bg-white/[0.025] px-3.5 py-2 font-mono text-[11px] text-white/65">
                {anchorModeNote}
              </div>
            ) : null}

            {auditLoading && !curve ? (
              <div className="h-[290px] w-full animate-pulse rounded-[14px] bg-white/[0.03]" />
            ) : !decayGeometry ? (
              <div className="flex h-[290px] items-center justify-center rounded-[14px] border border-dashed border-white/10 font-mono text-xs text-white/40">
                No qualifying buy events available to plot decay curve.
              </div>
            ) : (
              <svg
                viewBox={`0 0 ${decayGeometry.W} ${decayGeometry.H}`}
                className="h-auto w-full select-none"
                role="img"
                aria-label={`${tokenSymbol} execution-delay alpha decay curve`}
              >
                <defs>
                  <linearGradient id="decayFillMono" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#ffffff" stopOpacity="0.16" />
                    <stop offset="100%" stopColor="#ffffff" stopOpacity="0.01" />
                  </linearGradient>
                </defs>

                {/* Horizontal grid hairlines */}
                {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                  const y = decayGeometry.padT + t * decayGeometry.plotH;
                  const val =
                    decayGeometry.maxVal -
                    t * (decayGeometry.maxVal - decayGeometry.minVal);
                  return (
                    <g key={t}>
                      <line
                        x1={decayGeometry.padL}
                        y1={y}
                        x2={decayGeometry.W - decayGeometry.padR}
                        y2={y}
                        stroke="rgba(255,255,255,0.06)"
                      />
                      <text
                        x={decayGeometry.padL - 8}
                        y={y + 3.5}
                        textAnchor="end"
                        fill="rgba(255,255,255,0.36)"
                        fontSize="10"
                        fontFamily="var(--mono)"
                      >
                        {(() => {
                          const p = val * 100;
                          return `${Math.abs(p) < 0.05 ? "0.0" : p.toFixed(1)}%`;
                        })()}
                      </text>
                    </g>
                  );
                })}

                {/* Zero reference line */}
                <line
                  x1={decayGeometry.padL}
                  y1={decayGeometry.zeroY}
                  x2={decayGeometry.W - decayGeometry.padR}
                  y2={decayGeometry.zeroY}
                  stroke="rgba(255,255,255,0.24)"
                  strokeDasharray="4 4"
                />

                {/* Area & Curve */}
                {decayGeometry.areaPath ? (
                  <path d={decayGeometry.areaPath} fill="url(#decayFillMono)" />
                ) : null}
                {decayGeometry.polyline ? (
                  <polyline
                    fill="none"
                    stroke="rgba(255,255,255,0.9)"
                    strokeWidth="2"
                    points={decayGeometry.polyline}
                  />
                ) : null}

                {/* Interactive Delay Nodes with direct clean labels */}
                {decayGeometry.points.map(({ bucket, x, y }) => {
                  const isExec = bucket.delaySec !== 0;
                  const isSelected = bucket.delaySec === activeDelaySec;
                  const labelAbove = y > decayGeometry.padT + 34;
                  const valY = labelAbove ? y - 14 : y + 22;

                  return (
                    <g
                      key={bucket.delaySec}
                      onClick={() => {
                        if (isExec) onSelectDelay(bucket.delaySec as ExecutableDelaySec);
                      }}
                      className={isExec ? "cursor-pointer" : "cursor-default"}
                    >
                      {isSelected ? (
                        <>
                          <line
                            x1={x}
                            y1={decayGeometry.padT}
                            x2={x}
                            y2={decayGeometry.H - decayGeometry.padB}
                            stroke="rgba(255,255,255,0.16)"
                            strokeDasharray="2 3"
                          />
                          <circle
                            cx={x}
                            cy={y}
                            r="11"
                            fill="rgba(255,255,255,0.10)"
                          />
                        </>
                      ) : null}

                      <circle
                        cx={x}
                        cy={y}
                        r={isSelected ? 5.5 : 4}
                        fill={isSelected ? "#ffffff" : "#09090b"}
                        stroke="rgba(255,255,255,0.92)"
                        strokeWidth={isSelected ? 2 : 1.6}
                      />

                      <text
                        x={x}
                        y={valY}
                        textAnchor="middle"
                        fill={isSelected ? "#ffffff" : "rgba(255,255,255,0.72)"}
                        fontSize={isSelected ? "11.5" : "10.5"}
                        fontWeight={isSelected ? "600" : "400"}
                        fontFamily="var(--mono)"
                      >
                        {formatSignedPct(bucket.medianReturn)}
                      </text>

                      {/* X-axis delay label + win-rate */}
                      <text
                        x={x}
                        y={decayGeometry.H - 22}
                        textAnchor="middle"
                        fill={isSelected ? "#ffffff" : "rgba(255,255,255,0.52)"}
                        fontSize="11"
                        fontWeight={isSelected ? "600" : "400"}
                        fontFamily="var(--mono)"
                      >
                        {DELAY_SHORT_LABELS[bucket.delaySec]}
                      </text>
                      <text
                        x={x}
                        y={decayGeometry.H - 8}
                        textAnchor="middle"
                        fill="rgba(255,255,255,0.32)"
                        fontSize="9.5"
                        fontFamily="var(--mono)"
                      >
                        {bucket.winRate !== null
                          ? `${Math.round(bucket.winRate * 100)}% W`
                          : "—"}
                      </text>
                    </g>
                  );
                })}
              </svg>
            )}
          </div>
        ) : activeTab === "sizing" ? (
          <div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-white/45">
              <span>
                JUPITER V2 2-LEG RT_COST(S) VS +{activeDelaySec === 300 ? "5m" : `${activeDelaySec}s`} ({horizon}) EDGE · {slippageBps} BPS
              </span>
              <span className="tabular-nums text-white/80">
                S_MAX: ${Math.floor(edgeGate?.sMaxUsd ?? 0).toLocaleString("en-US")}
              </span>
            </div>

            {quoteLoading && ladder.length === 0 ? (
              <div className="h-[290px] w-full animate-pulse rounded-[14px] bg-white/[0.03]" />
            ) : !sizingGeometry ? (
              <div className="flex h-[290px] items-center justify-center rounded-[14px] border border-dashed border-white/10 font-mono text-xs text-white/45">
                NO_ROUTES_FOUND — token cannot be round-trip routed on Jupiter Swap V2.
              </div>
            ) : (
              <svg
                viewBox={`0 0 ${sizingGeometry.W} ${sizingGeometry.H}`}
                className="h-auto w-full select-none"
                role="img"
                aria-label={`${tokenSymbol} Jupiter 2-leg slippage vs edge curve`}
              >
                <defs>
                  <linearGradient id="sizingFillMono" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#ffffff" stopOpacity="0.14" />
                    <stop offset="100%" stopColor="#ffffff" stopOpacity="0.01" />
                  </linearGradient>
                </defs>

                {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                  const y = sizingGeometry.padT + t * sizingGeometry.plotH;
                  const val = sizingGeometry.maxYVal * (1 - t);
                  return (
                    <g key={t}>
                      <line
                        x1={sizingGeometry.padL}
                        y1={y}
                        x2={sizingGeometry.W - sizingGeometry.padR}
                        y2={y}
                        stroke="rgba(255,255,255,0.06)"
                      />
                      <text
                        x={sizingGeometry.padL - 8}
                        y={y + 3.5}
                        textAnchor="end"
                        fill="rgba(255,255,255,0.36)"
                        fontSize="10"
                        fontFamily="var(--mono)"
                      >
                        {(() => {
                          const p = val * 100;
                          return `${Math.abs(p) < 0.05 ? "0.0" : p.toFixed(1)}%`;
                        })()}
                      </text>
                    </g>
                  );
                })}

                {/* Horizontal Delayed Edge Line */}
                {sizingGeometry.edgeY !== null ? (
                  <g>
                    <line
                      x1={sizingGeometry.padL}
                      y1={sizingGeometry.edgeY}
                      x2={sizingGeometry.W - sizingGeometry.padR}
                      y2={sizingGeometry.edgeY}
                      stroke="rgba(255,255,255,0.52)"
                      strokeDasharray="5 4"
                    />
                    <text
                      x={sizingGeometry.W - sizingGeometry.padR}
                      y={sizingGeometry.edgeY - 7}
                      textAnchor="end"
                      fill="rgba(255,255,255,0.72)"
                      fontSize="10"
                      fontFamily="var(--mono)"
                    >
                      Median_R {formatSignedPct(sizingGeometry.medianR)}
                    </text>
                  </g>
                ) : null}

                {/* S_max Breakeven Vertical Marker */}
                {sizingGeometry.sMaxX !== null ? (
                  <g>
                    <line
                      x1={sizingGeometry.sMaxX}
                      y1={sizingGeometry.padT}
                      x2={sizingGeometry.sMaxX}
                      y2={sizingGeometry.H - sizingGeometry.padB}
                      stroke="rgba(255,255,255,0.38)"
                      strokeDasharray="3 3"
                    />
                    <text
                      x={sizingGeometry.sMaxX}
                      y={sizingGeometry.padT - 8}
                      textAnchor="middle"
                      fill="rgba(255,255,255,0.88)"
                      fontSize="10"
                      fontFamily="var(--mono)"
                    >
                      S_max ${Math.floor(edgeGate?.sMaxUsd ?? 0).toLocaleString("en-US")}
                    </text>
                  </g>
                ) : null}

                {sizingGeometry.areaPath ? (
                  <path d={sizingGeometry.areaPath} fill="url(#sizingFillMono)" />
                ) : null}
                <polyline
                  fill="none"
                  stroke="rgba(255,255,255,0.88)"
                  strokeWidth="2"
                  points={sizingGeometry.polyline}
                />

                {sizingGeometry.pts.map(({ point, x, y }) => (
                  <g key={point.sizeUsd}>
                    <circle
                      cx={x}
                      cy={y}
                      r="3.5"
                      fill="#09090b"
                      stroke="rgba(255,255,255,0.85)"
                      strokeWidth="1.5"
                    />
                    <text
                      x={x}
                      y={sizingGeometry.H - 18}
                      textAnchor="middle"
                      fill="rgba(255,255,255,0.45)"
                      fontSize="10"
                      fontFamily="var(--mono)"
                    >
                      {formatCompactUsd(point.sizeUsd)}
                    </text>
                  </g>
                ))}

                {/* Active User Position Marker */}
                {sizingGeometry.userY !== null ? (
                  <g>
                    <circle
                      cx={sizingGeometry.userX}
                      cy={sizingGeometry.userY}
                      r="10"
                      fill="rgba(255,255,255,0.12)"
                    />
                    <circle
                      cx={sizingGeometry.userX}
                      cy={sizingGeometry.userY}
                      r="5"
                      fill="#ffffff"
                      stroke="#09090b"
                      strokeWidth="1.5"
                    />
                  </g>
                ) : null}
              </svg>
            )}

            {/* Collapsible Ladder Table (Keeps Default Viewport Ultra-Clean!) */}
            {ladder.length > 0 ? (
              <details className="mt-4 border-t border-white/[0.08] pt-3">
                <summary className="flex cursor-pointer list-none items-center justify-between font-mono text-[11px] uppercase tracking-[0.14em] text-white/50 hover:text-white/85">
                  <span>Show Quote Ladder Breakdown ({ladder.length} sizes)</span>
                  <ChevronDown className="h-3.5 w-3.5" />
                </summary>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full border-collapse font-mono text-[11.5px] tabular-nums">
                    <thead>
                      <tr className="border-b border-white/[0.08] text-left text-[10px] uppercase tracking-[0.14em] text-white/35">
                        <th className="py-2 pr-4 font-normal">Size (USDC)</th>
                        <th className="py-2 pr-4 font-normal">RT_cost(S)</th>
                        <th className="py-2 pr-4 font-normal">Net_EV</th>
                        <th className="py-2 text-right font-normal">Route</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {ladder.map((pt) => {
                        const netEv =
                          pt.routable &&
                          pt.rtCost !== null &&
                          edgeGate?.medianReturn !== null &&
                          edgeGate?.medianReturn !== undefined
                            ? edgeGate.medianReturn - pt.rtCost
                            : null;
                        const isSelected = Math.abs(pt.sizeUsd - userSizeUsd) < 0.01;
                        return (
                          <tr
                            key={pt.sizeUsd}
                            className={isSelected ? "bg-white/[0.05] text-white" : "text-white/65"}
                          >
                            <td className="py-2 pr-4">
                              ${pt.sizeUsd.toLocaleString("en-US")}
                              {isSelected ? (
                                <span className="ml-2 rounded-full border border-white/25 px-1.5 py-0.5 text-[9px] text-white/90">
                                  YOU
                                </span>
                              ) : null}
                            </td>
                            <td className="py-2 pr-4">
                              {pt.routable ? formatUnsignedPct(pt.rtCost) : "—"}
                            </td>
                            <td className="py-2 pr-4">
                              {pt.routable ? formatSignedPct(netEv) : "—"}
                            </td>
                            <td className="py-2 text-right text-[10.5px] text-white/45">
                              {pt.routable ? "2-Leg OK" : (pt.errorCode ?? "NO_ROUTES_FOUND")}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </details>
            ) : null}
          </div>
        ) : (
          <div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-white/45">
              <span>${tokenSymbol} 1M OHLCV BACKDROP (LATEST {cleanCandles.length} BARS)</span>
              <span>LIGHTWEIGHT-CHARTS V5</span>
            </div>
            {auditLoading && cleanCandles.length === 0 ? (
              <div className="h-[300px] w-full animate-pulse rounded-[14px] bg-white/[0.03]" />
            ) : cleanCandles.length === 0 ? (
              <div className="flex h-[300px] items-center justify-center rounded-[14px] border border-dashed border-white/10 font-mono text-xs text-white/40">
                No 1m OHLCV candles returned for primary pool.
              </div>
            ) : (
              <div ref={ohlcvContainerRef} className="h-[300px] w-full" />
            )}
          </div>
        )}
      </div>

      {/* ── Attribution & Telemetry Hairline Footer ─────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] px-5 py-2.5 font-mono text-[10.5px] text-white/40">
        <span>{telemetryMeta}</span>
        <a
          href={COINGECKO_ATTRIBUTION_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-white/70 transition-colors hover:text-white"
        >
          <span>{COINGECKO_ATTRIBUTION_TEXT}</span>
          <ExternalLink className="h-3 w-3" />
        </a>
      </div>
    </section>
  );
}
