"use client";

import dynamic from "next/dynamic";
import {
  ExternalLink,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { evaluateEdgeGate } from "@/lib/math/sizing";
import {
  COINGECKO_ATTRIBUTION_TEXT,
  COINGECKO_ATTRIBUTION_URL,
  findPresetByMint,
  HALVERA_DISCLAIMER,
  HOLD_HORIZONS,
  normalizeSolanaMint,
  TOKEN_PRESETS,
  type ExecutableDelaySec,
  type HoldHorizon,
} from "@/lib/presets";
import { isValidSolanaAddress } from "@/lib/security/schemas";
import type { AuditResponse } from "@/lib/services/audit-service";
import type { QuoteCurveResponse } from "@/lib/services/quote-service";
import { CitationTable } from "./CitationTable";
import { RiskStrip } from "./RiskStrip";
import { SwapGatePanel } from "./SwapGatePanel";

const DecayChart = dynamic(
  () => import("./DecayChart").then((mod) => mod.DecayChart),
  {
    ssr: false,
    loading: () => (
      <div className="h-[460px] animate-pulse rounded-lg border border-slate-800 bg-[#0b1017]" />
    ),
  }
);

const SizingCurve = dynamic(
  () => import("./SizingCurve").then((mod) => mod.SizingCurve),
  {
    ssr: false,
    loading: () => (
      <div className="h-[420px] animate-pulse rounded-lg border border-slate-800 bg-[#0b1017]" />
    ),
  }
);

const EXECUTABLE_DELAYS: readonly ExecutableDelaySec[] = [5, 15, 60, 300];
const SLIPPAGE_OPTIONS = [50, 100, 200, 300] as const;
const QUICK_SIZES_USD = [2, 250, 1_000, 5_000, 15_000, 50_000] as const;

function formatSignedPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  const pct = val * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`;
}

export function Workbench() {
  const [activeMint, setActiveMint] = useState<string>(TOKEN_PRESETS[0]!.mint);
  const [mintInput, setMintInput] = useState<string>(TOKEN_PRESETS[0]!.mint);
  const [mintInputError, setMintInputError] = useState<string | null>(null);

  const [userSizeUsd, setUserSizeUsd] = useState<number>(1_000);
  const [activeDelaySec, setActiveDelaySec] = useState<ExecutableDelaySec>(15);
  const [horizon, setHorizon] = useState<HoldHorizon>("1h");
  const [slippageBps, setSlippageBps] = useState<number>(50);

  const [audit, setAudit] = useState<AuditResponse | null>(null);
  const [quoteCurve, setQuoteCurve] = useState<QuoteCurveResponse | null>(null);
  const [auditLoading, setAuditLoading] = useState<boolean>(true);
  const [quoteLoading, setQuoteLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const auditAbortRef = useRef<AbortController | null>(null);
  const quoteAbortRef = useRef<AbortController | null>(null);
  const userSizeUsdRef = useRef<number>(userSizeUsd);
  const lastAutoQuotedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    userSizeUsdRef.current = userSizeUsd;
  }, [userSizeUsd]);

  const fetchAudit = useCallback(async (mint: string, initialHorizon: HoldHorizon) => {
    auditAbortRef.current?.abort();
    const controller = new AbortController();
    auditAbortRef.current = controller;
    setAuditLoading(true);
    setErrorMsg(null);

    try {
      const res = await fetch(
        `/api/audit?mint=${encodeURIComponent(mint)}&horizon=${initialHorizon}`,
        { signal: controller.signal }
      );
      const json = (await res.json()) as AuditResponse & { error?: string };
      if (!res.ok) {
        throw new Error(json.error ?? `Audit request failed (HTTP ${res.status})`);
      }
      setAudit(json);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setErrorMsg(err instanceof Error ? err.message : "Failed to load CoinGecko audit.");
    } finally {
      if (!controller.signal.aborted) {
        setAuditLoading(false);
      }
    }
  }, []);

  const fetchQuoteCurve = useCallback(
    async (mint: string, sizeUsd: number, bps: number) => {
      quoteAbortRef.current?.abort();
      const controller = new AbortController();
      quoteAbortRef.current = controller;
      setQuoteLoading(true);

      try {
        const res = await fetch(
          `/api/quote-curve?mint=${encodeURIComponent(mint)}&userSizeUsd=${encodeURIComponent(
            String(sizeUsd)
          )}&slippageBps=${bps}`,
          { signal: controller.signal }
        );
        const json = (await res.json()) as QuoteCurveResponse & { error?: string };
        if (!res.ok) {
          throw new Error(json.error ?? `Quote curve failed (HTTP ${res.status})`);
        }
        setQuoteCurve(json);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setErrorMsg((prev) =>
          prev ?? (err instanceof Error ? err.message : "Failed to load Jupiter quotes.")
        );
      } finally {
        if (!controller.signal.aborted) {
          setQuoteLoading(false);
        }
      }
    },
    []
  );

  // Fetch audit & quote curve in parallel when mint or slippage changes (zero waterfall!)
  useEffect(() => {
    void fetchAudit(activeMint, "1h");
  }, [activeMint, fetchAudit]);

  useEffect(() => {
    lastAutoQuotedKeyRef.current = null;
    void fetchQuoteCurve(activeMint, userSizeUsdRef.current, slippageBps);
  }, [activeMint, slippageBps, fetchQuoteCurve]);

  function handleSelectPreset(mint: string) {
    setMintInput(mint);
    setMintInputError(null);
    setActiveMint(mint);
  }

  function handleSubmitMint(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = mintInput.trim();
    if (!isValidSolanaAddress(cleaned)) {
      setMintInputError("Invalid Solana base58 mint address (32–44 chars, no 0/O/I/l).");
      return;
    }
    setMintInputError(null);
    setActiveMint(cleaned);
  }

  // Strictly match audit & quoteCurve to activeMint + slippageBps so cross-token
  // async races or upstream errors can never evaluate Token A's edge for Token B.
  const normalizedActiveMint = useMemo(
    () => normalizeSolanaMint(activeMint),
    [activeMint]
  );

  const matchedAudit = useMemo(() => {
    if (!audit) return null;
    return normalizeSolanaMint(audit.mint) === normalizedActiveMint ? audit : null;
  }, [audit, normalizedActiveMint]);

  const matchedQuoteCurve = useMemo(() => {
    if (!quoteCurve) return null;
    return normalizeSolanaMint(quoteCurve.mint) === normalizedActiveMint &&
      quoteCurve.slippageBps === slippageBps
      ? quoteCurve
      : null;
  }, [quoteCurve, normalizedActiveMint, slippageBps]);

  // Auto-quote out-of-ladder sizes (e.g. $1-$2 dust swaps or >$50k) with 350ms debounce
  // so client Edge Gate stays consistent with server /api/swap/order without extra calls inside [$250..$50k].
  useEffect(() => {
    if (!matchedQuoteCurve || quoteLoading) return;
    const ladder = matchedQuoteCurve.ladder;
    if (ladder.length === 0) return;

    const rounded = Math.round(userSizeUsd * 100) / 100;
    const hasExact = ladder.some((pt) => Math.abs(pt.sizeUsd - rounded) < 0.005);
    if (hasExact) return;

    const sizes = ladder.map((pt) => pt.sizeUsd);
    const minLadder = Math.min(...sizes);
    const maxLadder = Math.max(...sizes);
    if (rounded >= minLadder && rounded <= maxLadder) return;

    const autoKey = `${normalizedActiveMint}:${rounded}:${slippageBps}`;
    if (lastAutoQuotedKeyRef.current === autoKey) return;

    const timer = window.setTimeout(() => {
      lastAutoQuotedKeyRef.current = autoKey;
      void fetchQuoteCurve(activeMint, rounded, slippageBps);
    }, 350);

    return () => window.clearTimeout(timer);
  }, [
    activeMint,
    normalizedActiveMint,
    userSizeUsd,
    slippageBps,
    matchedQuoteCurve,
    quoteLoading,
    fetchQuoteCurve,
  ]);

  // Instant <1ms client recomputation when toggling delay, horizon, or sliding position size!
  const activeCurve = useMemo(() => {
    if (!matchedAudit) return null;
    return matchedAudit.curvesByHorizon[horizon] ?? matchedAudit.activeCurve;
  }, [matchedAudit, horizon]);

  const activeDelayBucket = useMemo(() => {
    if (!activeCurve) return null;
    return activeCurve.buckets.find((b) => b.delaySec === activeDelaySec) ?? null;
  }, [activeCurve, activeDelaySec]);

  const edgeGate = useMemo(() => {
    if (!activeCurve || !matchedQuoteCurve) return null;
    return evaluateEdgeGate({
      medianReturn: activeDelayBucket?.medianReturn ?? null,
      sampleSize: activeDelayBucket?.sampleSize ?? 0,
      userSizeUsd,
      ladder: matchedQuoteCurve.ladder,
      risk: matchedAudit?.risk,
    });
  }, [activeCurve, activeDelayBucket, matchedQuoteCurve, userSizeUsd, matchedAudit?.risk]);

  const tokenSymbol = (
    matchedAudit?.token.symbol ??
    findPresetByMint(normalizedActiveMint)?.symbol ??
    normalizedActiveMint.slice(0, 6)
  ).toUpperCase();

  return (
    <div className="min-h-screen bg-[#06090e] text-slate-200">
      {/* Top Single-Screen Quant Command Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#06090e]/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1520px] flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2.5">
              <img
                src="/brand/halvera-icon-night.svg"
                alt="halvera"
                width={32}
                height={32}
                className="h-8 w-8 shrink-0"
              />
              <div>
                <h1 className="text-base font-semibold tracking-tight text-white leading-tight">
                  halvera
                </h1>
                <p className="text-[10px] text-slate-400">
                  Execution-Delay Alpha-Decay Workbench · Solana Mainnet
                </p>
              </div>
            </div>

            {/* Verified Post-Sept-2023 Mainnet Preset Pills */}
            <nav aria-label="Verified Solana presets" className="flex flex-wrap items-center gap-1.5">
              {TOKEN_PRESETS.map((preset) => {
                const selected = activeMint === preset.mint;
                return (
                  <button
                    key={preset.mint}
                    type="button"
                    onClick={() => handleSelectPreset(preset.mint)}
                    className={`rounded border px-2.5 py-1 font-mono text-xs font-semibold transition ${
                      selected
                        ? "border-cyan-400 bg-cyan-500/20 text-cyan-200"
                        : "border-slate-800 bg-[#0d131c] text-slate-300 hover:border-slate-700 hover:text-white"
                    }`}
                  >
                    ${preset.symbol}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Custom Base58 Mint Search + Live Telemetry */}
          <div className="flex flex-wrap items-center gap-2">
            <form onSubmit={handleSubmitMint} className="flex items-center gap-1.5">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={mintInput}
                  onChange={(e) => {
                    setMintInput(e.target.value);
                    if (mintInputError) setMintInputError(null);
                  }}
                  placeholder="Paste Solana base58 mint…"
                  aria-label="Solana token mint address"
                  className="w-64 rounded border border-slate-800 bg-[#0d131c] py-1.5 pr-2 pl-8 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none sm:w-80"
                />
              </div>
              <button
                type="submit"
                className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 font-mono text-xs font-medium text-slate-100 hover:bg-slate-700"
              >
                Audit
              </button>
              <button
                type="button"
                title="Refresh live audit and Jupiter quote curve"
                onClick={() => {
                  void fetchAudit(activeMint, horizon);
                  void fetchQuoteCurve(activeMint, userSizeUsd, slippageBps);
                }}
                className="rounded border border-slate-800 bg-[#0d131c] p-1.5 text-slate-400 hover:border-slate-700 hover:text-cyan-300"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${auditLoading || quoteLoading ? "animate-spin" : ""}`}
                />
              </button>
            </form>

            <a
              href={COINGECKO_ATTRIBUTION_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 xl:inline-flex"
            >
              <span>{COINGECKO_ATTRIBUTION_TEXT}</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
        {mintInputError ? (
          <div className="border-t border-rose-500/30 bg-rose-500/10 px-4 py-1 text-center font-mono text-[11px] text-rose-300">
            {mintInputError}
          </div>
        ) : null}
      </header>

      <main className="mx-auto max-w-[1520px] space-y-3 px-4 py-3">
        {errorMsg ? (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 font-mono text-xs text-rose-200">
            {errorMsg}
          </div>
        ) : null}

        {/* Risk Telemetry Strip */}
        <RiskStrip audit={matchedAudit} loading={auditLoading || !matchedAudit} />

        {/* Interactive Size / Delay / Horizon / Slippage Parameter Cockpit */}
        <section
          aria-label="Position sizing and execution delay parameters"
          className="grid grid-cols-1 gap-3 rounded-lg border border-slate-800/90 bg-[#0b1017] p-3.5 lg:grid-cols-12"
        >
          {/* Position Size Slider + Direct USD Input */}
          <div className="lg:col-span-5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="position-size-slider"
                className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-cyan-400" />
                Position Size (USDC)
              </label>
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-xs text-slate-400">$</span>
                <input
                  type="number"
                  min={1}
                  max={100_000}
                  step={1}
                  value={userSizeUsd}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n) && n >= 1 && n <= 100_000) {
                      setUserSizeUsd(n);
                    }
                  }}
                  aria-label="Exact position size in USD"
                  className="w-24 rounded border border-slate-700 bg-[#070a0f] px-2 py-0.5 text-right font-mono text-xs font-semibold text-cyan-200 tabular-nums focus:border-cyan-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void fetchQuoteCurve(activeMint, userSizeUsd, slippageBps)}
                  className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200"
                >
                  Re-quote
                </button>
              </div>
            </div>

            <input
              id="position-size-slider"
              type="range"
              min={10}
              max={50_000}
              step={10}
              value={Math.min(50_000, Math.max(10, userSizeUsd))}
              onChange={(e) => setUserSizeUsd(Number(e.target.value))}
              className="mt-2.5 h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-800 accent-cyan-400"
            />

            <div className="mt-2 flex flex-wrap gap-1.5">
              {QUICK_SIZES_USD.map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => {
                    setUserSizeUsd(sz);
                    const hasExact = matchedQuoteCurve?.ladder.some(
                      (pt) => Math.abs(pt.sizeUsd - sz) < 0.005
                    );
                    if (matchedQuoteCurve && !hasExact) {
                      lastAutoQuotedKeyRef.current = `${normalizedActiveMint}:${sz}:${slippageBps}`;
                      void fetchQuoteCurve(activeMint, sz, slippageBps);
                    }
                  }}
                  className={`rounded border px-2 py-0.5 font-mono text-[10px] tabular-nums transition ${
                    userSizeUsd === sz
                      ? "border-cyan-400/70 bg-cyan-500/20 text-cyan-200"
                      : "border-slate-800 bg-[#0f1621] text-slate-400 hover:text-slate-200"
                  }`}
                >
                  ${sz.toLocaleString("en-US")}
                </button>
              ))}
            </div>
          </div>

          {/* Execution Delay Toggle */}
          <div className="lg:col-span-3">
            <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
              Execution Delay (d)
            </div>
            <div className="mt-2 grid grid-cols-4 gap-1.5">
              {EXECUTABLE_DELAYS.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setActiveDelaySec(d)}
                  className={`rounded border py-1.5 font-mono text-xs font-semibold transition ${
                    activeDelaySec === d
                      ? "border-cyan-400 bg-cyan-500/20 text-cyan-200"
                      : "border-slate-800 bg-[#0f1621] text-slate-400 hover:border-slate-700 hover:text-slate-200"
                  }`}
                >
                  {d === 300 ? "+5m" : `+${d}s`}
                </button>
              ))}
            </div>
            <p className="mt-1.5 flex items-center gap-1 font-mono text-[10px] text-slate-500">
              <Zap className="h-3 w-3 text-cyan-400" />
              Instant &lt;1ms recompute · 0 extra API calls
            </p>
          </div>

          {/* Hold Horizon Toggle */}
          <div className="lg:col-span-2">
            <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
              Hold Horizon (H)
            </div>
            <div className="mt-2 grid grid-cols-3 gap-1.5">
              {HOLD_HORIZONS.map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => setHorizon(h)}
                  className={`rounded border py-1.5 font-mono text-xs font-semibold transition ${
                    horizon === h
                      ? "border-emerald-400 bg-emerald-500/20 text-emerald-200"
                      : "border-slate-800 bg-[#0f1621] text-slate-400 hover:border-slate-700 hover:text-slate-200"
                  }`}
                >
                  {h}
                </button>
              ))}
            </div>
            <p className="mt-1.5 font-mono text-[10px] text-slate-500">
              Unelapsed marked &quot;Open&quot;
            </p>
          </div>

          {/* Slippage Tolerance Toggle */}
          <div className="lg:col-span-2">
            <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
              Slippage Cap
            </div>
            <div className="mt-2 grid grid-cols-4 gap-1">
              {SLIPPAGE_OPTIONS.map((bps) => (
                <button
                  key={bps}
                  type="button"
                  onClick={() => setSlippageBps(bps)}
                  className={`rounded border py-1.5 font-mono text-[11px] font-semibold transition ${
                    slippageBps === bps
                      ? "border-cyan-400 bg-cyan-500/20 text-cyan-200"
                      : "border-slate-800 bg-[#0f1621] text-slate-400 hover:border-slate-700 hover:text-slate-200"
                  }`}
                >
                  {bps}
                </button>
              ))}
            </div>
            <p className="mt-1.5 font-mono text-[10px] text-slate-500">
              Bounded [10–500 bps]
            </p>
          </div>
        </section>

        {/* 4 Quant Headline KPI Cards */}
        <section
          aria-label="Key quantitative outputs"
          className="grid grid-cols-2 gap-2.5 lg:grid-cols-4"
        >
          <div className="rounded-lg border border-slate-800/90 bg-[#0b1017] px-3.5 py-2.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
              Delayed Median Edge (+{activeDelaySec === 300 ? "5m" : `${activeDelaySec}s`} · {horizon})
            </div>
            <div className="mt-1 flex items-baseline justify-between font-mono">
              <span
                className={`text-lg font-bold tabular-nums ${
                  (activeDelayBucket?.medianReturn ?? 0) > 0
                    ? "text-emerald-400"
                    : "text-rose-400"
                }`}
              >
                {formatSignedPct(activeDelayBucket?.medianReturn)}
              </span>
              <span className="text-[10px] text-slate-500">
                n={activeDelayBucket?.sampleSize ?? 0}
                {activeDelayBucket?.lowSample ? " (LOW SAMPLE)" : ""}
              </span>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800/90 bg-[#0b1017] px-3.5 py-2.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
              Jupiter 2-Leg RT Slippage (${userSizeUsd.toLocaleString("en-US")})
            </div>
            <div className="mt-1 flex items-baseline justify-between font-mono">
              <span className="text-lg font-bold text-rose-300 tabular-nums">
                {edgeGate?.rtCost !== null && edgeGate?.rtCost !== undefined
                  ? `${(edgeGate.rtCost * 100).toFixed(2)}%`
                  : "UNROUTABLE"}
              </span>
              <span className="text-[10px] text-slate-500">
                {matchedQuoteCurve ? `${matchedQuoteCurve.meta.jupiterCalls} Jup calls` : "Quoting…"}
              </span>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800/90 bg-[#0b1017] px-3.5 py-2.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
              Max Profitable Size (S_max)
            </div>
            <div className="mt-1 flex items-baseline justify-between font-mono">
              <span className="text-lg font-bold text-cyan-300 tabular-nums">
                ${Math.floor(edgeGate?.sMaxUsd ?? 0).toLocaleString("en-US")}
              </span>
              <span className="text-[10px] text-slate-500">Net_EV(S_max) = 0%</span>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800/90 bg-[#0b1017] px-3.5 py-2.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
              Net Expected Value (Net_EV)
            </div>
            <div className="mt-1 flex items-baseline justify-between font-mono">
              <span
                className={`text-lg font-bold tabular-nums ${
                  edgeGate?.state === "OPEN"
                    ? "text-emerald-400"
                    : edgeGate?.state === "WARN"
                      ? "text-amber-300"
                      : "text-rose-400"
                }`}
              >
                {formatSignedPct(edgeGate?.netEv)}
              </span>
              <span className="text-[10px] text-slate-500">
                {matchedAudit ? `${matchedAudit.meta.coingeckoCalls} CG · ${Math.round(matchedAudit.meta.durationMs)}ms` : "Auditing…"}
              </span>
            </div>
          </div>
        </section>

        {/* Main 12-Column Workbench Cockpit */}
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-12">
          {/* Left 8 Columns: Decay Curve + Sizing Curve + Citation Drawer */}
          <div className="space-y-3 xl:col-span-8">
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <DecayChart
                curve={activeCurve}
                ohlcvBackdrop={matchedAudit?.ohlcvBackdrop ?? []}
                activeDelaySec={activeDelaySec}
                onSelectDelay={setActiveDelaySec}
                anchorMode={matchedAudit?.anchorMode ?? "none"}
                anchorModeNote={matchedAudit?.anchorModeNote ?? null}
                tokenSymbol={tokenSymbol}
                loading={auditLoading || !matchedAudit}
              />

              <SizingCurve
                ladder={matchedQuoteCurve?.ladder ?? []}
                edgeGate={edgeGate}
                userSizeUsd={userSizeUsd}
                activeDelaySec={activeDelaySec}
                horizon={horizon}
                slippageBps={slippageBps}
                loading={quoteLoading || !matchedQuoteCurve}
              />
            </div>

            <CitationTable
              curve={activeCurve}
              activeDelaySec={activeDelaySec}
              excludedBots={matchedAudit?.traderAudit.excludedBots ?? []}
              evaluatedTraders={matchedAudit?.traderAudit.evaluatedTraders ?? []}
              excludedAnomalousCount={matchedAudit?.traderAudit.excludedAnomalousCount ?? 0}
            />
          </div>

          {/* Right 4 Columns: Edge Gate & Jupiter Swap V2 Terminal */}
          <div className="xl:col-span-4">
            <div className="xl:sticky xl:top-16">
              <SwapGatePanel
                mint={activeMint}
                tokenSymbol={tokenSymbol}
                userSizeUsd={userSizeUsd}
                activeDelaySec={activeDelaySec}
                horizon={horizon}
                slippageBps={slippageBps}
                edgeGate={edgeGate}
                loading={
                  auditLoading ||
                  quoteLoading ||
                  (!errorMsg && (!matchedAudit || !matchedQuoteCurve))
                }
              />
            </div>
          </div>
        </div>
      </main>

      {/* Mandatory Global CoinGecko Attribution & KIT.md Section 5 Disclaimer Footer */}
      <footer className="mt-6 border-t border-slate-800/90 bg-[#05080d] px-4 py-4">
        <div className="mx-auto flex max-w-[1520px] flex-col gap-2 text-xs text-slate-400 md:flex-row md:items-center md:justify-between">
          <p className="max-w-4xl leading-relaxed text-[11px] text-slate-400">
            {HALVERA_DISCLAIMER}
          </p>
          <a
            href={COINGECKO_ATTRIBUTION_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-1.5 rounded border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 font-mono text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
          >
            <span>{COINGECKO_ATTRIBUTION_TEXT}</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </footer>
    </div>
  );
}
