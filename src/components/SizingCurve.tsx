"use client";

import { AlertOctagon, ExternalLink, Scale } from "lucide-react";
import { useMemo } from "react";
import type { EdgeGateEvaluation, QuoteLadderPoint } from "@/lib/math/sizing";
import {
  COINGECKO_ATTRIBUTION_TEXT,
  COINGECKO_ATTRIBUTION_URL,
  type ExecutableDelaySec,
  type HoldHorizon,
} from "@/lib/presets";

interface SizingCurveProps {
  readonly ladder: readonly QuoteLadderPoint[];
  readonly edgeGate: EdgeGateEvaluation | null;
  readonly userSizeUsd: number;
  readonly activeDelaySec: ExecutableDelaySec;
  readonly horizon: HoldHorizon;
  readonly slippageBps: number;
  readonly loading: boolean;
}

function formatUsd(val: number): string {
  if (!Number.isFinite(val)) return "$0";
  return `$${Math.floor(val).toLocaleString("en-US")}`;
}

function formatPct(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return "—";
  return `${(val * 100).toFixed(2)}%`;
}

export function SizingCurve({
  ladder,
  edgeGate,
  userSizeUsd,
  activeDelaySec,
  horizon,
  slippageBps,
  loading,
}: SizingCurveProps) {
  const sortedLadder = useMemo(
    () => ladder.slice().sort((a, b) => a.sizeUsd - b.sizeUsd),
    [ladder]
  );

  const routablePoints = useMemo(
    () =>
      sortedLadder.filter(
        (p): p is QuoteLadderPoint & { rtCost: number } =>
          p.routable && p.rtCost !== null && Number.isFinite(p.rtCost)
      ),
    [sortedLadder]
  );

  const allUnroutable = sortedLadder.length > 0 && routablePoints.length === 0;
  const medianReturn = edgeGate?.medianReturn ?? null;
  const sMaxUsd = edgeGate?.sMaxUsd ?? 0;

  // Log-spaced X axis across [$100 .. $50,000+] so $250, $1k, $5k, $15k, $50k separate crisply
  const plot = useMemo(() => {
    const width = 520;
    const height = 195;
    const padLeft = 48;
    const padRight = 20;
    const padTop = 18;
    const padBottom = 28;
    const innerW = width - padLeft - padRight;
    const innerH = height - padTop - padBottom;

    const minSize = Math.min(250, userSizeUsd, ...(routablePoints.map((p) => p.sizeUsd)));
    const maxSize = Math.max(50_000, userSizeUsd, ...(routablePoints.map((p) => p.sizeUsd)));
    const logMin = Math.log10(Math.max(1, minSize));
    const logMax = Math.log10(Math.max(minSize * 2, maxSize));
    const logSpan = Math.max(0.1, logMax - logMin);

    const toX = (s: number) =>
      padLeft + ((Math.log10(Math.max(1, s)) - logMin) / logSpan) * innerW;

    const rtCosts = routablePoints.map((p) => p.rtCost);
    const yCandidates = [0, 0.01, ...rtCosts];
    if (medianReturn !== null) yCandidates.push(medianReturn);
    const rawMinY = Math.min(0, ...yCandidates);
    const rawMaxY = Math.max(0.015, ...yCandidates);
    const padY = Math.max(0.004, (rawMaxY - rawMinY) * 0.2);
    const minY = rawMinY - (rawMinY < 0 ? padY : 0);
    const maxY = rawMaxY + padY;
    const spanY = Math.max(1e-6, maxY - minY);

    const toY = (v: number) => padTop + ((maxY - v) / spanY) * innerH;

    const slipPath = routablePoints
      .map((p, idx) => `${idx === 0 ? "M" : "L"} ${toX(p.sizeUsd).toFixed(1)} ${toY(p.rtCost).toFixed(1)}`)
      .join(" ");

    const edgeY = medianReturn !== null ? toY(medianReturn) : null;
    const zeroY = toY(0);
    const sMaxX = sMaxUsd > 0 ? toX(sMaxUsd) : null;
    const userX = toX(userSizeUsd);
    const userY =
      edgeGate?.rtCost !== null && edgeGate?.rtCost !== undefined
        ? toY(edgeGate.rtCost)
        : null;

    return {
      width,
      height,
      padLeft,
      padRight,
      padTop,
      padBottom,
      innerH,
      toX,
      toY,
      slipPath,
      edgeY,
      zeroY,
      sMaxX,
      userX,
      userY,
      minY,
      maxY,
    };
  }, [routablePoints, userSizeUsd, medianReturn, sMaxUsd, edgeGate]);

  return (
    <section className="flex flex-col rounded-lg border border-slate-800/90 bg-[#0b1017] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <Scale className="h-4 w-4 text-emerald-400" />
            <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-100">
              Jupiter V2 Round-Trip Slippage vs. Edge (S_max Cap)
            </h2>
          </div>
          <p className="mt-0.5 text-[11px] text-slate-400">
            2-leg USDC→Token→USDC RT_cost(S) vs. +{activeDelaySec === 300 ? "5m" : `${activeDelaySec}s`} ({horizon}) median edge · {slippageBps} bps
          </p>
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px]">
          <span
            className={`rounded border px-2 py-0.5 font-semibold tabular-nums ${
              sMaxUsd > 0
                ? "border-cyan-400/40 bg-cyan-500/10 text-cyan-300"
                : "border-rose-500/40 bg-rose-500/10 text-rose-300"
            }`}
          >
            S_max: {formatUsd(sMaxUsd)}
          </span>
        </div>
      </div>

      {allUnroutable ? (
        <div className="mt-3 flex items-center gap-3 rounded-lg border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-200">
          <AlertOctagon className="h-5 w-5 shrink-0 text-rose-400" />
          <div>
            <div className="font-mono font-semibold text-rose-300">
              NO_ROUTES_FOUND — Unroutable Pool
            </div>
            <p className="mt-0.5 text-[11px] text-rose-200/80">
              Jupiter Swap V2 could not route a round-trip swap for this mint. S_max is forced to $0 and Edge Gate is BLOCKED.
            </p>
          </div>
        </div>
      ) : (
        <div className="mt-3 rounded border border-slate-800/80 bg-[#0a0f16] p-2">
          {loading && sortedLadder.length === 0 ? (
            <div className="h-[195px] animate-pulse rounded bg-slate-800/50" />
          ) : (
            <svg
              viewBox={`0 0 ${plot.width} ${plot.height}`}
              className="h-[195px] w-full overflow-visible"
              role="img"
              aria-label="Jupiter 2-leg round-trip slippage curve versus delayed median edge"
            >
              {/* Zero line */}
              <line
                x1={plot.padLeft}
                x2={plot.width - plot.padRight}
                y1={plot.zeroY}
                y2={plot.zeroY}
                stroke="#334155"
                strokeWidth="1"
              />
              <text
                x={plot.padLeft - 6}
                y={plot.zeroY + 3}
                textAnchor="end"
                fill="#64748b"
                fontSize="9"
                fontFamily="monospace"
              >
                0.0%
              </text>
              <text
                x={plot.padLeft - 6}
                y={plot.padTop + 4}
                textAnchor="end"
                fill="#64748b"
                fontSize="9"
                fontFamily="monospace"
              >
                {formatPct(plot.maxY)}
              </text>

              {/* Delayed Median Edge Horizontal Reference Line */}
              {plot.edgeY !== null ? (
                <>
                  <line
                    x1={plot.padLeft}
                    x2={plot.width - plot.padRight}
                    y1={plot.edgeY}
                    y2={plot.edgeY}
                    stroke={medianReturn !== null && medianReturn > 0 ? "#10b981" : "#ef4444"}
                    strokeDasharray="6 4"
                    strokeWidth="1.6"
                  />
                  <text
                    x={plot.width - plot.padRight - 4}
                    y={Math.max(plot.padTop + 10, plot.edgeY - 5)}
                    textAnchor="end"
                    fill={medianReturn !== null && medianReturn > 0 ? "#34d399" : "#f87171"}
                    fontSize="9.5"
                    fontWeight="600"
                    fontFamily="monospace"
                  >
                    Median_R: {formatPct(medianReturn)}
                  </text>
                </>
              ) : null}

              {/* S_max Vertical Breakeven Marker */}
              {plot.sMaxX !== null ? (
                <>
                  <line
                    x1={plot.sMaxX}
                    x2={plot.sMaxX}
                    y1={plot.padTop}
                    y2={plot.height - plot.padBottom}
                    stroke="#22d3ee"
                    strokeDasharray="3 3"
                    strokeWidth="1.4"
                  />
                  <text
                    x={Math.min(plot.width - 45, Math.max(plot.padLeft + 30, plot.sMaxX))}
                    y={plot.padTop + 10}
                    textAnchor="middle"
                    fill="#22d3ee"
                    fontSize="9.5"
                    fontWeight="700"
                    fontFamily="monospace"
                  >
                    S_max {formatUsd(sMaxUsd)}
                  </text>
                </>
              ) : null}

              {/* Live Jupiter RT_cost(S) Curve */}
              {plot.slipPath ? (
                <path
                  d={plot.slipPath}
                  fill="none"
                  stroke="#f43f5e"
                  strokeWidth="2.3"
                />
              ) : null}

              {/* Ladder nodes */}
              {routablePoints.map((pt) => {
                const cx = plot.toX(pt.sizeUsd);
                const cy = plot.toY(pt.rtCost);
                return (
                  <g key={pt.sizeUsd}>
                    <circle
                      cx={cx}
                      cy={cy}
                      r="3.6"
                      fill="#f43f5e"
                      stroke="#0a0f16"
                      strokeWidth="1.2"
                    />
                    <text
                      x={cx}
                      y={plot.height - 8}
                      textAnchor="middle"
                      fill="#94a3b8"
                      fontSize="9"
                      fontFamily="monospace"
                    >
                      {formatUsd(pt.sizeUsd)}
                    </text>
                  </g>
                );
              })}

              {/* Active User Position Size Crosshair */}
              {plot.userY !== null ? (
                <g>
                  <line
                    x1={plot.userX}
                    x2={plot.userX}
                    y1={plot.userY}
                    y2={plot.height - plot.padBottom}
                    stroke="#f8fafc"
                    strokeOpacity="0.45"
                    strokeDasharray="2 2"
                  />
                  <circle
                    cx={plot.userX}
                    cy={plot.userY}
                    r="5.5"
                    fill="#f8fafc"
                    stroke="#0ea5e9"
                    strokeWidth="2"
                  />
                </g>
              ) : null}
            </svg>
          )}
        </div>
      )}

      {/* Exact Ladder Readout Table */}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full border-collapse font-mono text-[11px] tabular-nums">
          <thead>
            <tr className="border-b border-slate-800 text-left text-[10px] uppercase text-slate-500">
              <th className="py-1.5 pr-2">Size (USDC)</th>
              <th className="py-1.5 pr-2">RT_cost(S)</th>
              <th className="py-1.5 pr-2">Net_EV(d,H,S)</th>
              <th className="py-1.5 text-right">Route</th>
            </tr>
          </thead>
          <tbody>
            {sortedLadder.map((pt) => {
              const isUserSize = Math.abs(pt.sizeUsd - userSizeUsd) < 0.005;
              const netEv =
                pt.routable && pt.rtCost !== null && medianReturn !== null
                  ? medianReturn - pt.rtCost
                  : null;
              return (
                <tr
                  key={pt.sizeUsd}
                  className={`border-b border-slate-800/50 ${
                    isUserSize ? "bg-cyan-500/10 text-slate-100" : "text-slate-300"
                  }`}
                >
                  <td className="py-1.5 pr-2 font-medium">
                    {formatUsd(pt.sizeUsd)}
                    {isUserSize ? (
                      <span className="ml-1.5 rounded bg-cyan-500/20 px-1 py-0.5 text-[9px] text-cyan-300">
                        YOU
                      </span>
                    ) : null}
                  </td>
                  <td className="py-1.5 pr-2 text-rose-300">
                    {pt.routable && pt.rtCost !== null ? formatPct(pt.rtCost) : "UNROUTABLE"}
                  </td>
                  <td
                    className={`py-1.5 pr-2 font-semibold ${
                      netEv === null
                        ? "text-slate-500"
                        : netEv > 0.005
                          ? "text-emerald-400"
                          : netEv > 0
                            ? "text-amber-300"
                            : "text-rose-400"
                    }`}
                  >
                    {netEv !== null ? `${netEv >= 0 ? "+" : ""}${(netEv * 100).toFixed(2)}%` : "—"}
                  </td>
                  <td className="py-1.5 text-right text-[10px]">
                    {pt.routable ? (
                      <span className="text-emerald-400">2-Leg OK</span>
                    ) : (
                      <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-rose-300">
                        {pt.errorCode ?? "NO_ROUTES_FOUND"}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mandatory CoinGecko Attribution inside chart card */}
      <div className="mt-2.5 flex items-center justify-between border-t border-slate-800/70 pt-2 text-[11px] text-slate-400">
        <span>2-leg Jupiter V2 RT slippage vs. CoinGecko delayed edge</span>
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
