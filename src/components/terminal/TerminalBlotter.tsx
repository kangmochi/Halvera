"use client";

import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import { useState } from "react";
import {
  OHLCV_FALLBACK_BADGE,
  type ClassifiedTrader,
  type DecayCurveResult,
} from "@/lib/math/decay";
import {
  COINGECKO_ATTRIBUTION_TEXT,
  COINGECKO_ATTRIBUTION_URL,
  type DelaySec,
  type ExecutableDelaySec,
} from "@/lib/presets";

interface TerminalBlotterProps {
  readonly curve: DecayCurveResult | null;
  readonly activeDelaySec: ExecutableDelaySec;
  readonly excludedBots: readonly ClassifiedTrader[];
  readonly evaluatedTraders: readonly ClassifiedTrader[];
  readonly excludedAnomalousCount: number;
}

const ALL_DELAYS: readonly DelaySec[] = [0, 5, 15, 60, 300];
const BASE58_TX_REGEX = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

function shorten(value: string, head = 5, tail = 4): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function formatPrice(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return "—";
  if (val >= 1) return `$${val.toFixed(4)}`;
  if (val >= 0.01) return `$${val.toFixed(5)}`;
  if (val > 0 && val < 1e-5) return `$${val.toExponential(3)}`;
  return `$${val.toFixed(7)}`;
}

function formatPct(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return "—";
  const pct = val * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`;
}

function formatUtcTime(tsSec: number | null): string {
  if (!tsSec || !Number.isFinite(tsSec)) return "—";
  return new Date(tsSec * 1000).toISOString().replace("T", " ").slice(5, 19);
}

function safeSolscanTxUrl(txHash: string | null | undefined): string | null {
  if (!txHash || !BASE58_TX_REGEX.test(txHash)) return null;
  return `https://solscan.io/tx/${txHash}`;
}

export function TerminalBlotter({
  curve,
  activeDelaySec,
  excludedBots,
  evaluatedTraders,
  excludedAnomalousCount,
}: TerminalBlotterProps) {
  const [tab, setTab] = useState<"citations" | "traders">("citations");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const events = curve?.events ?? [];

  return (
    <section
      aria-label="Auditable transaction proof and trader exclusions"
      className="glass glass-edge flex flex-col"
    >
      {/* Blotter Tab Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3">
        <div
          role="group"
          aria-label="Audit proof tabs"
          className="inline-flex rounded-full border border-white/[0.11] bg-white/[0.03] p-0.5 font-mono text-[11px]"
        >
          <button
            type="button"
            aria-pressed={tab === "citations"}
            onClick={() => setTab("citations")}
            className={`rounded-full px-3.5 py-1.5 transition-all ${
              tab === "citations"
                ? "bg-white text-[#09090b] font-medium"
                : "text-white/55 hover:text-white"
            }`}
          >
            Tx Replay Proof ({events.length})
          </button>
          <button
            type="button"
            aria-pressed={tab === "traders"}
            onClick={() => setTab("traders")}
            className={`rounded-full px-3.5 py-1.5 transition-all ${
              tab === "traders"
                ? "bg-white text-[#09090b] font-medium"
                : "text-white/55 hover:text-white"
            }`}
          >
            Trader Audit ({excludedBots.length} bots excluded)
          </button>
        </div>

        <div className="flex items-center gap-3 font-mono text-[10.5px] text-white/40">
          {excludedAnomalousCount > 0 ? (
            <span>{excludedAnomalousCount} anomalous filtered</span>
          ) : null}
          <a
            href={COINGECKO_ATTRIBUTION_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-white/65 hover:text-white"
          >
            <span>{COINGECKO_ATTRIBUTION_TEXT}</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>

      {/* Tab Content */}
      <div className="px-5 py-3">
        {tab === "citations" ? (
          events.length === 0 ? (
            <div className="py-10 text-center font-mono text-xs text-white/40">
              No qualifying replay events available for this token.
            </div>
          ) : (
            <div className="divide-y divide-white/[0.07]">
              {events.map((evt) => {
                const activeFill = evt.fills[activeDelaySec];
                const activeReturn = evt.returnsByDelay[activeDelaySec];
                const isExpanded = expandedId === evt.event.eventId;
                const activeTxUrl = safeSolscanTxUrl(activeFill.txHash);

                return (
                  <div key={evt.event.eventId} className="py-3">
                    <div className="flex flex-wrap items-center justify-between gap-3 font-mono text-[11.5px] tabular-nums">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedId(isExpanded ? null : evt.event.eventId)
                        }
                        className="flex items-center gap-2 text-left text-white/85 hover:text-white"
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5 text-white/50" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 text-white/40" />
                        )}
                        <span>{shorten(evt.event.walletAddress, 6, 4)}</span>
                        <span className="text-[10.5px] text-white/35">
                          {formatUtcTime(evt.event.blockTimestamp)} UTC
                        </span>
                      </button>

                      <div className="flex flex-wrap items-center gap-3 text-[11px]">
                        <span className="text-white/55">
                          Fill: <strong className="text-white/90">{formatPrice(activeFill.priceUsd)}</strong>
                        </span>

                        {evt.horizonStatus === "open" ? (
                          <span className="rounded-full border border-white/20 px-2 py-0.5 text-[10px] text-white/75">
                            Open
                          </span>
                        ) : (
                          <span className="font-medium text-white/95">
                            {formatPct(activeReturn)}
                          </span>
                        )}

                        {activeFill.fallbackBadge ? (
                          <span className="rounded-full border border-dashed border-white/25 px-2 py-0.5 text-[10px] text-white/70">
                            {OHLCV_FALLBACK_BADGE}
                          </span>
                        ) : activeTxUrl ? (
                          <a
                            href={activeTxUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-white/75 underline decoration-white/25 underline-offset-4 hover:text-white"
                          >
                            <span>{shorten(activeFill.txHash!, 5, 4)}</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="text-white/35">—</span>
                        )}
                      </div>
                    </div>

                    {/* Expandable Full +0s..+5m Citation Drawer */}
                    {isExpanded ? (
                      <div className="mt-3 overflow-x-auto rounded-[12px] border border-white/[0.08] bg-black/35 p-3">
                        <div className="mb-2 flex flex-wrap justify-between gap-2 font-mono text-[10.5px] text-white/45">
                          <span>
                            Anchor Vol: ${Math.round(evt.event.volumeUsd).toLocaleString("en-US")}
                          </span>
                          <span>
                            Horizon Exit: {evt.horizonStatus === "open" ? "Open (unelapsed)" : formatPrice(evt.exitPriceUsd)}
                          </span>
                        </div>
                        <table className="w-full border-collapse font-mono text-[11px] tabular-nums">
                          <thead>
                            <tr className="border-b border-white/[0.08] text-left text-[9.5px] uppercase tracking-[0.14em] text-white/35">
                              <th className="py-1.5 pr-3 font-normal">Delay</th>
                              <th className="py-1.5 pr-3 font-normal">Fill Price</th>
                              <th className="py-1.5 pr-3 font-normal">Return</th>
                              <th className="py-1.5 text-right font-normal">Source / Solscan</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/[0.05]">
                            {ALL_DELAYS.map((d) => {
                              const fill = evt.fills[d];
                              const ret = evt.returnsByDelay[d];
                              const txUrl = safeSolscanTxUrl(fill.txHash);
                              return (
                                <tr key={d} className="text-white/75">
                                  <td className="py-1.5 pr-3">
                                    {d === 300 ? "+5m" : `+${d}s`}
                                  </td>
                                  <td className="py-1.5 pr-3">
                                    {formatPrice(fill.priceUsd)}
                                  </td>
                                  <td className="py-1.5 pr-3">
                                    {evt.horizonStatus === "open" ? "Open" : formatPct(ret)}
                                  </td>
                                  <td className="py-1.5 text-right">
                                    {fill.fallbackBadge ? (
                                      <span className="rounded-full border border-dashed border-white/25 px-2 py-0.5 text-[9.5px] text-white/65">
                                        {OHLCV_FALLBACK_BADGE}
                                      </span>
                                    ) : txUrl ? (
                                      <a
                                        href={txUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 text-white/80 underline decoration-white/25 underline-offset-4 hover:text-white"
                                      >
                                        <span>{shorten(fill.txHash!, 6, 4)}</span>
                                        <ExternalLink className="h-2.5 w-2.5" />
                                      </a>
                                    ) : (
                                      <span className="text-white/35">—</span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )
        ) : (
          <div className="grid grid-cols-1 gap-6 py-2 md:grid-cols-2">
            {/* Evaluated Non-Bot Traders */}
            <div>
              <div className="mb-2 font-mono text-[10.5px] uppercase tracking-[0.16em] text-white/45">
                Evaluated Non-Bot Traders ({evaluatedTraders.length})
              </div>
              {evaluatedTraders.length === 0 ? (
                <p className="font-mono text-xs text-white/40">
                  No eligible non-bot top traders found.
                </p>
              ) : (
                <ul className="divide-y divide-white/[0.06] font-mono text-[11px] tabular-nums">
                  {evaluatedTraders.map((t) => (
                    <li
                      key={t.address}
                      className="flex items-center justify-between gap-2 py-2"
                    >
                      <span className="text-white/80">{shorten(t.address, 6, 4)}</span>
                      <div className="flex items-center gap-2">
                        <span className="text-white/40">{t.totalBuyCount} buys</span>
                        <span className="rounded-full border border-white/15 px-2 py-0.5 text-[9.5px] text-white/75">
                          {t.label}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Excluded MEV / MM Bots (>300 buys) */}
            <div>
              <div className="mb-2 font-mono text-[10.5px] uppercase tracking-[0.16em] text-white/45">
                Excluded MEV / MM Bots (&gt;300 buys · {excludedBots.length})
              </div>
              {excludedBots.length === 0 ? (
                <p className="font-mono text-xs text-white/40">
                  0 MEV/MM bots above 300 buys in top-20 list.
                </p>
              ) : (
                <ul className="divide-y divide-white/[0.06] font-mono text-[11px] tabular-nums">
                  {excludedBots.map((b) => (
                    <li
                      key={b.address}
                      className="flex items-center justify-between gap-2 py-2 text-white/55"
                    >
                      <span>{shorten(b.address, 6, 4)}</span>
                      <span>{b.totalBuyCount.toLocaleString("en-US")} buys · Excluded</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
