"use client";

import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useHalveraSwap } from "@/lib/client/useHalveraSwap";
import type { EdgeGateEvaluation } from "@/lib/math/sizing";
import type { ExecutableDelaySec, HoldHorizon } from "@/lib/presets";

const QUICK_SIZES_USD = [2, 250, 1_000, 5_000, 15_000, 50_000] as const;
const SLIPPAGE_OPTIONS = [50, 100, 200, 300] as const;

interface TerminalSwapTicketProps {
  readonly mint: string;
  readonly tokenSymbol: string;
  readonly userSizeUsd: number;
  readonly onChangeSizeUsd: (sizeUsd: number) => void;
  readonly onQuickSelectSize: (sizeUsd: number) => void;
  readonly onRequote: () => void;
  readonly activeDelaySec: ExecutableDelaySec;
  readonly horizon: HoldHorizon;
  readonly slippageBps: number;
  readonly onChangeSlippageBps: (bps: number) => void;
  readonly edgeGate: EdgeGateEvaluation | null;
  readonly loading: boolean;
}

function shorten(addr: string, head = 5, tail = 4): string {
  if (addr.length <= head + tail + 3) return addr;
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
}

export function TerminalSwapTicket({
  mint,
  tokenSymbol,
  userSizeUsd,
  onChangeSizeUsd,
  onQuickSelectSize,
  onRequote,
  activeDelaySec,
  horizon,
  slippageBps,
  onChangeSlippageBps,
  edgeGate,
  loading,
}: TerminalSwapTicketProps) {
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  const [sizeDraft, setSizeDraft] = useState<string>(String(userSizeUsd));

  useEffect(() => {
    setSizeDraft(String(userSizeUsd));
  }, [userSizeUsd]);

  // Wired 100% to the audited headless swap hook (zero bypassed security checks)
  const {
    connectors,
    connectWallet,
    disconnect,
    connected,
    connecting,
    isReady,
    canSignTransaction,
    walletName,
    takerAddress,
    gateState,
    isOpen,
    isWarn,
    isBlocked,
    overrideConfirmed,
    setOverrideConfirmed,
    canExecute,
    phase,
    swapError,
    failedSolscanUrl,
    receipt,
    executeSwap,
  } = useHalveraSwap({
    mint,
    userSizeUsd,
    activeDelaySec,
    horizon,
    slippageBps,
    edgeGate,
    loading,
  });

  return (
    <aside
      aria-label="Halvera Edge Gate and Jupiter Swap V2 execution ticket"
      className="glass glass-edge flex flex-col divide-y divide-white/[0.08]"
    >
      {/* ── 1. Edge Gate Status Header (Pure Monochrome Hierarchy) ─────── */}
      <div className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-white/40">
              Halvera Edge Gate
            </div>
            <div className="mt-2 flex items-center gap-2.5">
              {isOpen ? (
                <ShieldCheck className="h-5 w-5 text-white" />
              ) : isWarn ? (
                <AlertTriangle className="h-5 w-5 text-white/75" />
              ) : (
                <ShieldAlert className="h-5 w-5 text-white/60" />
              )}
              <span
                data-testid="edge-gate-state"
                className={`rounded-full px-3 py-0.5 font-mono text-xs font-semibold tracking-[0.14em] ${
                  isOpen
                    ? "bg-white text-[#09090b]"
                    : isWarn
                      ? "border border-white/35 bg-white/[0.08] text-white"
                      : "border border-dashed border-white/30 bg-white/[0.03] text-white/80"
                }`}
              >
                {loading && !edgeGate ? "EVALUATING" : gateState}
              </span>
            </div>
          </div>

          <span className="rounded-full border border-white/[0.12] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em] text-white/45">
            Mainnet
          </span>
        </div>

        {edgeGate && edgeGate.reasons.length > 0 ? (
          <ul className="mt-3.5 space-y-1.5 text-[12px] leading-snug text-white/55">
            {edgeGate.reasons.map((reason, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-white/45" />
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {/* ── 2. Integrated Order Parameters (Size & Slippage) ───────────── */}
      <div className="space-y-4 p-5">
        <div>
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="terminal-size-input"
              className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-white/45"
            >
              Position Size (USDC)
            </label>
            <button
              type="button"
              onClick={onRequote}
              className="font-mono text-[10.5px] text-white/55 underline decoration-white/25 underline-offset-4 hover:text-white"
            >
              Re-quote
            </button>
          </div>

          <div className="mt-2 flex items-center gap-2 rounded-[12px] border border-white/[0.12] bg-black/40 px-3.5 py-2.5">
            <span className="font-mono text-sm text-white/40">$</span>
            <input
              id="terminal-size-input"
              type="number"
              min={1}
              max={100_000}
              step={1}
              value={sizeDraft}
              onChange={(e) => {
                const raw = e.target.value;
                setSizeDraft(raw);
                if (raw.trim() === "") return;
                const n = Number(raw);
                if (Number.isFinite(n) && n >= 1 && n <= 100_000) {
                  onChangeSizeUsd(n);
                }
              }}
              onBlur={() => {
                const n = Number(sizeDraft);
                if (!Number.isFinite(n) || n < 1 || n > 100_000) {
                  setSizeDraft(String(userSizeUsd));
                } else {
                  const rounded = Math.round(n * 100) / 100;
                  onChangeSizeUsd(rounded);
                  setSizeDraft(String(rounded));
                }
              }}
              aria-label="Position size in USDC"
              className="min-w-0 flex-1 bg-transparent font-mono text-base font-medium text-white tabular-nums focus:outline-none"
            />
            <span className="font-mono text-[11px] text-white/45">USDC</span>
          </div>

          <input
            type="range"
            min={10}
            max={50_000}
            step={10}
            value={Math.min(50_000, Math.max(10, userSizeUsd))}
            onChange={(e) => onChangeSizeUsd(Number(e.target.value))}
            aria-label="Position size slider"
            className="halvera-range mt-3 w-full"
          />

          <div className="mt-3 grid grid-cols-6 gap-1 font-mono text-[10px] tabular-nums">
            {QUICK_SIZES_USD.map((sz) => {
              const active = userSizeUsd === sz;
              return (
                <button
                  key={sz}
                  type="button"
                  onClick={() => onQuickSelectSize(sz)}
                  className={`rounded-full border py-1 transition-all ${
                    active
                      ? "border-white bg-white text-[#09090b] font-medium"
                      : "border-white/[0.10] bg-white/[0.02] text-white/55 hover:border-white/25 hover:text-white"
                  }`}
                >
                  {sz >= 1_000 ? `$${sz / 1_000}k` : `$${sz}`}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between font-mono text-[10.5px] uppercase tracking-[0.16em] text-white/45">
            <span>Slippage Cap</span>
            <span className="text-white/35">10–500 bps</span>
          </div>
          <div className="mt-2 grid grid-cols-4 gap-1.5 font-mono text-[11px] tabular-nums">
            {SLIPPAGE_OPTIONS.map((bps) => {
              const active = slippageBps === bps;
              return (
                <button
                  key={bps}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChangeSlippageBps(bps)}
                  className={`rounded-full border py-1.5 transition-all ${
                    active
                      ? "border-white bg-white text-[#09090b] font-medium"
                      : "border-white/[0.10] bg-white/[0.02] text-white/55 hover:border-white/25 hover:text-white"
                  }`}
                >
                  {bps} bps
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── 3. Wallet Standard + Execution CTA ─────────────────────────── */}
      <div className="space-y-3.5 p-5">
        {/* Wallet Standard Bar */}
        <div>
          <div className="flex items-center justify-between font-mono text-[10.5px] uppercase tracking-[0.16em] text-white/45">
            <span className="flex items-center gap-1.5">
              <Wallet className="h-3.5 w-3.5" />
              Solana Wallet
            </span>
            {connected && takerAddress ? (
              <button
                type="button"
                onClick={() => void disconnect()}
                className="text-white/55 underline decoration-white/25 underline-offset-4 hover:text-white"
              >
                Disconnect
              </button>
            ) : null}
          </div>

          {!isReady ? (
            <div className="mt-2 h-10 animate-pulse rounded-full bg-white/[0.05]" />
          ) : connected && takerAddress ? (
            <div className="mt-2 flex items-center justify-between rounded-full border border-white/[0.16] bg-white/[0.05] px-4 py-2 font-mono text-xs text-white/90">
              <span>
                {walletName ?? "Wallet"} · {shorten(takerAddress, 5, 4)}
              </span>
              <span className="h-2 w-2 rounded-full bg-white" />
            </div>
          ) : (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => setWalletMenuOpen((v) => !v)}
                disabled={connecting}
                className="btn-ghost w-full !py-2.5"
              >
                {connecting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wallet className="h-3.5 w-3.5" />
                )}
                <span>
                  {connecting
                    ? "Connecting…"
                    : connectors.length > 0
                      ? `Connect Wallet (${connectors.length})`
                      : "Connect Wallet (Phantom / Solflare)"}
                </span>
              </button>

              {walletMenuOpen ? (
                <div className="mt-2 space-y-1.5 rounded-[14px] border border-white/[0.10] bg-black/60 p-2">
                  {connectors.length === 0 ? (
                    <p className="p-2 text-[11.5px] text-white/50">
                      No Wallet Standard extension detected. Install Phantom, Solflare, or Backpack to sign Jupiter Swap V2 orders.
                    </p>
                  ) : (
                    connectors.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={async () => {
                          setWalletMenuOpen(false);
                          await connectWallet(c.id);
                        }}
                        className="flex w-full items-center justify-between rounded-[10px] border border-white/[0.08] bg-white/[0.03] px-3 py-2 font-mono text-xs text-white/85 transition-colors hover:border-white/25 hover:text-white"
                      >
                        <span>{c.name}</span>
                        <span className="text-[10px] text-white/40">Standard</span>
                      </button>
                    ))
                  )}
                </div>
              ) : null}
            </div>
          )}
        </div>

        {/* Compact Order Summary */}
        <dl className="space-y-1.5 border-y border-white/[0.08] py-3 font-mono text-[11px] tabular-nums">
          <div className="flex justify-between">
            <dt className="text-white/40">Order</dt>
            <dd className="text-white/90">
              ${userSizeUsd.toLocaleString("en-US")} USDC → ${tokenSymbol}
            </dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-white/40">Evaluation</dt>
            <dd className="text-white/75">
              +{activeDelaySec === 300 ? "5m" : `${activeDelaySec}s`} · {horizon} · {slippageBps} bps
            </dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-white/40">Pre-Sign Guard</dt>
            <dd className="text-white/75">Ed25519 + Allowlist + HMAC</dd>
          </div>
        </dl>

        {/* Manual Risk Override (only when BLOCKED & routable) */}
        {isBlocked && edgeGate?.routable ? (
          <label className="flex cursor-pointer items-start gap-2.5 rounded-[12px] border border-dashed border-white/25 bg-white/[0.03] p-3 text-[11.5px] leading-snug text-white/70">
            <input
              type="checkbox"
              checked={overrideConfirmed}
              onChange={(e) => setOverrideConfirmed(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 accent-white"
            />
            <span>
              <strong className="font-mono text-white">Manual Risk Override:</strong>{" "}
              I acknowledge Edge Gate is BLOCKED and override server-side Edge Gate and quote-drift checks (pre-sign transaction verification, program allowlist, and slippage cap remain enforced).
            </span>
          </label>
        ) : null}

        {/* Execute Button */}
        <button
          type="button"
          disabled={!canExecute}
          onClick={() => void executeSwap()}
          className="btn-solid w-full !py-3"
        >
          {phase !== "idle" ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>
                {phase === "preparing"
                  ? "Verifying Edge Gate & Tx…"
                  : phase === "signing"
                    ? "Sign in Wallet…"
                    : "Executing on Jupiter V2…"}
              </span>
            </>
          ) : isBlocked && !overrideConfirmed ? (
            <>
              <Lock className="h-3.5 w-3.5" />
              <span>Blocked by Edge Gate</span>
            </>
          ) : (
            <>
              <ArrowRightLeft className="h-3.5 w-3.5" />
              <span>
                {isBlocked
                  ? `Execute $${userSizeUsd} Swap (Override)`
                  : `Execute $${userSizeUsd} Jupiter V2 Swap`}
              </span>
            </>
          )}
        </button>

        {!connected ? (
          <p className="text-center font-mono text-[10px] text-white/35">
            Connect wallet to verify, sign &amp; relay on Jupiter V2
          </p>
        ) : !canSignTransaction ? (
          <p className="text-center font-mono text-[10px] text-white/65">
            Wallet does not support solana:signTransaction (use Phantom, Solflare, or Backpack).
          </p>
        ) : null}

        {swapError ? (
          <div className="rounded-[12px] border border-dashed border-white/30 bg-white/[0.04] p-3 font-mono text-[11px] text-white/85">
            <div>{swapError}</div>
            {failedSolscanUrl ? (
              <a
                href={failedSolscanUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1.5 inline-flex items-center gap-1 text-[10.5px] text-white underline underline-offset-4"
              >
                <span>Inspect Failed Tx on Solscan</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            ) : null}
          </div>
        ) : null}

        {receipt ? (
          <div className="rounded-[12px] border border-white/25 bg-white/[0.06] p-3.5 font-mono text-[11px] text-white/90">
            <div className="flex items-center gap-1.5 font-semibold text-white">
              <CheckCircle2 className="h-4 w-4" />
              <span>Swap {receipt.status}</span>
            </div>
            <div className="mt-1.5 space-y-0.5 text-[10.5px] text-white/65">
              <div>
                Verified feePayer: {shorten(receipt.feePayer, 5, 5)} ({receipt.instructionCount} ixs)
              </div>
              {receipt.slot ? <div>Slot: {receipt.slot}</div> : null}
              {receipt.solscanUrl && receipt.signature ? (
                <a
                  href={receipt.solscanUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1.5 inline-flex items-center gap-1 text-white underline underline-offset-4"
                >
                  <span>Solscan Receipt: {shorten(receipt.signature, 8, 6)}</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </aside>
  );
}
