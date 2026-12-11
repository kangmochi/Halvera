"use client";

import {
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
} from "@solana/kit";
import { useWalletConnection } from "@solana/react-hooks";
import { useCallback, useEffect, useState } from "react";
import {
  usdToUsdcBaseUnits,
  type EdgeGateEvaluation,
  type EdgeGateState,
} from "@/lib/math/sizing";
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

export type SwapPhase = "idle" | "preparing" | "signing" | "executing";

export interface SwapReceipt {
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

export interface UseHalveraSwapParams {
  readonly mint: string;
  readonly userSizeUsd: number;
  readonly activeDelaySec: ExecutableDelaySec;
  readonly horizon: HoldHorizon;
  readonly slippageBps: number;
  readonly edgeGate: EdgeGateEvaluation | null;
  readonly loading: boolean;
}

export interface UseHalveraSwapResult {
  readonly connectors: ReturnType<typeof useWalletConnection>["connectors"];
  readonly connect: ReturnType<typeof useWalletConnection>["connect"];
  readonly connectWallet: (connectorId: string) => Promise<void>;
  readonly disconnect: ReturnType<typeof useWalletConnection>["disconnect"];
  readonly connected: boolean;
  readonly connecting: boolean;
  readonly isReady: boolean;
  readonly canSignTransaction: boolean;
  readonly walletName: string | null;
  readonly takerAddress: string | null;
  readonly gateState: EdgeGateState;
  readonly isOpen: boolean;
  readonly isWarn: boolean;
  readonly isBlocked: boolean;
  readonly overrideConfirmed: boolean;
  readonly setOverrideConfirmed: (confirmed: boolean) => void;
  readonly canExecute: boolean;
  readonly phase: SwapPhase;
  readonly swapError: string | null;
  readonly failedSolscanUrl: string | null;
  readonly receipt: SwapReceipt | null;
  readonly executeSwap: () => Promise<void>;
}

/**
 * Headless Solana Wallet Standard & Jupiter Swap V2 execution hook.
 * Encapsulates all audited pre-sign / post-sign VersionedTransaction checks,
 * quote integrity checks, HMAC orderToken relay, Solscan URL validation,
 * and Manual Risk Override auto-reset so any UI design can stay 100% logic-free.
 */
export function useHalveraSwap({
  mint,
  userSizeUsd,
  activeDelaySec,
  horizon,
  slippageBps,
  edgeGate,
  loading,
}: UseHalveraSwapParams): UseHalveraSwapResult {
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
  const [phase, setPhase] = useState<SwapPhase>("idle");
  const [swapError, setSwapError] = useState<string | null>(null);
  const [failedSolscanUrl, setFailedSolscanUrl] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<SwapReceipt | null>(null);

  // Reset manual override and previous errors whenever trade parameters change
  useEffect(() => {
    setOverrideConfirmed(false);
    setSwapError(null);
    setFailedSolscanUrl(null);
  }, [mint, userSizeUsd, activeDelaySec, horizon, slippageBps]);

  const gateState: EdgeGateState = edgeGate?.state ?? "BLOCKED";
  const isBlocked = gateState === "BLOCKED";
  const isWarn = gateState === "WARN";
  const isOpen = gateState === "OPEN";
  const takerAddress = wallet?.account.address
    ? String(wallet.account.address)
    : null;
  const walletName = wallet?.connector?.name ?? null;
  const canSignTransaction = Boolean(wallet?.signTransaction);

  const connectWallet = useCallback(
    async (connectorId: string) => {
      setSwapError(null);
      try {
        await connect(connectorId);
      } catch (err) {
        setSwapError(
          err instanceof Error ? err.message : "Wallet connection cancelled."
        );
      }
    },
    [connect]
  );

  const canExecute =
    connected &&
    Boolean(takerAddress) &&
    canSignTransaction &&
    !loading &&
    phase === "idle" &&
    userSizeUsd >= 1 &&
    userSizeUsd <= 100_000 &&
    edgeGate !== null &&
    edgeGate.routable &&
    (!isBlocked || overrideConfirmed);

  const executeSwap = useCallback(async () => {
    if (!wallet || !takerAddress || !wallet.signTransaction) {
      setSwapError(
        "Connect a Wallet Standard Solana wallet (Phantom, Solflare, or Backpack) first."
      );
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
          orderJson.error ??
            `Order rejected (${orderJson.code ?? orderRes.status})`
        );
      }

      // 2. Client-side defense-in-depth quote & pre-sign transaction verification
      if (String(wallet.account.address) !== takerAddress) {
        throw new Error(
          "Connected wallet account changed while preparing order. Retry swap."
        );
      }

      if (
        !orderJson.inAmount ||
        !UNSIGNED_INT_REGEX.test(orderJson.inAmount) ||
        BigInt(orderJson.inAmount) !== requestedRawUsdc ||
        !orderJson.outAmount ||
        !UNSIGNED_INT_REGEX.test(orderJson.outAmount) ||
        BigInt(orderJson.outAmount) <= 0n
      ) {
        throw new Error(
          "Order quote amounts failed client-side integrity verification."
        );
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
        throw new Error(
          `Client pre-sign guard blocked tx: ${preSignCheck.reason}`
        );
      }

      // 3. Client-side Wallet Standard signing using @solana/kit (0 client RPC calls)
      setPhase("signing");
      const rawBytes = getBase64Encoder().encode(orderJson.transaction);
      const decodedTx = getTransactionDecoder().decode(rawBytes);
      const signedTx = (await wallet.signTransaction(
        decodedTx as never
      )) as unknown as {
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
        throw new Error(
          `Client post-sign guard blocked tx: ${postSignCheck.reason}`
        );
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
      setSwapError(
        err instanceof Error ? err.message : "Swap execution failed."
      );
    } finally {
      setPhase("idle");
    }
  }, [
    wallet,
    takerAddress,
    userSizeUsd,
    mint,
    activeDelaySec,
    horizon,
    slippageBps,
    isBlocked,
    overrideConfirmed,
  ]);

  return {
    connectors,
    connect,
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
  };
}
