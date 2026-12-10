"use client";

import { ChevronDown, ChevronRight, ExternalLink, FileCheck2, ShieldBan } from "lucide-react";
import { Fragment, useState } from "react";
import {
  OHLCV_FALLBACK_BADGE,
  type ClassifiedTrader,
  type DecayCurveResult,
} from "@/lib/math/decay";
import {
  COINGECKO_ATTRIBUTION_TEXT,
  COINGECKO_ATTRIBUTION_URL,
  DELAY_BUCKETS_SEC,
  type ExecutableDelaySec,
} from "@/lib/presets";
import { BASE58_ADDRESS_REGEX } from "@/lib/security/schemas";

const SOLSCAN_TX_HASH_REGEX = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

function isSafeSolscanTx(txHash: string | null | undefined): txHash is string {
  return typeof txHash === "string" && SOLSCAN_TX_HASH_REGEX.test(txHash);
}

function isSafeSolscanAccount(address: string | null | undefined): address is string {
  return typeof address === "string" && BASE58_ADDRESS_REGEX.test(address);
}

interface CitationTableProps {
  readonly curve: DecayCurveResult | null;
  readonly activeDelaySec: ExecutableDelaySec;
  readonly excludedBots: readonly ClassifiedTrader[];
  readonly evaluatedTraders: readonly ClassifiedTrader[];
  readonly excludedAnomalousCount: number;
}

function shorten(addr: string, head = 4, tail = 4): string {
  if (addr.length <= head + tail + 3) return addr;
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
}

function formatUtc(tsSec: number | null): string {
  if (tsSec === null || !Number.isFinite(tsSec)) return "—";
  const d = new Date(tsSec * 1000);
  return d.toISOString().replace("T", " ").slice(5, 19) + "Z";
}

function formatPrice(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return "—";
  if (val >= 1) return `$${val.toFixed(4)}`;
  if (val >= 0.01) return `$${val.toFixed(5)}`;
  if (val > 0 && val < 1e-5) return `$${val.toExponential(3)}`;
  return `$${val.toFixed(7)}`;
}

function formatRet(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return "—";
  const pct = val * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`;
}

export function CitationTable({
  curve,
  activeDelaySec,
  excludedBots,
  evaluatedTraders,
  excludedAnomalousCount,
}: CitationTableProps) {
  const [activeTab, setActiveTab] = useState<"fills" | "traders">("fills");
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);

  const events = curve?.events ?? [];

  return (
    <section className="rounded-lg border border-slate-800/90 bg-[#0b1017] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
        <div className="flex items-center gap-2">
          <FileCheck2 className="h-4 w-4 text-cyan-400" />
          <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-100">
            Auditable Replay Citations &amp; Tx Proof Drawer
          </h2>
        </div>

        <div className="flex items-center gap-1.5 font-mono text-[11px]">
          <button
            type="button"
            onClick={() => setActiveTab("fills")}
            className={`rounded border px-2.5 py-1 transition ${
              activeTab === "fills"
                ? "border-cyan-400/60 bg-cyan-500/15 text-cyan-200"
                : "border-slate-800 bg-[#0f1621] text-slate-400 hover:text-slate-200"
            }`}
          >
            Replayed Fills ({events.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("traders")}
            className={`rounded border px-2.5 py-1 transition ${
              activeTab === "traders"
                ? "border-cyan-400/60 bg-cyan-500/15 text-cyan-200"
                : "border-slate-800 bg-[#0f1621] text-slate-400 hover:text-slate-200"
            }`}
          >
            Top-20 Trader Audit ({excludedBots.length} bots)
          </button>
        </div>
      </div>

      {activeTab === "fills" ? (
        <div className="mt-3 overflow-x-auto">
          {events.length === 0 ? (
            <div className="rounded border border-slate-800 bg-[#0f1621] p-4 text-center font-mono text-xs text-slate-400">
              No qualifying clean buy events in window. Zero fabricated fills shown.
            </div>
          ) : (
            <table className="w-full border-collapse font-mono text-[11px] tabular-nums">
              <thead>
                <tr className="border-b border-slate-800 text-left text-[10px] uppercase text-slate-500">
                  <th className="py-2 pr-2">Event</th>
                  <th className="py-2 pr-2">Anchor Time (T)</th>
                  <th className="py-2 pr-2">Buy Size</th>
                  <th className="py-2 pr-2">Entry (+{activeDelaySec === 300 ? "5m" : `${activeDelaySec}s`})</th>
                  <th className="py-2 pr-2">Exit (+{curve?.horizon})</th>
                  <th className="py-2 pr-2">Return</th>
                  <th className="py-2 text-right">Proof / Source</th>
                </tr>
              </thead>
              <tbody>
                {events.map((evt) => {
                  const isOpen = expandedEventId === evt.event.eventId;
                  const delayFill = evt.fills[activeDelaySec];
                  const delayRet = evt.returnsByDelay[activeDelaySec];

                  return (
                    <Fragment key={evt.event.eventId}>
                      <tr
                        onClick={() =>
                          setExpandedEventId(isOpen ? null : evt.event.eventId)
                        }
                        className="cursor-pointer border-b border-slate-800/60 text-slate-200 transition hover:bg-slate-800/35"
                      >
                        <td className="py-2 pr-2">
                          <div className="flex items-center gap-1.5">
                            {isOpen ? (
                              <ChevronDown className="h-3.5 w-3.5 text-cyan-400" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                            )}
                            <span title={evt.event.walletAddress}>
                              {shorten(evt.event.walletAddress, 4, 4)}
                            </span>
                          </div>
                        </td>
                        <td className="py-2 pr-2 text-slate-400">
                          {formatUtc(evt.event.blockTimestamp)}
                        </td>
                        <td className="py-2 pr-2 text-slate-300">
                          ${Math.round(evt.event.volumeUsd).toLocaleString("en-US")}
                        </td>
                        <td className="py-2 pr-2">{formatPrice(delayFill.priceUsd)}</td>
                        <td className="py-2 pr-2">
                          {evt.horizonStatus === "open" ? (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                              Open
                            </span>
                          ) : evt.horizonStatus === "missing_exit" ? (
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                              Missing exit
                            </span>
                          ) : (
                            formatPrice(evt.exitPriceUsd)
                          )}
                        </td>
                        <td
                          className={`py-2 pr-2 font-semibold ${
                            delayRet === null
                              ? "text-slate-500"
                              : delayRet > 0
                                ? "text-emerald-400"
                                : "text-rose-400"
                          }`}
                        >
                          {evt.horizonStatus === "open" ? "Open" : formatRet(delayRet)}
                        </td>
                        <td className="py-2 text-right" onClick={(e) => e.stopPropagation()}>
                          {delayFill.source === "tick_trade" && isSafeSolscanTx(delayFill.txHash) ? (
                            <a
                              href={`https://solscan.io/tx/${encodeURIComponent(delayFill.txHash)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                            >
                              <span>{shorten(delayFill.txHash, 5, 4)}</span>
                              <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          ) : delayFill.source === "1m_ohlcv_fallback" ? (
                            <span className="inline-flex items-center rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">
                              {delayFill.fallbackBadge ?? OHLCV_FALLBACK_BADGE}
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded border border-slate-700 bg-slate-800/70 px-1.5 py-0.5 text-[10px] text-slate-400">
                              Missing fill
                            </span>
                          )}
                        </td>
                      </tr>

                      {/* Expandable Tx Proof Drawer */}
                      {isOpen ? (
                        <tr className="border-b border-slate-800 bg-[#080c12]">
                          <td colSpan={7} className="p-3">
                            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
                              <span>
                                Tx Proof Drawer · Pool{" "}
                                <span className="text-slate-200">{shorten(evt.event.poolAddress, 6, 6)}</span>{" "}
                                · Anchor Buy{" "}
                                {isSafeSolscanTx(evt.event.txHash) ? (
                                  <a
                                    href={`https://solscan.io/tx/${encodeURIComponent(evt.event.txHash)}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-cyan-300 underline hover:text-cyan-200"
                                  >
                                    {shorten(evt.event.txHash, 8, 6)}
                                  </a>
                                ) : (
                                  <span className="text-slate-300">
                                    {shorten(evt.event.txHash, 8, 6)}
                                  </span>
                                )}
                              </span>
                              <span>
                                Exit Target ({evt.horizon}): {formatUtc(evt.exitTargetTimestamp)} ·{" "}
                                {evt.horizonLabel}
                              </span>
                            </div>

                            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-5">
                              {DELAY_BUCKETS_SEC.map((d) => {
                                const f = evt.fills[d];
                                const r = evt.returnsByDelay[d];
                                return (
                                  <div
                                    key={d}
                                    className={`rounded border p-2 ${
                                      d === activeDelaySec
                                        ? "border-cyan-400/50 bg-cyan-500/10"
                                        : "border-slate-800 bg-[#0d131c]"
                                    }`}
                                  >
                                    <div className="flex items-center justify-between text-[10px]">
                                      <span className="font-semibold text-slate-200">
                                        {d === 300 ? "+5m" : `+${d}s`}
                                      </span>
                                      <span
                                        className={
                                          r === null
                                            ? "text-slate-500"
                                            : r > 0
                                              ? "text-emerald-400"
                                              : "text-rose-400"
                                        }
                                      >
                                        {formatRet(r)}
                                      </span>
                                    </div>
                                    <div className="mt-1 text-[11px] text-slate-100">
                                      {formatPrice(f.priceUsd)}
                                    </div>
                                    <div className="mt-0.5 text-[9px] text-slate-500">
                                      {formatUtc(f.blockTimestamp)}
                                    </div>
                                    <div className="mt-1.5">
                                      {f.source === "tick_trade" && isSafeSolscanTx(f.txHash) ? (
                                        <a
                                          href={`https://solscan.io/tx/${encodeURIComponent(f.txHash)}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="inline-flex items-center gap-1 text-[10px] text-emerald-400 hover:underline"
                                        >
                                          <span>Solscan {shorten(f.txHash, 4, 4)}</span>
                                          <ExternalLink className="h-2.5 w-2.5" />
                                        </a>
                                      ) : f.source === "1m_ohlcv_fallback" ? (
                                        <span className="inline-block rounded bg-amber-500/15 px-1 py-0.5 text-[9px] text-amber-300">
                                          {f.fallbackBadge ?? OHLCV_FALLBACK_BADGE}
                                        </span>
                                      ) : (
                                        <span className="inline-block rounded bg-slate-800 px-1 py-0.5 text-[9px] text-slate-400">
                                          Missing fill
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="mt-3 space-y-3 font-mono text-[11px]">
          <div className="flex flex-wrap items-center gap-3 rounded border border-slate-800 bg-[#0f1621] px-3 py-2 text-[11px] text-slate-300">
            <span className="inline-flex items-center gap-1 text-rose-300">
              <ShieldBan className="h-3.5 w-3.5" />
              {excludedBots.length} MEV/MM bots excluded (&gt;300 buys)
            </span>
            <span className="text-slate-600">|</span>
            <span>{evaluatedTraders.length} non-bot top traders evaluated</span>
            <span className="text-slate-600">|</span>
            <span>{excludedAnomalousCount} anomalous/zero-price swaps dropped</span>
          </div>

          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            <div className="rounded border border-slate-800 bg-[#0a0f16] p-2.5">
              <div className="mb-1.5 text-[10px] uppercase text-slate-400">
                Top-5 Eligible Non-Bot Traders
              </div>
              {evaluatedTraders.length === 0 ? (
                <div className="text-slate-500">
                  0 non-bot traders in top 20 (100% exceeded 300-buy MEV threshold).
                </div>
              ) : (
                <ul className="space-y-1">
                  {evaluatedTraders.map((t) => (
                    <li
                      key={t.address}
                      className="flex items-center justify-between border-b border-slate-800/50 pb-1 last:border-0"
                    >
                      {isSafeSolscanAccount(t.address) ? (
                        <a
                          href={`https://solscan.io/account/${encodeURIComponent(t.address)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-cyan-300 hover:underline"
                        >
                          {shorten(t.address, 6, 5)}
                        </a>
                      ) : (
                        <span className="text-slate-400">{shorten(t.address, 6, 5)}</span>
                      )}
                      <span
                        className={
                          t.status === "no_entries_30d"
                            ? "rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300"
                            : "text-emerald-400"
                        }
                      >
                        {t.label}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded border border-slate-800 bg-[#0a0f16] p-2.5">
              <div className="mb-1.5 text-[10px] uppercase text-slate-400">
                Excluded MEV / MM Bots (&gt;300 buys)
              </div>
              <ul className="max-h-36 space-y-1 overflow-y-auto">
                {excludedBots.slice(0, 12).map((b) => (
                  <li
                    key={b.address}
                    className="flex items-center justify-between border-b border-slate-800/50 pb-1 last:border-0"
                  >
                    <span className="text-slate-400">{shorten(b.address, 6, 5)}</span>
                    <span className="text-rose-300 tabular-nums">
                      {Math.round(b.totalBuyCount).toLocaleString("en-US")} buys
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* Mandatory CoinGecko Attribution inside audit card */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-2 text-[11px] text-slate-400">
        <span>Click any fill row to inspect all 5 delay citations &amp; Solscan proofs</span>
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
