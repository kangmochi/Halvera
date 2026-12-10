import { NextRequest, NextResponse } from "next/server";
import { JupiterApiError } from "@/lib/jupiter";
import {
  buildRateLimitHeaders,
  extractClientIp,
  quoteCurveRateLimiter,
} from "@/lib/security/rate-limit";
import {
  formatValidationError,
  quoteCurveQuerySchema,
} from "@/lib/security/schemas";
import { runQuoteCurve } from "@/lib/services/quote-service";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const clientIp = extractClientIp(request.headers);
  const rate = quoteCurveRateLimiter.check(`quote-curve:${clientIp}`);
  const rateHeaders = buildRateLimitHeaders(rate);

  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded", code: "RATE_LIMITED" },
      { status: 429, headers: { ...rateHeaders, "Cache-Control": "no-store" } }
    );
  }

  const { searchParams } = request.nextUrl;
  const parsed = quoteCurveQuerySchema.safeParse({
    mint: searchParams.get("mint") ?? "",
    userSizeUsd: searchParams.get("userSizeUsd") ?? "",
    slippageBps: searchParams.get("slippageBps") ?? undefined,
  });

  if (!parsed.success) {
    return NextResponse.json(formatValidationError(parsed.error), {
      status: 400,
      headers: { ...rateHeaders, "Cache-Control": "no-store" },
    });
  }

  try {
    const data = await runQuoteCurve(
      parsed.data.mint,
      parsed.data.userSizeUsd,
      parsed.data.slippageBps
    );
    return NextResponse.json(data, {
      status: 200,
      headers: {
        ...rateHeaders,
        "Cache-Control": "public, s-maxage=30, stale-while-revalidate=120",
      },
    });
  } catch (err) {
    const status =
      err instanceof JupiterApiError && err.status === 429 ? 429 : 502;
    return NextResponse.json(
      {
        error: "Upstream Jupiter quote-curve fetch failed",
        code: "UPSTREAM_JUPITER_ERROR",
      },
      {
        status,
        headers: { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  }
}
