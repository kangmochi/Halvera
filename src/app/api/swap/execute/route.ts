import { NextRequest, NextResponse } from "next/server";
import { JupiterApiError, JupiterClient } from "@/lib/jupiter";
import {
  buildRateLimitHeaders,
  extractClientIp,
  swapExecuteRateLimiter,
} from "@/lib/security/rate-limit";
import {
  formatValidationError,
  swapExecuteBodySchema,
} from "@/lib/security/schemas";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<NextResponse> {
  const clientIp = extractClientIp(request.headers);
  const rate = swapExecuteRateLimiter.check(`swap-execute:${clientIp}`);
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

  const parsed = swapExecuteBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(formatValidationError(parsed.error), {
      status: 400,
      headers: { ...rateHeaders, "Cache-Control": "no-store" },
    });
  }

  try {
    const jupiter = new JupiterClient();
    const result = await jupiter.executeOrder({
      requestId: parsed.data.requestId,
      signedTransaction: parsed.data.signedTransaction,
    });

    return NextResponse.json(
      {
        status: result.status,
        signature: result.signature,
        slot: result.slot,
        solscanUrl: result.solscanUrl,
        error: result.error,
      },
      {
        status: 200,
        headers: { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  } catch (err) {
    const status =
      err instanceof JupiterApiError
        ? err.status === 429
          ? 429
          : err.status >= 400 && err.status < 500
            ? 422
            : 502
        : 502;
    return NextResponse.json(
      {
        error:
          err instanceof JupiterApiError
            ? err.message
            : "Failed to execute signed swap transaction on Jupiter Swap V2",
        code: err instanceof JupiterApiError ? err.code : "SWAP_EXECUTE_ERROR",
      },
      {
        status,
        headers: { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  }
}
