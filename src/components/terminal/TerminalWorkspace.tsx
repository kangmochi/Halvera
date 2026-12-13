"use client";

import dynamic from "next/dynamic";
import {
  AlertTriangle,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldAlert,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { AmbientBackdrop } from "@/components/chrome/AmbientBackdrop";
import { useHalveraWorkbench } from "@/lib/client/useHalveraWorkbench";
import {
  COINGECKO_ATTRIBUTION_TEXT,
  COINGECKO_ATTRIBUTION_URL,
  HALVERA_DISCLAIMER,
  normalizeSolanaMint,
  USDC_MINT,
} from "@/lib/presets";
import { isValidSolanaAddress } from "@/lib/security/address";
import { TerminalBlotter } from "./TerminalBlotter";
import { TerminalSwapTicket } from "./TerminalSwapTicket";

const TerminalCharts = dynamic(
  () => import("./TerminalCharts").then((mod) => mod.TerminalCharts),
  {
    ssr: false,
    loading: () => (
      <div className="glass h-[440px] animate-pulse" />
    ),
  }
);

function formatUsdCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
  return `$${value.toFixed(2)}`;
}

function formatPriceUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value >= 1) return `$${value.toFixed(4)}`;
  if (value >= 0.01) return `$${value.toFixed(5)}`;
  if (value > 0 && value < 1e-5) return `$${value.toExponential(3)}`;
  return `$${value.toFixed(7)}`;
}

function authLabel(val: boolean | null | undefined): "ACTIVE" | "UNKNOWN" | "REVOKED" {
  if (val === true) return "ACTIVE";
  if (val === false) return "REVOKED";
  return "UNKNOWN";
}

export function TerminalWorkspace() {
  const searchParams = useSearchParams();
  const initialMint = useMemo(() => {
    const param = searchParams.get("mint")?.trim() ?? "";
    return isValidSolanaAddress(param) && normalizeSolanaMint(param) !== USDC_MINT
      ? param
      : undefined;
  }, [searchParams]);

  const {
    activeMint,
    mintInput,
    mintInputError,
    userSizeUsd,
    activeDelaySec,
    horizon,
    slippageBps,
    audit,
    quoteCurve,
    auditLoading,
    quoteLoading,
    errorMsg,
    activeCurve,
    edgeGate,
    tokenSymbol,
    setMintInput,
    setUserSizeUsd,
    setActiveDelaySec,
    setHorizon,
    setSlippageBps,
    submitMint,
    requote,
    refresh,
  } = useHalveraWorkbench({ initialMint });

  function handleSubmitMint(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = mintInput.trim();
    if (submitMint(cleaned) && typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("mint", cleaned);
      window.history.replaceState(
        null,
        "",
        `${url.pathname}?${url.searchParams.toString()}`
      );
    }
  }

  function handleQuickSelectSize(sz: number) {
    setUserSizeUsd(sz);
    const hasExact = quoteCurve?.ladder.some(
      (pt) => Math.abs(pt.sizeUsd - sz) < 0.005
    );
    if (quoteCurve && !hasExact) {
      requote(sz);
    }
  }

  const mintAuth = authLabel(audit?.token.mintAuthorityActive);
  const freezeAuth = authLabel(audit?.token.freezeAuthorityActive);
  const hasAuthWarning = mintAuth !== "REVOKED" || freezeAuth !== "REVOKED";
  const top10Pct = audit?.risk.top10HolderPct ?? null;
  const lpDrainDetected = audit?.risk.recentLpDrainDetected ?? false;

  const telemetryMeta = [
    audit ? `${audit.meta.coingeckoCalls} CG · ${Math.round(audit.meta.durationMs)}ms` : "Auditing…",
    quoteCurve ? `${quoteCurve.meta.jupiterCalls} Jup V2` : "Quoting…",
    "Instant <1ms delay/horizon recompute",
  ].join(" · ");

  return (
    <div className="relative min-h-screen overflow-x-clip bg-[#09090b] text-white/75">
      <AmbientBackdrop />

      {/* ── Slim Monochrome Command Bar (Any Solana Mainnet Mint) ─────── */}
      <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#09090b]/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-5 py-3">
          {/* Brand */}
          <Link
            href="/"
            className="flex shrink-0 items-center gap-2.5 font-mono text-[12px] tracking-[0.22em] text-white/95"
          >
            <img
              src="/brand/halvera-icon-night.svg"
              alt="Halvera"
              width={22}
              height={22}
              className="h-5.5 w-5.5 shrink-0"
            />
            <span>HALVERA</span>
          </Link>

          {/* Prominent Center Search Bar — Audit Any Solana Mainnet Token */}
          <form
            onSubmit={handleSubmitMint}
            className="flex min-w-[280px] flex-1 max-w-[600px] items-center gap-2"
          >
            <div className="glass glass-edge flex min-w-0 flex-1 items-center gap-2 !rounded-full p-[4px] pl-4">
              <Search className="h-3.5 w-3.5 shrink-0 text-white/45" />
              <input
                type="text"
                value={mintInput}
                onChange={(e) => setMintInput(e.target.value)}
                placeholder="Paste any Solana mainnet mint (base58)…"
                aria-label="Paste any Solana mainnet token mint address"
                className="min-w-0 flex-1 bg-transparent font-mono text-[12px] text-white/95 placeholder:text-white/40 focus:outline-none"
              />
              <button
                type="submit"
                className="btn-solid shrink-0 !px-4 !py-1.5 !text-[11px]"
              >
                Audit
              </button>
            </div>
            <button
              type="button"
              title="Refresh audit and Jupiter quotes"
              aria-label="Refresh audit and Jupiter quotes"
              onClick={refresh}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/[0.12] bg-white/[0.03] text-white/60 transition-colors hover:border-white/35 hover:text-white"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${auditLoading || quoteLoading ? "animate-spin" : ""}`}
              />
            </button>
          </form>

          {/* CoinGecko Attribution */}
          <a
            href={COINGECKO_ATTRIBUTION_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="hidden shrink-0 items-center gap-1 rounded-full border border-white/[0.12] bg-white/[0.04] px-3.5 py-1.5 font-mono text-[11px] text-white/80 transition-colors hover:border-white/30 hover:text-white lg:inline-flex"
          >
            <span>{COINGECKO_ATTRIBUTION_TEXT}</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>

        {mintInputError ? (
          <div className="border-t border-white/15 bg-white/[0.05] px-5 py-1.5 text-center font-mono text-[11px] text-white/85">
            {mintInputError}
          </div>
        ) : null}
      </header>

      <main className="relative z-[2] mx-auto max-w-[1440px] px-5 pt-5 pb-14">
        {errorMsg ? (
          <div className="mb-4 rounded-[14px] border border-dashed border-white/30 bg-white/[0.04] px-4 py-3 font-mono text-xs text-white/85">
            {errorMsg}
          </div>
        ) : null}

        {/* ── Single-Line Token Health Strip (Replaces 6 Heavy Cards!) ───── */}
        <section
          aria-label="Token identity and on-chain risk summary"
          className="mb-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-white/[0.09] pb-4"
        >
          {/* Identity & Spot */}
          <div className="flex flex-wrap items-baseline gap-3">
            <h1 className="font-editorial text-[30px] leading-none text-white/95">
              ${tokenSymbol}
            </h1>
            <span className="font-mono text-[15px] text-white/90 tabular-nums">
              {auditLoading && !audit ? "…" : formatPriceUsd(audit?.primaryPool?.tokenPriceUsd)}
            </span>
            <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/40">
              {audit?.primaryPool?.dex ? audit.primaryPool.dex : "SOLANA"} · LP{" "}
              {formatUsdCompact(audit?.primaryPool?.reserveInUsd)}
            </span>
          </div>

          {/* Inline Risk Telemetry Tokens */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 font-mono text-[11px] tabular-nums text-white/60">
            <span>
              GT{" "}
              <strong className="text-white/90">
                {audit?.token.gtScore !== null && audit?.token.gtScore !== undefined
                  ? audit.token.gtScore.toFixed(1)
                  : "N/A"}
              </strong>
            </span>

            <span className="text-white/15">·</span>

            <span
              className={`inline-flex items-center gap-1.5 ${
                hasAuthWarning
                  ? "rounded-full border border-dashed border-white/35 bg-white/[0.06] px-2.5 py-0.5 text-white"
                  : "text-white/75"
              }`}
            >
              {hasAuthWarning ? (
                <ShieldAlert className="h-3 w-3" />
              ) : null}
              <span>MINT: {mintAuth}</span>
              <span className="text-white/30">/</span>
              <span>FRZ: {freezeAuth}</span>
            </span>

            <span className="text-white/15">·</span>

            <span>
              TOP-10{" "}
              <strong className={top10Pct !== null && top10Pct > 50 ? "text-white underline decoration-dashed underline-offset-4" : "text-white/85"}>
                {top10Pct !== null ? `${top10Pct.toFixed(1)}%` : "N/A"}
              </strong>
            </span>

            <span className="text-white/15">·</span>

            <span className={lpDrainDetected ? "inline-flex items-center gap-1 text-white" : ""}>
              {lpDrainDetected ? <AlertTriangle className="h-3 w-3" /> : null}
              LP:{" "}
              {!audit
                ? "…"
                : !audit.liquidityEvents.supported
                  ? "Not tracked on DEX"
                  : audit.liquidityEvents.truncated
                    ? "Partial (truncated)"
                    : audit.risk.lpDrainPct !== null && audit.risk.lpDrainPct !== undefined
                      ? `-${audit.risk.lpDrainPct.toFixed(1)}%`
                      : "Clean"}
            </span>

            <span className="text-white/15">·</span>

            <span>
              BOTS EXCLUDED:{" "}
              <strong className="text-white/85">
                {audit
                  ? `${audit.traderAudit.excludedBotCount}/${audit.traderAudit.totalTopTradersScanned}`
                  : "—"}
              </strong>
            </span>
          </div>
        </section>

        {/* ── Clean 2-Column Workspace (Only 3 Main Glass Surfaces!) ─────── */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left 8 Cols: Unified Analytics Surface + Unified Proof Blotter */}
          <div className="space-y-5 lg:col-span-8">
            <TerminalCharts
              curve={activeCurve}
              ohlcvBackdrop={audit?.ohlcvBackdrop ?? []}
              ladder={quoteCurve?.ladder ?? []}
              edgeGate={edgeGate}
              userSizeUsd={userSizeUsd}
              activeDelaySec={activeDelaySec}
              onSelectDelay={setActiveDelaySec}
              horizon={horizon}
              onSelectHorizon={setHorizon}
              slippageBps={slippageBps}
              anchorMode={audit?.anchorMode ?? "none"}
              anchorModeNote={audit?.anchorModeNote ?? null}
              tokenSymbol={tokenSymbol}
              auditLoading={auditLoading || !audit}
              quoteLoading={quoteLoading || !quoteCurve}
              telemetryMeta={telemetryMeta}
            />

            <TerminalBlotter
              curve={activeCurve}
              activeDelaySec={activeDelaySec}
              excludedBots={audit?.traderAudit.excludedBots ?? []}
              evaluatedTraders={audit?.traderAudit.evaluatedTraders ?? []}
              excludedAnomalousCount={audit?.traderAudit.excludedAnomalousCount ?? 0}
            />
          </div>

          {/* Right 4 Cols: Sticky Unified Edge Gate & Swap Ticket */}
          <div className="lg:col-span-4">
            <div className="lg:sticky lg:top-20">
              <TerminalSwapTicket
                mint={activeMint}
                tokenSymbol={tokenSymbol}
                userSizeUsd={userSizeUsd}
                onChangeSizeUsd={setUserSizeUsd}
                onQuickSelectSize={handleQuickSelectSize}
                onRequote={() => requote()}
                activeDelaySec={activeDelaySec}
                horizon={horizon}
                slippageBps={slippageBps}
                onChangeSlippageBps={setSlippageBps}
                edgeGate={edgeGate}
                loading={
                  auditLoading ||
                  quoteLoading ||
                  (!errorMsg && (!audit || !quoteCurve))
                }
              />
            </div>
          </div>
        </div>
      </main>

      {/* ── Mandatory Attribution & Disclaimer Footer ───────────────────── */}
      <footer className="relative z-[2] border-t border-white/[0.08] px-5 py-6">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
            <img
              src="/brand/halvera-logo-night.svg"
              alt="Halvera"
              width={106}
              height={24}
              className="h-5 w-auto shrink-0 opacity-85"
            />
            <p className="max-w-4xl text-[11.5px] leading-relaxed text-white/45">
              {HALVERA_DISCLAIMER}
            </p>
          </div>

          <a
            href={COINGECKO_ATTRIBUTION_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/[0.14] bg-white/[0.04] px-3.5 py-1.5 font-mono text-[11px] text-white/85 transition-colors hover:border-white/35 hover:text-white"
          >
            <span>{COINGECKO_ATTRIBUTION_TEXT}</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </footer>
    </div>
  );
}
