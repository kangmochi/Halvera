import { NextRequest, NextResponse } from "next/server";
import { JupiterApiError, JupiterClient } from "@/lib/jupiter";
import { evaluateEdgeGate, usdToUsdcBaseUnits } from "@/lib/math/sizing";
import { normalizeSolanaMint, USDC_MINT } from "@/lib/presets";
import {
  computeTransactionBinding,
  signOrderToken,
} from "@/lib/security/order-token";
import {
  buildRateLimitHeaders,
  extractClientIp,
  swapOrderRateLimiter,
} from "@/lib/security/rate-limit";
import {
  formatValidationError,
  swapOrderBodySchema,
} from "@/lib/security/schemas";
import {
  JITO_MAX_TIP_LAMPORTS,
  JITO_TIP_ACCOUNTS,
  verifySwapTransaction,
} from "@/lib/security/tx-verify";
import { runTokenAudit } from "@/lib/services/audit-service";
import { runQuoteCurve } from "@/lib/services/quote-service";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

const MAX_ORDER_BODY_BYTES = 4_096;
const UNSIGNED_INT_REGEX = /^\d+$/;

function sanitizeUpstreamMessage(raw: string | null | undefined, fallback: string): string {
  if (!raw) return fallback;
  const cleaned = raw.replace(/[\r\n\t\x00-\x1f\x7f]+/g, " ").trim();
  if (cleaned.length === 0) return fallback;
  return cleaned.length > 180 ? `${cleaned.slice(0, 177)}...` : cleaned;
}

async function readBoundedJsonBody(
  request: NextRequest,
  maxBytes: number
): Promise<
  | { ok: true; data: unknown }
  | { ok: false; status: 400 | 413 | 415; code: string; error: string }
> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) {
    return {
      ok: false,
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      error: "Content-Type must be application/json",
    };
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declaredLen = Number(contentLengthHeader);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      return {
        ok: false,
        status: 413,
        code: "BODY_TOO_LARGE",
        error: `Request body exceeds maximum size of ${maxBytes} bytes`,
      };
    }
  }

  const bodyStream = request.body;
  if (!bodyStream) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_JSON",
      error: "Empty request body",
    };
  }

  const reader = bodyStream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return {
          ok: false,
          status: 413,
          code: "BODY_TOO_LARGE",
          error: `Request body exceeds maximum size of ${maxBytes} bytes`,
        };
      }
      chunks.push(value);
    }
  } catch {
    return {
      ok: false,
      status: 400,
      code: "INVALID_JSON",
      error: "Failed to read request body",
    };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(merged);
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return {
      ok: false,
      status: 400,
      code: "INVALID_JSON",
      error: "Malformed JSON request body",
    };
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const clientIp = extractClientIp(request.headers);
  const rate = swapOrderRateLimiter.check(`swap-order:${clientIp}`);
  const rateHeaders = buildRateLimitHeaders(rate);

  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded", code: "RATE_LIMITED" },
      { status: 429, headers: { ...rateHeaders, "Cache-Control": "no-store" } }
    );
  }

  const bodyRead = await readBoundedJsonBody(request, MAX_ORDER_BODY_BYTES);
  if (!bodyRead.ok) {
    return NextResponse.json(
      { error: bodyRead.error, code: bodyRead.code },
      {
        status: bodyRead.status,
        headers: { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  }

  const parsed = swapOrderBodySchema.safeParse(bodyRead.data);
  if (!parsed.success) {
    return NextResponse.json(formatValidationError(parsed.error), {
      status: 400,
      headers: { ...rateHeaders, "Cache-Control": "no-store" },
    });
  }

  const {
    mint,
    taker,
    sizeUsd,
    delaySec,
    horizon,
    slippageBps,
    overrideBlockedGate,
  } = parsed.data;

  const normalizedMint = normalizeSolanaMint(mint);
  if (normalizedMint === USDC_MINT) {
    return NextResponse.json(
      {
        error: "Output mint cannot be USDC (self-swap not supported).",
        code: "INVALID_OUTPUT_MINT",
      },
      { status: 400, headers: { ...rateHeaders, "Cache-Control": "no-store" } }
    );
  }

  try {
    // Server-side Edge Gate re-evaluation against cached (or coalesced) audit + quote curve
    const [audit, quoteCurve] = await Promise.all([
      runTokenAudit(normalizedMint, horizon),
      runQuoteCurve(normalizedMint, sizeUsd, slippageBps),
    ]);

    const curve = audit.curvesByHorizon[horizon];
    const bucket = curve.buckets.find((b) => b.delaySec === delaySec);
    const edgeGate = evaluateEdgeGate({
      medianReturn: bucket?.medianReturn ?? null,
      sampleSize: bucket?.sampleSize ?? 0,
      userSizeUsd: sizeUsd,
      ladder: quoteCurve.ladder,
      risk: audit.risk,
    });

    if (edgeGate.state === "BLOCKED" && !overrideBlockedGate) {
      return NextResponse.json(
        {
          error:
            "Order blocked by Halvera Edge Gate. Reduce size below S_max or confirm manual Risk Override.",
          code: "EDGE_GATE_BLOCKED",
          edgeGate,
        },
        {
          status: 409,
          headers: { ...rateHeaders, "Cache-Control": "no-store" },
        }
      );
    }

    const rawUsdcAmount = usdToUsdcBaseUnits(sizeUsd);
    const jupiter = new JupiterClient();
    const orderRes = await jupiter.getOrder({
      inputMint: USDC_MINT,
      outputMint: normalizedMint,
      amount: rawUsdcAmount,
      taker,
      slippageBps,
      maxRetries: 2,
    });

    if (!orderRes.ok) {
      return NextResponse.json(
        {
          error: sanitizeUpstreamMessage(
            orderRes.errorMessage,
            "Jupiter could not build a swap order for this request."
          ),
          code: orderRes.errorCode,
          edgeGate,
        },
        {
          status: 422,
          headers: { ...rateHeaders, "Cache-Control": "no-store" },
        }
      );
    }

    const order = orderRes.order;
    if (!order.transaction || !order.requestId || order.errorCode !== null) {
      return NextResponse.json(
        {
          error: sanitizeUpstreamMessage(
            order.errorMessage,
            "Jupiter did not return a signable transaction (verify wallet USDC & SOL rent balance)."
          ),
          code: order.errorCode ?? "MISSING_TRANSACTION",
          edgeGate,
        },
        {
          status: 422,
          headers: { ...rateHeaders, "Cache-Control": "no-store" },
        }
      );
    }

    // Quote-to-order integrity check before decoding/returning transaction
    const inAmountValid = UNSIGNED_INT_REGEX.test(order.inAmount);
    const outAmountValid = UNSIGNED_INT_REGEX.test(order.outAmount);
    const parsedIn = inAmountValid ? BigInt(order.inAmount) : 0n;
    const parsedOut = outAmountValid ? BigInt(order.outAmount) : 0n;
    const effectiveSlippageBps =
      order.slippageBps !== null &&
      Number.isInteger(order.slippageBps) &&
      order.slippageBps >= 0 &&
      order.slippageBps <= slippageBps
        ? order.slippageBps
        : null;
    const slippageIntegerValid =
      order.slippageBps === null || effectiveSlippageBps !== null;
    const minThreshold =
      (parsedOut * BigInt(10_000 - (effectiveSlippageBps ?? slippageBps))) /
      10_000n;
    const thresholdValid =
      order.otherAmountThreshold === null ||
      (UNSIGNED_INT_REGEX.test(order.otherAmountThreshold) &&
        BigInt(order.otherAmountThreshold) >= minThreshold &&
        BigInt(order.otherAmountThreshold) <= parsedOut);

    if (
      normalizeSolanaMint(order.inputMint) !== USDC_MINT ||
      normalizeSolanaMint(order.outputMint) !== normalizedMint ||
      parsedIn <= 0n ||
      parsedIn !== rawUsdcAmount ||
      parsedOut <= 0n ||
      !slippageIntegerValid ||
      !thresholdValid
    ) {
      return NextResponse.json(
        {
          error:
            "Jupiter order response failed quote-to-transaction integrity verification.",
          code: "ORDER_QUOTE_MISMATCH",
          edgeGate,
        },
        {
          status: 422,
          headers: { ...rateHeaders, "Cache-Control": "no-store" },
        }
      );
    }

    // 0-extra-call live quote-drift guard vs gated ladder economics (fail-closed on missing economics)
    if (!overrideBlockedGate) {
      const missingImpact = order.priceImpactPct === null;
      const excessiveImpact =
        order.priceImpactPct !== null && Math.abs(order.priceImpactPct) > 0.15;
      const matchedPoint = quoteCurve.ladder.find(
        (pt) => Math.abs(pt.sizeUsd - sizeUsd) < 0.005
      );
      const gatedOutToken =
        matchedPoint?.outAmountToken &&
        UNSIGNED_INT_REGEX.test(matchedPoint.outAmountToken)
          ? BigInt(matchedPoint.outAmountToken)
          : null;
      const missingLadderOutput =
        matchedPoint !== undefined && gatedOutToken === null;
      const driftedWorseThan5Pct =
        gatedOutToken !== null &&
        gatedOutToken > 0n &&
        parsedOut * 100n < gatedOutToken * 95n;

      if (
        missingImpact ||
        excessiveImpact ||
        missingLadderOutput ||
        driftedWorseThan5Pct
      ) {
        return NextResponse.json(
          {
            error: missingImpact
              ? "Live Jupiter order is missing priceImpactPct economics. Re-quote or confirm manual Risk Override."
              : missingLadderOutput
                ? "Cached quote ladder is missing reference output amount for drift verification. Re-quote or confirm manual Risk Override."
                : excessiveImpact
                  ? "Live Jupiter order price impact exceeds 15% safety threshold. Re-quote or confirm manual Risk Override."
                  : "Live Jupiter quote drifted >5% worse than gated quote ladder. Re-quote or confirm manual Risk Override.",
            code: "QUOTE_DRIFT_EXCEEDED",
            edgeGate,
          },
          {
            status: 409,
            headers: { ...rateHeaders, "Cache-Control": "no-store" },
          }
        );
      }
    }

    // Pre-sign VersionedTransaction security verification
    const verification = verifySwapTransaction({
      transactionBase64: order.transaction,
      expectedTaker: taker,
      slippageBps,
      quotedSlippageBps: order.slippageBps,
      allowGasless: order.gasless,
      expectedFeePayer: order.gasless ? order.signatureFeePayer : taker,
      allowedSystemTransferRecipients: JITO_TIP_ACCOUNTS,
      maxAllowedTipLamports: JITO_MAX_TIP_LAMPORTS,
    });

    if (!verification.ok) {
      return NextResponse.json(
        {
          error: verification.reason,
          code: "TX_VERIFICATION_FAILED",
          verificationCode: verification.code,
        },
        {
          status: 422,
          headers: { ...rateHeaders, "Cache-Control": "no-store" },
        }
      );
    }

    const txBinding = computeTransactionBinding(order.transaction);
    const approvedFeePayer =
      order.gasless && order.signatureFeePayer ? order.signatureFeePayer : taker;
    const orderToken = signOrderToken({
      requestId: order.requestId,
      taker,
      feePayer: approvedFeePayer,
      gasless: order.gasless,
      slippageBps,
      messageHash: txBinding?.messageHash ?? null,
      coreIxHash: txBinding?.coreIxHash ?? null,
    });

    return NextResponse.json(
      {
        requestId: order.requestId,
        orderToken,
        transaction: order.transaction,
        inAmount: order.inAmount,
        outAmount: order.outAmount,
        priceImpactPct: order.priceImpactPct,
        routePlan: order.routePlan,
        router: order.router,
        swapType: order.swapType,
        gasless: order.gasless,
        signatureFeePayer: order.signatureFeePayer,
        edgeGate,
        overrideApplied: edgeGate.state === "BLOCKED" && overrideBlockedGate,
        verification: verification.summary,
      },
      {
        status: 200,
        headers: { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  } catch (err) {
    const status =
      err instanceof JupiterApiError && err.status === 429 ? 429 : 502;
    return NextResponse.json(
      {
        error: "Failed to prepare Jupiter Swap V2 order",
        code: "SWAP_ORDER_ERROR",
      },
      {
        status,
        headers: { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  }
}
