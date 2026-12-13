"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DecayCurveResult } from "@/lib/math/decay";
import { evaluateEdgeGate, type EdgeGateEvaluation } from "@/lib/math/sizing";
import {
  findPresetByMint,
  normalizeSolanaMint,
  TOKEN_PRESETS,
  USDC_MINT,
  type ExecutableDelaySec,
  type HoldHorizon,
} from "@/lib/presets";
import { isValidSolanaAddress } from "@/lib/security/address";
import type { AuditResponse } from "@/lib/services/audit-service";
import type { QuoteCurveResponse } from "@/lib/services/quote-service";

export interface VisitedTokenSnapshot {
  readonly mint: string;
  readonly symbol: string;
  readonly priceUsd: number | null;
  readonly reserveInUsd: number | null;
}

export interface UseHalveraWorkbenchOptions {
  readonly initialMint?: string;
  readonly initialSizeUsd?: number;
  readonly initialDelaySec?: ExecutableDelaySec;
  readonly initialHorizon?: HoldHorizon;
  readonly initialSlippageBps?: number;
}

export interface UseHalveraWorkbenchResult {
  readonly activeMint: string;
  readonly normalizedActiveMint: string;
  readonly mintInput: string;
  readonly mintInputError: string | null;
  readonly userSizeUsd: number;
  readonly activeDelaySec: ExecutableDelaySec;
  readonly horizon: HoldHorizon;
  readonly slippageBps: number;
  readonly audit: AuditResponse | null;
  readonly quoteCurve: QuoteCurveResponse | null;
  readonly auditLoading: boolean;
  readonly quoteLoading: boolean;
  readonly loading: boolean;
  readonly errorMsg: string | null;
  readonly activeCurve: DecayCurveResult | null;
  readonly activeDelayBucket: DecayCurveResult["buckets"][number] | null;
  readonly edgeGate: EdgeGateEvaluation | null;
  readonly tokenSymbol: string;
  readonly visitedSnapshots: Readonly<Record<string, VisitedTokenSnapshot>>;
  readonly setMintInput: (value: string) => void;
  readonly clearMintInputError: () => void;
  readonly setUserSizeUsd: (sizeUsd: number) => void;
  readonly setActiveDelaySec: (delaySec: ExecutableDelaySec) => void;
  readonly setHorizon: (horizon: HoldHorizon) => void;
  readonly setSlippageBps: (slippageBps: number) => void;
  readonly selectPreset: (mint: string) => void;
  readonly submitMint: (overrideMint?: string) => boolean;
  readonly requote: (sizeUsdOverride?: number) => void;
  readonly refresh: () => void;
}

/**
 * Headless state, data-fetching, and deterministic math hook for the Halvera workbench.
 * Keeps all /api/audit + /api/quote-curve orchestration, race guards, out-of-ladder
 * dust auto-quoting, and <1ms client recomputation cleanly decoupled from UI components.
 */
export function useHalveraWorkbench(
  options: UseHalveraWorkbenchOptions = {}
): UseHalveraWorkbenchResult {
  const defaultMint = options.initialMint ?? TOKEN_PRESETS[0]!.mint;

  const [activeMint, setActiveMint] = useState<string>(defaultMint);
  const [mintInput, setMintInputState] = useState<string>(defaultMint);
  const [mintInputError, setMintInputError] = useState<string | null>(null);

  const [userSizeUsd, setUserSizeUsd] = useState<number>(
    options.initialSizeUsd ?? 1_000
  );
  const [activeDelaySec, setActiveDelaySec] = useState<ExecutableDelaySec>(
    options.initialDelaySec ?? 15
  );
  const [horizon, setHorizon] = useState<HoldHorizon>(
    options.initialHorizon ?? "1h"
  );
  const [slippageBps, setSlippageBps] = useState<number>(
    options.initialSlippageBps ?? 50
  );

  const [audit, setAudit] = useState<AuditResponse | null>(null);
  const [quoteCurve, setQuoteCurve] = useState<QuoteCurveResponse | null>(null);
  const [auditLoading, setAuditLoading] = useState<boolean>(true);
  const [quoteLoading, setQuoteLoading] = useState<boolean>(true);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [visitedSnapshots, setVisitedSnapshots] = useState<
    Record<string, VisitedTokenSnapshot>
  >({});

  const auditAbortRef = useRef<AbortController | null>(null);
  const quoteAbortRef = useRef<AbortController | null>(null);
  const userSizeUsdRef = useRef<number>(userSizeUsd);
  const lastAutoQuotedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    userSizeUsdRef.current = userSizeUsd;
  }, [userSizeUsd]);

  const fetchAudit = useCallback(
    async (mint: string, initialHorizon: HoldHorizon) => {
      auditAbortRef.current?.abort();
      const controller = new AbortController();
      auditAbortRef.current = controller;
      setAuditLoading(true);
      setAuditError(null);

      try {
        const res = await fetch(
          `/api/audit?mint=${encodeURIComponent(mint)}&horizon=${initialHorizon}`,
          { signal: controller.signal }
        );
        const json = (await res.json()) as AuditResponse & { error?: string };
        if (!res.ok) {
          throw new Error(
            json.error ?? `Audit request failed (HTTP ${res.status})`
          );
        }
        setAudit(json);
        setAuditError(null);
        const normMint = normalizeSolanaMint(json.mint);
        setVisitedSnapshots((prev) => ({
          ...prev,
          [normMint]: {
            mint: normMint,
            symbol: json.token.symbol.toUpperCase(),
            priceUsd: json.primaryPool?.tokenPriceUsd ?? null,
            reserveInUsd: json.primaryPool?.reserveInUsd ?? null,
          },
        }));
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setAuditError(
          err instanceof Error
            ? err.message
            : "Failed to load CoinGecko audit."
        );
      } finally {
        if (!controller.signal.aborted) {
          setAuditLoading(false);
        }
      }
    },
    []
  );

  const fetchQuoteCurve = useCallback(
    async (mint: string, sizeUsd: number, bps: number) => {
      quoteAbortRef.current?.abort();
      const controller = new AbortController();
      quoteAbortRef.current = controller;
      setQuoteLoading(true);
      setQuoteError(null);

      try {
        const res = await fetch(
          `/api/quote-curve?mint=${encodeURIComponent(mint)}&userSizeUsd=${encodeURIComponent(
            String(sizeUsd)
          )}&slippageBps=${bps}`,
          { signal: controller.signal }
        );
        const json = (await res.json()) as QuoteCurveResponse & {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(
            json.error ?? `Quote curve failed (HTTP ${res.status})`
          );
        }
        setQuoteCurve(json);
        setQuoteError(null);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setQuoteError(
          err instanceof Error
            ? err.message
            : "Failed to load Jupiter quotes."
        );
      } finally {
        if (!controller.signal.aborted) {
          setQuoteLoading(false);
        }
      }
    },
    []
  );

  // Fetch audit & quote curve in parallel when mint or slippage changes (zero waterfall)
  useEffect(() => {
    void fetchAudit(activeMint, "1h");
  }, [activeMint, fetchAudit]);

  useEffect(() => {
    lastAutoQuotedKeyRef.current = null;
    void fetchQuoteCurve(activeMint, userSizeUsdRef.current, slippageBps);
  }, [activeMint, slippageBps, fetchQuoteCurve]);

  const setMintInput = useCallback((value: string) => {
    setMintInputState(value);
    setMintInputError(null);
  }, []);

  const clearMintInputError = useCallback(() => {
    setMintInputError(null);
  }, []);

  const selectPreset = useCallback((mint: string) => {
    setMintInputState(mint);
    setMintInputError(null);
    setActiveMint(mint);
  }, []);

  const submitMint = useCallback(
    (overrideMint?: string): boolean => {
      const cleaned = (overrideMint ?? mintInput).trim();
      if (!isValidSolanaAddress(cleaned)) {
        setMintInputError(
          "Invalid Solana base58 mint address (32–44 chars, no 0/O/I/l)."
        );
        return false;
      }
      if (normalizeSolanaMint(cleaned) === USDC_MINT) {
        setMintInputError(
          "USDC is the quote currency — paste a target Solana SPL token mint to audit."
        );
        return false;
      }
      setMintInputState(cleaned);
      setMintInputError(null);
      setActiveMint(cleaned);
      return true;
    },
    [mintInput]
  );

  const requote = useCallback(
    (sizeUsdOverride?: number) => {
      const targetSize = sizeUsdOverride ?? userSizeUsd;
      const rounded = Math.round(targetSize * 100) / 100;
      lastAutoQuotedKeyRef.current = `${normalizeSolanaMint(activeMint)}:${rounded}:${slippageBps}`;
      void fetchQuoteCurve(activeMint, rounded, slippageBps);
    },
    [activeMint, userSizeUsd, slippageBps, fetchQuoteCurve]
  );

  const refresh = useCallback(() => {
    void fetchAudit(activeMint, horizon);
    void fetchQuoteCurve(activeMint, userSizeUsd, slippageBps);
  }, [activeMint, horizon, userSizeUsd, slippageBps, fetchAudit, fetchQuoteCurve]);

  // Strictly match audit & quoteCurve to activeMint + slippageBps so cross-token
  // async races or upstream errors can never evaluate Token A's edge for Token B.
  const normalizedActiveMint = useMemo(
    () => normalizeSolanaMint(activeMint),
    [activeMint]
  );

  const matchedAudit = useMemo(() => {
    if (!audit) return null;
    return normalizeSolanaMint(audit.mint) === normalizedActiveMint
      ? audit
      : null;
  }, [audit, normalizedActiveMint]);

  const matchedQuoteCurve = useMemo(() => {
    if (!quoteCurve) return null;
    return normalizeSolanaMint(quoteCurve.mint) === normalizedActiveMint &&
      quoteCurve.slippageBps === slippageBps
      ? quoteCurve
      : null;
  }, [quoteCurve, normalizedActiveMint, slippageBps]);

  // Auto-quote out-of-ladder sizes (e.g. $1-$2 dust swaps or >$50k) with 350ms debounce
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

  // Instant <1ms client recomputation when toggling delay, horizon, or sliding position size
  const activeCurve = useMemo(() => {
    if (!matchedAudit) return null;
    return matchedAudit.curvesByHorizon[horizon] ?? matchedAudit.activeCurve;
  }, [matchedAudit, horizon]);

  const activeDelayBucket = useMemo(() => {
    if (!activeCurve) return null;
    return (
      activeCurve.buckets.find((b) => b.delaySec === activeDelaySec) ?? null
    );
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
  }, [
    activeCurve,
    activeDelayBucket,
    matchedQuoteCurve,
    userSizeUsd,
    matchedAudit?.risk,
  ]);

  const tokenSymbol = (
    matchedAudit?.token.symbol ??
    findPresetByMint(normalizedActiveMint)?.symbol ??
    normalizedActiveMint.slice(0, 6)
  ).toUpperCase();

  const errorMsg = auditError ?? quoteError;

  return {
    activeMint,
    normalizedActiveMint,
    mintInput,
    mintInputError,
    userSizeUsd,
    activeDelaySec,
    horizon,
    slippageBps,
    audit: matchedAudit,
    quoteCurve: matchedQuoteCurve,
    auditLoading,
    quoteLoading,
    loading: auditLoading || quoteLoading,
    errorMsg,
    activeCurve,
    activeDelayBucket,
    edgeGate,
    tokenSymbol,
    visitedSnapshots,
    setMintInput,
    clearMintInputError,
    setUserSizeUsd,
    setActiveDelaySec,
    setHorizon,
    setSlippageBps,
    selectPreset,
    submitMint,
    requote,
    refresh,
  };
}
