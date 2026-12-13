import { safeFiniteNumber } from "./math/guards";
import {
  computeRoundTripCost,
  usdToUsdcBaseUnits,
  type QuoteLadderPoint,
} from "./math/sizing";
import {
  normalizeSolanaMint,
  STANDARD_SIZE_LADDER_USD,
  USDC_MINT,
} from "./presets";
import { isValidSolanaAddress } from "./security/schemas";

export const JUPITER_SWAP_V2_BASE_URL = "https://api.jup.ag/swap/v2";
export const MAX_QUOTE_CURVE_JUPITER_CALLS = 12;
export const MAX_JUPITER_PHYSICAL_CALLS = 24;
const UNSIGNED_INT_STRING_REGEX = /^\d+$/;
const BASE58_SIGNATURE_REGEX = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const ORDER_FETCH_TIMEOUT_MS = 8_000;
const EXECUTE_FETCH_TIMEOUT_MS = 20_000;

function assertServerOnly(): void {
  if (typeof window !== "undefined") {
    throw new Error("jupiter.ts must only be imported on the server.");
  }
}

export class JupiterApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(`Jupiter Swap V2 error (${status} / ${code}): ${message}`);
    this.name = "JupiterApiError";
    this.status = status;
    this.code = code;
  }
}

export interface JupiterRoutePlanStep {
  readonly percent?: number;
  readonly bps?: number;
  readonly usdValue?: number;
  readonly swapInfo?: {
    readonly ammKey?: string;
    readonly label?: string;
    readonly inputMint?: string;
    readonly outputMint?: string;
    readonly inAmount?: string;
    readonly outAmount?: string;
  };
}

export interface JupiterOrderResponse {
  readonly requestId: string | null;
  readonly inputMint: string;
  readonly outputMint: string;
  readonly inAmount: string;
  readonly outAmount: string;
  readonly otherAmountThreshold: string | null;
  readonly slippageBps: number | null;
  readonly priceImpactPct: number | null;
  readonly routePlan: readonly JupiterRoutePlanStep[];
  readonly transaction: string | null;
  readonly router: string | null;
  readonly swapType: string | null;
  readonly gasless: boolean;
  readonly signatureFeePayer: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

export interface JupiterExecuteResponse {
  readonly status: string;
  readonly signature: string | null;
  readonly slot: string | number | null;
  readonly solscanUrl: string | null;
  readonly error: string | null;
  readonly code: number | string | null;
}

export interface JupiterClientOptions {
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly maxCalls?: number;
  readonly fetchImpl?: typeof fetch;
}

function isNoRoutesResponse(
  status: number,
  body: Record<string, unknown> | null,
  hasTaker: boolean
): boolean {
  const errCode = String(body?.errorCode ?? body?.code ?? "").toUpperCase();
  const errMsg = String(body?.errorMessage ?? body?.error ?? "").toUpperCase();
  const matchesNoRouteText =
    errCode.includes("NO_ROUTE") ||
    errCode.includes("ROUTE_NOT_FOUND") ||
    errCode.includes("COULD_NOT_FIND_ANY_ROUTE") ||
    errMsg.includes("NO ROUTE") ||
    errMsg.includes("COULD NOT FIND ANY ROUTE");

  if (status === 404 || matchesNoRouteText) {
    return true;
  }

  // Only treat generic 400 as NO_ROUTES_FOUND on read-only quote ladder calls (no taker);
  // when taker is supplied, preserve specific upstream 400 errors (e.g. insufficient funds).
  if (status === 400 && !hasTaker) {
    return true;
  }

  return false;
}

function isRetryableOrTransientError(err: unknown): boolean {
  if (err instanceof JupiterApiError) {
    return (
      err.status === 401 ||
      err.status === 403 ||
      err.status === 429 ||
      err.status >= 500
    );
  }
  return err instanceof Error;
}

function parseNonZeroErrorCode(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 && trimmed !== "0" ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value) && value !== 0) {
    return String(value);
  }
  return null;
}

const LADDER_MAX_CONCURRENCY = 2;
const LADDER_PACE_MS = 180;
const LADDER_MAX_RETRIES = 2;

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  paceMs: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let firstError: unknown = null;
  let failed = false;

  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  const workers = Array.from({ length: workerCount }, async (_, workerIdx) => {
    if (workerIdx > 0 && paceMs > 0) {
      await new Promise((r) => setTimeout(r, workerIdx * paceMs));
    }
    let handled = 0;
    while (!failed) {
      const current = nextIndex;
      if (current >= items.length) return;
      nextIndex += 1;
      if (handled > 0 && paceMs > 0) {
        await new Promise((r) => setTimeout(r, paceMs));
      }
      handled += 1;
      try {
        results[current] = await fn(items[current]!, current);
      } catch (err) {
        if (!failed) {
          failed = true;
          firstError = err;
        }
        return;
      }
    }
  });

  await Promise.all(workers);
  if (failed) {
    throw firstError;
  }
  return results;
}

/**
 * Typed server-only Jupiter Swap V2 client with BigInt base-unit scaling,
 * Wave 1 + Wave 2 bounded-concurrency 2-leg round-trip quote ladder, and call counter.
 */
export class JupiterClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly maxCalls: number;
  private readonly fetchImpl: typeof fetch;
  private callCount = 0;

  constructor(options: JupiterClientOptions = {}) {
    assertServerOnly();
    const key = options.apiKey ?? process.env.JUPITER_API_KEY ?? "";
    if (!key) {
      throw new Error("Missing server environment variable JUPITER_API_KEY");
    }
    this.apiKey = key;
    this.baseUrl = options.baseUrl ?? JUPITER_SWAP_V2_BASE_URL;
    this.maxCalls = options.maxCalls ?? MAX_JUPITER_PHYSICAL_CALLS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  get callsUsed(): number {
    return this.callCount;
  }

  async getOrder(params: {
    inputMint: string;
    outputMint: string;
    amount: bigint | string;
    slippageBps: number;
    taker?: string;
    maxRetries?: number;
  }): Promise<{ ok: true; order: JupiterOrderResponse } | { ok: false; errorCode: string; errorMessage: string }> {
    const qs = new URLSearchParams({
      inputMint: normalizeSolanaMint(params.inputMint),
      outputMint: normalizeSolanaMint(params.outputMint),
      amount: typeof params.amount === "bigint" ? params.amount.toString() : params.amount,
      slippageBps: String(Math.floor(params.slippageBps)),
    });
    if (params.taker) {
      qs.set("taker", params.taker);
    }

    const url = `${this.baseUrl}/order?${qs.toString()}`;
    const maxRetries = params.maxRetries ?? 4;
    let res: Response | null = null;
    let body: Record<string, unknown> | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (this.callCount >= this.maxCalls) {
        throw new JupiterApiError(
          429,
          "JUPITER_BUDGET_EXCEEDED",
          `Jupiter physical HTTP call budget exceeded (max ${this.maxCalls} calls).`
        );
      }
      this.callCount += 1;
      res = await this.fetchImpl(url, {
        method: "GET",
        headers: {
          "x-api-key": this.apiKey,
          accept: "application/json",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(ORDER_FETCH_TIMEOUT_MS),
      });

      body = (await res.json().catch(() => null)) as Record<string, unknown> | null;

      if (res.ok) {
        break;
      }

      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < maxRetries) {
        const retryAfterHeader = res.headers.get("retry-after");
        const retryAfter =
          retryAfterHeader !== null ? Number(retryAfterHeader) : Number.NaN;
        const jitterMs = Math.floor(Math.random() * 200);
        const defaultBackoff =
          res.status === 429 && retryAfterHeader === null
            ? Math.min(1_200 * 2 ** attempt, 4_000) + jitterMs
            : 500 * 2 ** attempt + jitterMs;
        const backoffMs =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 4_000)
            : defaultBackoff;
        await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }
      break;
    }

    if (!res) {
      throw new JupiterApiError(502, "UPSTREAM_ERROR", "No response from Jupiter Swap V2");
    }

    if (!res.ok) {
      if (isNoRoutesResponse(res.status, body, Boolean(params.taker))) {
        return {
          ok: false,
          errorCode: "NO_ROUTES_FOUND",
          errorMessage: String(
            body?.errorMessage ?? body?.error ?? "No routes found on Jupiter Swap V2"
          ),
        };
      }
      if (res.status === 400 && params.taker) {
        return {
          ok: false,
          errorCode:
            parseNonZeroErrorCode(body?.errorCode ?? body?.code) ?? "ORDER_REJECTED",
          errorMessage: String(
            body?.errorMessage ?? body?.error ?? "Jupiter rejected swap order request"
          ),
        };
      }
      throw new JupiterApiError(
        res.status,
        String(body?.errorCode ?? body?.code ?? "UPSTREAM_ERROR"),
        String(body?.errorMessage ?? body?.error ?? res.statusText)
      );
    }

    if (!body) {
      return {
        ok: false,
        errorCode: "NO_ROUTES_FOUND",
        errorMessage: "Empty response from Jupiter Swap V2 /order",
      };
    }

    const inAmount = typeof body.inAmount === "string" ? body.inAmount.trim() : null;
    const outAmount = typeof body.outAmount === "string" ? body.outAmount.trim() : null;
    const parsedIn =
      inAmount && UNSIGNED_INT_STRING_REGEX.test(inAmount) ? BigInt(inAmount) : null;
    const parsedOut =
      outAmount && UNSIGNED_INT_STRING_REGEX.test(outAmount) ? BigInt(outAmount) : null;

    if (
      !inAmount ||
      !outAmount ||
      parsedIn === null ||
      parsedIn <= 0n ||
      parsedOut === null ||
      parsedOut <= 0n
    ) {
      return {
        ok: false,
        errorCode: parseNonZeroErrorCode(body.errorCode ?? body.code) ?? "NO_ROUTES_FOUND",
        errorMessage: String(
          body.errorMessage ?? body.error ?? "Jupiter returned zero or invalid inAmount/outAmount"
        ),
      };
    }

    const rawInputMint =
      typeof body.inputMint === "string" && body.inputMint.trim().length > 0
        ? body.inputMint.trim()
        : null;
    const rawOutputMint =
      typeof body.outputMint === "string" && body.outputMint.trim().length > 0
        ? body.outputMint.trim()
        : null;

    if (!rawInputMint || !rawOutputMint) {
      return {
        ok: false,
        errorCode: "ORDER_QUOTE_MISMATCH",
        errorMessage: "Jupiter /order response is missing inputMint or outputMint.",
      };
    }

    const rawSignatureFeePayer =
      typeof body.signatureFeePayer === "string" &&
      isValidSolanaAddress(body.signatureFeePayer.trim())
        ? body.signatureFeePayer.trim()
        : null;

    return {
      ok: true,
      order: {
        requestId: typeof body.requestId === "string" ? body.requestId : null,
        inputMint: rawInputMint,
        outputMint: rawOutputMint,
        inAmount,
        outAmount,
        otherAmountThreshold:
          typeof body.otherAmountThreshold === "string"
            ? body.otherAmountThreshold.trim()
            : null,
        slippageBps: safeFiniteNumber(body.slippageBps),
        priceImpactPct: safeFiniteNumber(body.priceImpactPct),
        routePlan: Array.isArray(body.routePlan)
          ? (body.routePlan as JupiterRoutePlanStep[])
          : [],
        transaction:
          typeof body.transaction === "string" && body.transaction.length > 0
            ? body.transaction
            : null,
        router: typeof body.router === "string" ? body.router : null,
        swapType: typeof body.swapType === "string" ? body.swapType : null,
        gasless: Boolean(body.gasless),
        signatureFeePayer: rawSignatureFeePayer,
        errorCode: parseNonZeroErrorCode(body.errorCode),
        errorMessage:
          typeof body.errorMessage === "string" && body.errorMessage.trim().length > 0
            ? body.errorMessage.trim()
            : null,
      },
    };
  }

  /**
   * Executes a single 2-leg round-trip quote (USDC -> mint -> USDC = 2 calls)
   * so custom/dust sizes ($1, $2, etc.) can merge into an already cached standard
   * ladder without re-quoting all 5 standard sizes.
   */
  async fetchSingleRoundTripPoint(params: {
    mint: string;
    sizeUsd: number;
    slippageBps: number;
    maxRetries?: number;
  }): Promise<{
    readonly point: QuoteLadderPoint;
    readonly jupiterCalls: number;
  }> {
    const normalizedMint = normalizeSolanaMint(params.mint);
    const sizeUsd = Math.round(params.sizeUsd * 100) / 100;
    const inAmountUsdc = usdToUsdcBaseUnits(sizeUsd);
    const retries = params.maxRetries ?? 3;

    let buyRes:
      | { ok: true; order: JupiterOrderResponse }
      | { ok: false; errorCode: string; errorMessage: string };
    try {
      buyRes = await this.getOrder({
        inputMint: USDC_MINT,
        outputMint: normalizedMint,
        amount: inAmountUsdc,
        slippageBps: params.slippageBps,
        maxRetries: retries,
      });
    } catch (err) {
      if (isRetryableOrTransientError(err)) {
        throw err;
      }
      buyRes = {
        ok: false,
        errorCode: "NO_ROUTES_FOUND",
        errorMessage: "Buy quote failed",
      };
    }

    if (!buyRes.ok) {
      return {
        point: {
          sizeUsd,
          routable: false,
          rtCost: null,
          inAmountUsdc: inAmountUsdc.toString(),
          errorCode: buyRes.errorCode,
        },
        jupiterCalls: this.callsUsed,
      };
    }

    const outAmountToken = buyRes.order.outAmount;
    try {
      const sellRes = await this.getOrder({
        inputMint: normalizedMint,
        outputMint: USDC_MINT,
        amount: outAmountToken,
        slippageBps: params.slippageBps,
        maxRetries: retries,
      });

      if (!sellRes.ok) {
        return {
          point: {
            sizeUsd,
            routable: false,
            rtCost: null,
            inAmountUsdc: inAmountUsdc.toString(),
            outAmountToken,
            buyPriceImpactPct: buyRes.order.priceImpactPct,
            errorCode: sellRes.errorCode,
          },
          jupiterCalls: this.callsUsed,
        };
      }

      const rtCost = computeRoundTripCost(inAmountUsdc, sellRes.order.outAmount);
      return {
        point: {
          sizeUsd,
          routable: true,
          rtCost,
          inAmountUsdc: inAmountUsdc.toString(),
          outAmountToken,
          outAmountBackUsdc: sellRes.order.outAmount,
          buyPriceImpactPct: buyRes.order.priceImpactPct,
          sellPriceImpactPct: sellRes.order.priceImpactPct,
          errorCode: null,
        },
        jupiterCalls: this.callsUsed,
      };
    } catch (err) {
      if (isRetryableOrTransientError(err)) {
        throw err;
      }
      return {
        point: {
          sizeUsd,
          routable: false,
          rtCost: null,
          inAmountUsdc: inAmountUsdc.toString(),
          outAmountToken,
          buyPriceImpactPct: buyRes.order.priceImpactPct,
          errorCode: "NO_ROUTES_FOUND",
        },
        jupiterCalls: this.callsUsed,
      };
    }
  }

  /**
   * Executes the 2-wave parallel round-trip quote ladder (<= 12 calls total):
   * - Ladder: {$250, $1_000, $5_000, $15_000, $50_000} (+ userSizeUsd if not present)
   * - Wave 1 (bounded concurrency): USDC(S) -> mint(Q) in exact BigInt USDC base units
   * - Wave 2 (bounded concurrency): mint(Q) -> USDC(S_back) using exact Wave 1 outAmount
   * - RT_cost(S) = (S - S_back) / S computed via BigInt
   */
  async fetchRoundTripLadder(params: {
    mint: string;
    userSizeUsd: number;
    slippageBps: number;
  }): Promise<{
    readonly ladder: readonly QuoteLadderPoint[];
    readonly jupiterCalls: number;
    readonly unroutableCount: number;
  }> {
    const normalizedMint = normalizeSolanaMint(params.mint);
    const sizeSet = new Set<number>(STANDARD_SIZE_LADDER_USD);
    const roundedUserSize = Math.round(params.userSizeUsd * 100) / 100;
    sizeSet.add(roundedUserSize);

    const sizes = Array.from(sizeSet).sort((a, b) => a - b);
    const isExtendedLadder = sizes.length > STANDARD_SIZE_LADDER_USD.length;
    const waveRetries = isExtendedLadder ? 3 : LADDER_MAX_RETRIES;

    // Wave 1 (bounded concurrency to avoid Jupiter burst 429s): Buy leg USDC(S) -> mint(Q)
    const wave1 = await mapWithConcurrency(
      sizes,
      LADDER_MAX_CONCURRENCY,
      LADDER_PACE_MS,
      async (sizeUsd) => {
        const inAmountUsdc = usdToUsdcBaseUnits(sizeUsd);
        try {
          const buyRes = await this.getOrder({
            inputMint: USDC_MINT,
            outputMint: normalizedMint,
            amount: inAmountUsdc,
            slippageBps: params.slippageBps,
            maxRetries: waveRetries,
          });
          return { sizeUsd, inAmountUsdc, buyRes };
        } catch (err) {
          if (isRetryableOrTransientError(err)) {
            throw err;
          }
          return {
            sizeUsd,
            inAmountUsdc,
            buyRes: {
              ok: false as const,
              errorCode: "NO_ROUTES_FOUND",
              errorMessage: "Buy quote failed",
            },
          };
        }
      }
    );

    // On cold 6-size ladders (12 calls > Jupiter's 10-call burst bucket), allow a brief
    // token-bucket refill pause before Wave 2 so calls 11-12 succeed cleanly.
    if (isExtendedLadder) {
      await new Promise((r) => setTimeout(r, 1_200));
    }

    // Wave 2 (bounded concurrency): Sell leg mint(Q) -> USDC(S_back) using exact Wave 1 outAmount
    const ladder = await mapWithConcurrency(
      wave1,
      LADDER_MAX_CONCURRENCY,
      LADDER_PACE_MS,
      async (leg1): Promise<QuoteLadderPoint> => {
        if (!leg1.buyRes.ok) {
          return {
            sizeUsd: leg1.sizeUsd,
            routable: false,
            rtCost: null,
            inAmountUsdc: leg1.inAmountUsdc.toString(),
            errorCode: leg1.buyRes.errorCode,
          };
        }

        const outAmountToken = leg1.buyRes.order.outAmount;
        try {
          const sellRes = await this.getOrder({
            inputMint: normalizedMint,
            outputMint: USDC_MINT,
            amount: outAmountToken,
            slippageBps: params.slippageBps,
            maxRetries: waveRetries,
          });

          if (!sellRes.ok) {
            return {
              sizeUsd: leg1.sizeUsd,
              routable: false,
              rtCost: null,
              inAmountUsdc: leg1.inAmountUsdc.toString(),
              outAmountToken,
              buyPriceImpactPct: leg1.buyRes.order.priceImpactPct,
              errorCode: sellRes.errorCode,
            };
          }

          const rtCost = computeRoundTripCost(
            leg1.inAmountUsdc,
            sellRes.order.outAmount
          );

          return {
            sizeUsd: leg1.sizeUsd,
            routable: true,
            rtCost,
            inAmountUsdc: leg1.inAmountUsdc.toString(),
            outAmountToken,
            outAmountBackUsdc: sellRes.order.outAmount,
            buyPriceImpactPct: leg1.buyRes.order.priceImpactPct,
            sellPriceImpactPct: sellRes.order.priceImpactPct,
            errorCode: null,
          };
        } catch (err) {
          if (isRetryableOrTransientError(err)) {
            throw err;
          }
          return {
            sizeUsd: leg1.sizeUsd,
            routable: false,
            rtCost: null,
            inAmountUsdc: leg1.inAmountUsdc.toString(),
            outAmountToken,
            buyPriceImpactPct: leg1.buyRes.order.priceImpactPct,
            errorCode: "NO_ROUTES_FOUND",
          };
        }
      }
    );

    const unroutableCount = ladder.filter((pt) => !pt.routable).length;

    return {
      ladder,
      jupiterCalls: this.callsUsed,
      unroutableCount,
    };
  }

  async executeOrder(params: {
    requestId: string;
    signedTransaction: string;
  }): Promise<JupiterExecuteResponse> {
    this.callCount += 1;
    const url = `${this.baseUrl}/execute`;
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        "x-api-key": this.apiKey,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        requestId: params.requestId,
        signedTransaction: params.signedTransaction,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(EXECUTE_FETCH_TIMEOUT_MS),
    });

    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      throw new JupiterApiError(
        res.status,
        String(body?.code ?? body?.errorCode ?? "EXECUTE_FAILED"),
        String(body?.error ?? body?.errorMessage ?? res.statusText)
      );
    }

    const rawSig =
      typeof body?.signature === "string" ? body.signature.trim() : "";
    const signature = BASE58_SIGNATURE_REGEX.test(rawSig) ? rawSig : null;

    return {
      status: typeof body?.status === "string" ? body.status : "Unknown",
      signature,
      slot:
        typeof body?.slot === "string" || typeof body?.slot === "number"
          ? body.slot
          : null,
      solscanUrl: signature ? `https://solscan.io/tx/${signature}` : null,
      error: typeof body?.error === "string" ? body.error : null,
      code:
        typeof body?.code === "number" || typeof body?.code === "string"
          ? body.code
          : null,
    };
  }
}
