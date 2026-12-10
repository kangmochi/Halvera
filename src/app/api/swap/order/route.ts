import { NextRequest, NextResponse } from "next/server";
import { JupiterApiError, JupiterClient } from "@/lib/jupiter";
import { evaluateEdgeGate, usdToUsdcBaseUnits } from "@/lib/math/sizing";
import { USDC_MINT } from "@/lib/presets";
import {
  buildRateLimitHeaders,
  extractClientIp,
  swapOrderRateLimiter,
} from "@/lib/security/rate-limit";
import {
  formatValidationError,
  swapOrderBodySchema,
} from "@/lib/security/schemas";
import { verifySwapTransaction } from "@/lib/security/tx-verify";
import { runTokenAudit } from "@/lib/services/audit-service";
import { runQuoteCurve } from "@/lib/services/quote-service";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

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

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Malformed JSON request body", code: "INVALID_JSON" },
      { status: 400, headers: { ...rateHeaders, "Cache-Control": "no-store" } }
    );
  }

  const parsed = swapOrderBodySchema.safeParse(rawBody);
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

  try {
    // Server-side Edge Gate re-evaluation against cached (or coalesced) audit + quote curve
    const [audit, quoteCurve] = await Promise.all([
      runTokenAudit(mint, horizon),
      runQuoteCurve(mint, sizeUsd, slippageBps),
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
      outputMint: mint,
      amount: rawUsdcAmount,
      taker,
      slippageBps,
    });

    if (!orderRes.ok) {
      return NextResponse.json(
        {
          error: orderRes.errorMessage,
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
    if (!order.transaction || !order.requestId) {
      return NextResponse.json(
        {
          error:
            order.errorMessage ??
            "Jupiter did not return a signable transaction (verify wallet USDC & SOL rent balance).",
          code: order.errorCode ?? "MISSING_TRANSACTION",
          edgeGate,
        },
        {
          status: 422,
          headers: { ...rateHeaders, "Cache-Control": "no-store" },
        }
      );
    }

    // Pre-sign VersionedTransaction security verification
    const verification = verifySwapTransaction({
      transactionBase64: order.transaction,
      expectedTaker: taker,
      slippageBps,
      quotedSlippageBps: order.slippageBps,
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

    return NextResponse.json(
      {
        requestId: order.requestId,
        transaction: order.transaction,
        inAmount: order.inAmount,
        outAmount: order.outAmount,
        priceImpactPct: order.priceImpactPct,
        routePlan: order.routePlan,
        router: order.router,
        swapType: order.swapType,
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
