"use client";

import {
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
} from "@solana/kit";
import { useWalletConnection } from "@solana/react-hooks";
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
import { usdToUsdcBaseUnits, type EdgeGateEvaluation } from "@/lib/math/sizing";
import type { ExecutableDelaySec, HoldHorizon } from "@/lib/presets";
import {
  JITO_MAX_TIP_LAMPORTS,
  JITO_TIP_ACCOUNTS,
  verifySwapTransaction,
} from "@/lib/security/tx-verify";

const UNSIGNED_INT_REGEX = /^\d+$/;
const SOLSCAN_TX_PREFIX = "https://solscan.io/tx/";

function toSafeSolscanUrl(url: string | null | undefined): string | null {
  if (typeof url === "string" && url.startsWith(SOLSCAN_TX_PREFIX)) {
    return url;
  }
  return null;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isNonZero64ByteSig(sig: unknown): sig is Uint8Array {
  if (!(sig instanceof Uint8Array) || sig.length !== 64) {
    return false;
  }
  for (let i = 0; i < sig.length; i += 1) {
    if (sig[i] !== 0) return true;
  }
  return false;
}

interface SwapGatePanelProps {
  readonly mint: string;
  readonly tokenSymbol: string;
  readonly userSizeUsd: number;
  readonly activeDelaySec: ExecutableDelaySec;
  readonly horizon: HoldHorizon;
  readonly slippageBps: number;
  readonly edgeGate: EdgeGateEvaluation | null;
  readonly loading: boolean;
}

interface SwapReceipt {
  readonly status: string;
  readonly signature: string | null;
  readonly slot: string | number | null;
  readonly solscanUrl: string | null;
  readonly inAmount: string;
  readonly outAmount: string;
  readonly router: string | null;
  readonly overrideApplied: boolean;
  readonly feePayer: string;
  readonly instructionCount: number;
}

function shorten(addr: string, head = 4, tail = 4): string {
  if (addr.length <= head + tail + 3) return addr;
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
}

function formatPct(val: number | null, signed = false): string {
  if (val === null || !Number.isFinite(val)) return "—";
  const pct = val * 100;
  return `${signed && pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`;
}

export function SwapGatePanel({
  mint,
  tokenSymbol,
  userSizeUsd,
  activeDelaySec,
  horizon,
  slippageBps,
  edgeGate,
  loading,
}: SwapGatePanelProps) {
  const {
    connectors,
    connect,
    disconnect,
    connected,
    connecting,
    wallet,
    isReady,
  } = useWalletConnection();

  const [overrideConfirmed, setOverrideConfirmed] = useState(false);
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  const [phase, setPhase] = useState<
    "idle" | "preparing" | "signing" | "executing"
  >("idle");
  const [swapError, setSwapError] = useState<string | null>(null);
  const [failedSolscanUrl, setFailedSolscanUrl] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<SwapReceipt | null>(null);

  // Reset manual override and previous errors whenever trade parameters change
  useEffect(() => {
    setOverrideConfirmed(false);
    setSwapError(null);
    setFailedSolscanUrl(null);
  }, [mint, userSizeUsd, activeDelaySec, horizon, slippageBps]);

  const gateState = edgeGate?.state ?? "BLOCKED";
  const isBlocked = gateState === "BLOCKED";
  const isWarn = gateState === "WARN";
  const isOpen = gateState === "OPEN";
  const takerAddress = wallet?.account.address ? String(wallet.account.address) : null;

  const canExecute =
    connected &&
    Boolean(takerAddress) &&
    Boolean(wallet?.signTransaction) &&
    !loading &&
    phase === "idle" &&
    userSizeUsd >= 1 &&
    userSizeUsd <= 100_000 &&
    edgeGate !== null &&
    edgeGate.routable &&
    (!isBlocked || overrideConfirmed);

  async function handleExecuteSwap() {
    if (!wallet || !takerAddress || !wallet.signTransaction) {
      setSwapError("Connect a Wallet Standard Solana wallet (Phantom, Solflare, or Backpack) first.");
      return;
    }

    setSwapError(null);
    setFailedSolscanUrl(null);
    setReceipt(null);
    setPhase("preparing");

    try {
      const requestedRawUsdc = usdToUsdcBaseUnits(userSizeUsd);

      // 1. Server-side Edge Gate re-check + Jupiter V2 /order + pre-sign tx verification
      const orderRes = await fetch("/api/swap/order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mint,
          taker: takerAddress,
          sizeUsd: userSizeUsd,
          delaySec: activeDelaySec,
          horizon,
          slippageBps,
          overrideBlockedGate: isBlocked && overrideConfirmed,
        }),
      });

      const orderJson = (await orderRes.json()) as {
        error?: string;
        code?: string;
        requestId?: string;
        orderToken?: string;
        transaction?: string;
        inAmount?: string;
        outAmount?: string;
        router?: string | null;
        gasless?: boolean;
        signatureFeePayer?: string | null;
        overrideApplied?: boolean;
        verification?: { feePayer: string; instructionCount: number };
      };

      if (
        !orderRes.ok ||
        !orderJson.transaction ||
        !orderJson.requestId ||
        !orderJson.orderToken
      ) {
        throw new Error(
          orderJson.error ?? `Order rejected (${orderJson.code ?? orderRes.status})`
        );
      }

      // 2. Client-side defense-in-depth quote & pre-sign transaction verification
      if (String(wallet.account.address) !== takerAddress) {
        throw new Error("Connected wallet account changed while preparing order. Retry swap.");
      }

      if (
        !orderJson.inAmount ||
        !UNSIGNED_INT_REGEX.test(orderJson.inAmount) ||
        BigInt(orderJson.inAmount) <= 0n ||
        BigInt(orderJson.inAmount) > requestedRawUsdc ||
        !orderJson.outAmount ||
        !UNSIGNED_INT_REGEX.test(orderJson.outAmount) ||
        BigInt(orderJson.outAmount) <= 0n
      ) {
        throw new Error("Order quote amounts failed client-side integrity verification.");
      }

      const isGasless = Boolean(orderJson.gasless);
      const expectedFeePayer = isGasless
        ? (orderJson.signatureFeePayer ?? null)
        : takerAddress;

      const preSignCheck = verifySwapTransaction({
        transactionBase64: orderJson.transaction,
        expectedTaker: takerAddress,
        slippageBps,
        allowGasless: isGasless,
        expectedFeePayer,
        allowedSystemTransferRecipients: JITO_TIP_ACCOUNTS,
        maxAllowedTipLamports: JITO_MAX_TIP_LAMPORTS,
      });

      if (!preSignCheck.ok) {
        throw new Error(`Client pre-sign guard blocked tx: ${preSignCheck.reason}`);
      }

      // 3. Client-side Wallet Standard signing using @solana/kit (0 client RPC calls)
      setPhase("signing");
      const rawBytes = getBase64Encoder().encode(orderJson.transaction);
      const decodedTx = getTransactionDecoder().decode(rawBytes);
      const signedTx = (await wallet.signTransaction(decodedTx as never)) as unknown as {
        readonly messageBytes: Uint8Array;
        readonly signatures: Readonly<Record<string, Uint8Array | null>>;
      };

      if (!signedTx || !isNonZero64ByteSig(signedTx.signatures?.[takerAddress])) {
        throw new Error("Wallet did not return a valid taker signature.");
      }

      const isMultiSigner =
        isGasless || Object.keys(decodedTx.signatures).length > 1;
      if (
        isMultiSigner &&
        !bytesEqual(
          Uint8Array.from(decodedTx.messageBytes),
          Uint8Array.from(signedTx.messageBytes)
        )
      ) {
        throw new Error(
          "Signed gasless/multi-signer transaction message bytes were unexpectedly modified."
        );
      }

      const signedBase64 = String(
        getBase64EncodedWireTransaction(signedTx as never)
      );

      // Post-sign re-verification (allows Phantom/Backpack Lighthouse guards on single-signer swaps)
      const postSignCheck = verifySwapTransaction({
        transactionBase64: signedBase64,
        expectedTaker: takerAddress,
        slippageBps,
        allowGasless: isGasless,
        expectedFeePayer,
        allowedSystemTransferRecipients: JITO_TIP_ACCOUNTS,
        maxAllowedTipLamports: JITO_MAX_TIP_LAMPORTS,
      });

      if (!postSignCheck.ok) {
        throw new Error(`Client post-sign guard blocked tx: ${postSignCheck.reason}`);
      }

      // 4. Server-side Jupiter V2 /execute submission
      setPhase("executing");
      const execRes = await fetch("/api/swap/execute", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          requestId: orderJson.requestId,
          signedTransaction: signedBase64,
          orderToken: orderJson.orderToken,
        }),
      });

      const execJson = (await execRes.json()) as {
        status?: string;
        signature?: string | null;
        slot?: string | number | null;
        solscanUrl?: string | null;
        error?: string | null;
      };

      const safeSolscanUrl = toSafeSolscanUrl(execJson.solscanUrl);
      const execSucceeded =
        execRes.ok &&
        execJson.status?.toLowerCase() === "success" &&
        !execJson.error;

      if (!execSucceeded) {
        if (safeSolscanUrl) {
          setFailedSolscanUrl(safeSolscanUrl);
        }
        throw new Error(
          execJson.error ??
            `Swap execution failed (${execJson.status ?? `HTTP ${execRes.status}`})`
        );
      }

      setReceipt({
        status: execJson.status ?? "Success",
        signature: execJson.signature ?? null,
        slot: execJson.slot ?? null,
        solscanUrl: safeSolscanUrl,
        inAmount: orderJson.inAmount ?? "",
        outAmount: orderJson.outAmount ?? "",
        router: orderJson.router ?? null,
        overrideApplied: Boolean(orderJson.overrideApplied),
        feePayer: postSignCheck.summary.feePayer,
        instructionCount: postSignCheck.summary.instructionCount,
      });
    } catch (err) {
      setSwapError(err instanceof Error ? err.message : "Swap execution failed.");
    } finally {
      setPhase("idle");
    }
  }

  return (
    <aside className="flex flex-col gap-3 rounded-lg border border-slate-800/90 bg-[#0b1017] p-4">
      {/* Edge Gate Banner */}
      <div
        className={`rounded-lg border p-3.5 ${
          isOpen
            ? "border-emerald-500/45 bg-emerald-500/10"
            : isWarn
              ? "border-amber-500/45 bg-amber-500/10"
              : "border-rose-500/45 bg-rose-500/10"
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {isOpen ? (
              <ShieldCheck className="h-5 w-5 text-emerald-400" />
            ) : isWarn ? (
              <AlertTriangle className="h-5 w-5 text-amber-400" />
            ) : (
              <ShieldAlert className="h-5 w-5 text-rose-400" />
            )}
            <div>
              <div className="font-mono text-[10px] uppercase tracking-widest text-slate-300">
                Halvera Edge Gate
              </div>
              <div
                data-testid="edge-gate-state"
                className={`font-mono text-base font-bold tracking-wide ${
                  isOpen
                    ? "text-emerald-300"
                    : isWarn
                      ? "text-amber-300"
                      : "text-rose-300"
                }`}
              >
                {loading && !edgeGate ? "EVALUATING…" : gateState}
              </div>
            </div>
          </div>

          <div className="text-right font-mono">
            <div className="text-[10px] text-slate-400">Net EV</div>
            <div
              className={`text-sm font-bold tabular-nums ${
                edgeGate?.netEv === null || edgeGate?.netEv === undefined
                  ? "text-slate-400"
                  : edgeGate.netEv > 0.005
                    ? "text-emerald-300"
                    : edgeGate.netEv > 0
                      ? "text-amber-300"
                      : "text-rose-300"
              }`}
            >
              {formatPct(edgeGate?.netEv ?? null, true)}
            </div>
          </div>
        </div>

        {/* Deterministic Math Equation Breakdown */}
        <div className="mt-3 grid grid-cols-3 gap-1.5 rounded border border-slate-900/80 bg-[#070a0f]/80 p-2 font-mono text-[10px] tabular-nums">
          <div>
            <div className="text-slate-500">Median_R</div>
            <div className="mt-0.5 text-slate-200">
              {formatPct(edgeGate?.medianReturn ?? null, true)}
            </div>
          </div>
          <div>
            <div className="text-slate-500">RT_cost(S)</div>
            <div className="mt-0.5 text-rose-300">
              {formatPct(edgeGate?.rtCost ?? null)}
            </div>
          </div>
          <div>
            <div className="text-slate-500">S_max Cap</div>
            <div className="mt-0.5 text-cyan-300">
              ${Math.floor(edgeGate?.sMaxUsd ?? 0).toLocaleString("en-US")}
            </div>
          </div>
        </div>

        {/* Structured Risk Reasons */}
        {edgeGate && edgeGate.reasons.length > 0 ? (
          <ul className="mt-2.5 space-y-1 text-[11px] text-slate-200">
            {edgeGate.reasons.map((reason, idx) => (
              <li key={idx} className="flex items-start gap-1.5">
                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-70" />
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {/* Wallet Standard Connector */}
      <div className="rounded-lg border border-slate-800 bg-[#0f1621] p-3">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            <Wallet className="h-3.5 w-3.5 text-cyan-400" />
            Solana Wallet Standard
          </span>
          {connected && takerAddress ? (
            <button
              type="button"
              onClick={() => void disconnect()}
              className="font-mono text-[10px] text-slate-400 underline hover:text-rose-300"
            >
              Disconnect
            </button>
          ) : null}
        </div>

        {!isReady ? (
          <div className="mt-2 h-8 animate-pulse rounded bg-slate-800" />
        ) : connected && takerAddress ? (
          <div className="mt-2 flex items-center justify-between rounded border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2 font-mono text-xs">
            <span className="text-emerald-300">
              {wallet?.connector.name ?? "Wallet"} · {shorten(takerAddress, 6, 4)}
            </span>
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
          </div>
        ) : (
          <div className="mt-2">
            <button
              type="button"
              onClick={() => setWalletMenuOpen((v) => !v)}
              disabled={connecting}
              className="flex w-full items-center justify-center gap-2 rounded border border-cyan-400/50 bg-cyan-500/15 px-3 py-2 font-mono text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-50"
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
                    ? `Connect Wallet (${connectors.length} detected)`
                    : "Connect Wallet (Install Phantom / Solflare)"}
              </span>
            </button>

            {walletMenuOpen ? (
              <div className="mt-2 space-y-1.5 rounded border border-slate-800 bg-[#090d14] p-2">
                {connectors.length === 0 ? (
                  <p className="text-[11px] text-slate-400">
                    No Wallet Standard extension detected in this browser. Install Phantom, Solflare, or Backpack to sign Jupiter Swap V2 orders.
                  </p>
                ) : (
                  connectors.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={async () => {
                        setWalletMenuOpen(false);
                        try {
                          await connect(c.id);
                        } catch (err) {
                          setSwapError(
                            err instanceof Error ? err.message : "Wallet connection cancelled."
                          );
                        }
                      }}
                      className="flex w-full items-center justify-between rounded border border-slate-800 bg-[#0f1621] px-2.5 py-1.5 font-mono text-xs text-slate-200 hover:border-cyan-400/50 hover:text-cyan-200"
                    >
                      <span>{c.name}</span>
                      <span className="text-[10px] text-slate-500">Wallet Standard</span>
                    </button>
                  ))
                )}
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Jupiter Swap V2 Order Ticket */}
      <div className="rounded-lg border border-slate-800 bg-[#0f1621] p-3">
        <div className="flex items-center justify-between border-b border-slate-800 pb-2">
          <span className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-200">
            <ArrowRightLeft className="h-3.5 w-3.5 text-emerald-400" />
            Jupiter Swap V2 Ticket
          </span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
            Mainnet
          </span>
        </div>

        <dl className="mt-2.5 space-y-1.5 font-mono text-[11px]">
          <div className="flex justify-between">
            <dt className="text-slate-400">Pay (USDC)</dt>
            <dd className="font-semibold text-slate-100 tabular-nums">
              ${userSizeUsd.toLocaleString("en-US")} USDC
            </dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-400">Buy Token</dt>
            <dd className="font-semibold text-cyan-300">${tokenSymbol}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-400">Delay / Horizon</dt>
            <dd className="text-slate-200">
              +{activeDelaySec === 300 ? "5m" : `${activeDelaySec}s`} · {horizon}
            </dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-400">Max Slippage</dt>
            <dd className="text-slate-200 tabular-nums">{slippageBps} bps</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-400">Pre-Sign Guard</dt>
            <dd className="text-emerald-400">feePayer + 0 drain checks</dd>
          </div>
        </dl>

        {/* Manual Risk Override Toggle (ONLY when BLOCKED & routable) */}
        {isBlocked && edgeGate?.routable ? (
          <label className="mt-3 flex cursor-pointer items-start gap-2 rounded border border-rose-500/40 bg-rose-500/10 p-2.5 text-[11px] text-rose-200">
            <input
              type="checkbox"
              checked={overrideConfirmed}
              onChange={(e) => setOverrideConfirmed(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 accent-rose-500"
            />
            <span>
              <strong className="font-mono text-rose-300">Manual Risk Override:</strong>{" "}
              I acknowledge Edge Gate is BLOCKED (Net EV ≤ 0 or critical risk) and explicitly override server-side 409 gating.
            </span>
          </label>
        ) : null}

        <button
          type="button"
          disabled={!canExecute}
          onClick={() => void handleExecuteSwap()}
          className={`mt-3 flex w-full items-center justify-center gap-2 rounded px-3 py-2.5 font-mono text-xs font-semibold transition ${
            !canExecute
              ? "cursor-not-allowed border border-slate-700 bg-slate-800/70 text-slate-500"
              : isBlocked
                ? "border border-rose-500/60 bg-rose-600/80 text-white hover:bg-rose-500"
                : isWarn
                  ? "border border-amber-500/60 bg-amber-600/80 text-slate-950 hover:bg-amber-500"
                  : "border border-emerald-400/60 bg-emerald-500 text-slate-950 hover:bg-emerald-400"
          }`}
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
          <p className="mt-2 text-center font-mono text-[10px] text-slate-500">
            Connect wallet above to build, verify, sign &amp; submit swap
          </p>
        ) : !wallet?.signTransaction ? (
          <p className="mt-2 text-center font-mono text-[10px] text-amber-300">
            Connected wallet does not support solana:signTransaction (use Phantom, Solflare, or Backpack).
          </p>
        ) : null}

        {swapError ? (
          <div className="mt-2.5 rounded border border-rose-500/40 bg-rose-500/10 p-2 font-mono text-[11px] text-rose-200">
            <div>{swapError}</div>
            {failedSolscanUrl ? (
              <a
                href={failedSolscanUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-flex items-center gap-1 text-[10px] text-cyan-300 underline hover:text-cyan-200"
              >
                <span>Inspect Failed Tx on Solscan</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            ) : null}
          </div>
        ) : null}

        {receipt ? (
          <div className="mt-3 rounded border border-emerald-500/40 bg-emerald-500/10 p-2.5 font-mono text-[11px] text-emerald-200">
            <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
              <CheckCircle2 className="h-4 w-4" />
              <span>Swap {receipt.status}</span>
            </div>
            <div className="mt-1 space-y-0.5 text-[10px] text-emerald-100/90">
              <div>
                Verified feePayer: {shorten(receipt.feePayer, 5, 5)} ({receipt.instructionCount} ixs)
              </div>
              {receipt.slot ? <div>Slot: {receipt.slot}</div> : null}
              {receipt.solscanUrl && receipt.signature ? (
                <a
                  href={receipt.solscanUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1 inline-flex items-center gap-1 text-cyan-300 underline hover:text-cyan-200"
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
