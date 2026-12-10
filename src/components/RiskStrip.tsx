"use client";

import {
  AlertTriangle,
  CheckCircle2,
  Droplets,
  ExternalLink,
  ShieldAlert,
  ShieldCheck,
  Users,
} from "lucide-react";
import {
  COINGECKO_ATTRIBUTION_TEXT,
  COINGECKO_ATTRIBUTION_URL,
} from "@/lib/presets";
import type { AuditResponse } from "@/lib/services/audit-service";

interface RiskStripProps {
  readonly audit: AuditResponse | null;
  readonly loading: boolean;
}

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

export function RiskStrip({ audit, loading }: RiskStripProps) {
  if (loading && !audit) {
    return (
      <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-800/90 bg-[#0b1017] p-3 md:grid-cols-6">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div key={idx} className="h-11 animate-pulse rounded bg-slate-800/60" />
        ))}
      </div>
    );
  }

  if (!audit) return null;

  const { token, primaryPool, risk, liquidityEvents, traderAudit } = audit;
  const top10Pct = risk.top10HolderPct;
  const top10High = top10Pct !== null && top10Pct !== undefined && top10Pct > 50;

  return (
    <section
      aria-label="On-chain token risk telemetry"
      className="grid grid-cols-2 gap-2 rounded-lg border border-slate-800/90 bg-[#0b1017] p-3 text-xs sm:grid-cols-3 lg:grid-cols-6"
    >
      {/* Token & Primary Pool */}
      <div className="flex flex-col justify-between rounded border border-slate-800/70 bg-[#0f1621] px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[11px] font-semibold text-slate-100">
            ${token.symbol}
          </span>
          <span className="font-mono text-[11px] text-cyan-300 tabular-nums">
            {formatPriceUsd(primaryPool?.tokenPriceUsd)}
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
          <span className="truncate">{primaryPool?.dex ? primaryPool.dex.toUpperCase() : "SOLANA"}</span>
          <span className="font-mono tabular-nums">
            LP {formatUsdCompact(primaryPool?.reserveInUsd)}
          </span>
        </div>
      </div>

      {/* CoinGecko GT Score */}
      <div className="flex flex-col justify-between rounded border border-slate-800/70 bg-[#0f1621] px-3 py-2">
        <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
          <span>CoinGecko GT Score</span>
          <ShieldCheck className="h-3.5 w-3.5 text-slate-400" />
        </div>
        <div className="mt-1 flex items-baseline justify-between">
          <span className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
            {token.gtScore !== null ? `${token.gtScore.toFixed(1)}` : "N/A"}
          </span>
          <a
            href={COINGECKO_ATTRIBUTION_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald-400 hover:text-emerald-300"
          >
            <span>
              {token.gtScoreDetails?.pool !== null && token.gtScoreDetails?.pool !== undefined
                ? `Pool ${Math.round(token.gtScoreDetails.pool)} · ${COINGECKO_ATTRIBUTION_TEXT}`
                : COINGECKO_ATTRIBUTION_TEXT}
            </span>
            <ExternalLink className="h-2.5 w-2.5 shrink-0" />
          </a>
        </div>
      </div>

      {/* Mint & Freeze Authority */}
      <div className="flex flex-col justify-between rounded border border-slate-800/70 bg-[#0f1621] px-3 py-2">
        <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
          <span>Mint / Freeze Auth</span>
          {token.freezeAuthorityActive !== false || token.mintAuthorityActive !== false ? (
            <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
          )}
        </div>
        <div className="mt-1 flex items-center gap-2 font-mono text-[11px]">
          <span
            className={
              token.mintAuthorityActive === true || token.mintAuthorityActive === null
                ? "rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300"
                : "text-emerald-400"
            }
          >
            MINT:{" "}
            {token.mintAuthorityActive === true
              ? "ACTIVE"
              : token.mintAuthorityActive === null
                ? "UNKNOWN"
                : "REVOKED"}
          </span>
          <span className="text-slate-600">/</span>
          <span
            className={
              token.freezeAuthorityActive === true
                ? "rounded bg-rose-500/15 px-1.5 py-0.5 text-rose-300"
                : token.freezeAuthorityActive === null
                  ? "rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300"
                  : "text-emerald-400"
            }
          >
            FRZ:{" "}
            {token.freezeAuthorityActive === true
              ? "ACTIVE"
              : token.freezeAuthorityActive === null
                ? "UNKNOWN"
                : "REVOKED"}
          </span>
        </div>
      </div>

      {/* Top-10 Holder Concentration */}
      <div className="flex flex-col justify-between rounded border border-slate-800/70 bg-[#0f1621] px-3 py-2">
        <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
          <span>Top-10 Holders</span>
          <Users className={`h-3.5 w-3.5 ${top10High ? "text-amber-400" : "text-slate-400"}`} />
        </div>
        <div className="mt-1 flex items-baseline justify-between">
          <span
            className={`font-mono text-sm font-semibold tabular-nums ${
              top10High ? "text-amber-300" : "text-slate-100"
            }`}
          >
            {top10Pct !== null && top10Pct !== undefined ? `${top10Pct.toFixed(1)}%` : "N/A"}
          </span>
          <span className="font-mono text-[10px] text-slate-500">
            {token.holderCount !== null
              ? `${token.holderCount.toLocaleString("en-US")} wallets`
              : "Top Holders"}
          </span>
        </div>
      </div>

      {/* LP-Drain Events */}
      <div className="flex flex-col justify-between rounded border border-slate-800/70 bg-[#0f1621] px-3 py-2">
        <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
          <span>LP Drain Events</span>
          <Droplets
            className={`h-3.5 w-3.5 ${
              risk.recentLpDrainDetected ? "text-rose-400" : "text-slate-400"
            }`}
          />
        </div>
        <div className="mt-1 flex items-baseline justify-between">
          {liquidityEvents.supported ? (
            <>
              <span
                className={`font-mono text-xs font-semibold tabular-nums ${
                  risk.recentLpDrainDetected ? "text-rose-400" : "text-emerald-400"
                }`}
              >
                {risk.lpDrainPct !== null && risk.lpDrainPct !== undefined
                  ? `${risk.lpDrainPct.toFixed(1)}% removed`
                  : "0 critical"}
              </span>
              <span className="font-mono text-[10px] text-slate-500">
                {liquidityEvents.events.length} evts
              </span>
            </>
          ) : (
            <span
              className="truncate font-mono text-[11px] text-slate-400"
              title={liquidityEvents.note ?? "Not tracked on this DEX"}
            >
              Not tracked on DEX
            </span>
          )}
        </div>
      </div>

      {/* MEV/MM Bot Exclusions */}
      <div className="flex flex-col justify-between rounded border border-slate-800/70 bg-[#0f1621] px-3 py-2">
        <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
          <span>MEV Bots Excluded</span>
          <AlertTriangle className="h-3.5 w-3.5 text-cyan-400" />
        </div>
        <div className="mt-1 flex items-baseline justify-between">
          <span className="font-mono text-sm font-semibold text-cyan-300 tabular-nums">
            {traderAudit.excludedBotCount}/{traderAudit.totalTopTradersScanned}
          </span>
          <span className="font-mono text-[10px] text-slate-500">&gt;300 buys filtered</span>
        </div>
      </div>
    </section>
  );
}
