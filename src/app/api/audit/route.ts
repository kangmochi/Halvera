import { NextRequest, NextResponse } from "next/server";
import { CoinGeckoApiError } from "@/lib/coingecko";
import {
  auditRateLimiter,
  buildRateLimitHeaders,
  extractClientIp,
} from "@/lib/security/rate-limit";
import { auditQuerySchema, formatValidationError } from "@/lib/security/schemas";
import { runTokenAudit } from "@/lib/services/audit-service";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const clientIp = extractClientIp(request.headers);
  const rate = auditRateLimiter.check(`audit:${clientIp}`);
  const rateHeaders = buildRateLimitHeaders(rate);

  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded", code: "RATE_LIMITED" },
      { status: 429, headers: { ...rateHeaders, "Cache-Control": "no-store" } }
    );
  }

  const { searchParams } = request.nextUrl;
  const parsed = auditQuerySchema.safeParse({
    mint: searchParams.get("mint") ?? "",
    horizon: searchParams.get("horizon") || undefined,
  });

  if (!parsed.success) {
    return NextResponse.json(formatValidationError(parsed.error), {
      status: 400,
      headers: { ...rateHeaders, "Cache-Control": "no-store" },
    });
  }

  try {
    const data = await runTokenAudit(parsed.data.mint, parsed.data.horizon);
    return NextResponse.json(data, {
      status: 200,
      headers: {
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
      },
    });
  } catch (err) {
    const status =
      err instanceof CoinGeckoApiError
        ? err.status === 429
          ? 429
          : err.status >= 400 && err.status < 500
            ? 502
            : 503
        : 500;
    return NextResponse.json(
      {
        error:
          err instanceof CoinGeckoApiError
            ? "Upstream CoinGecko data fetch failed"
            : "Internal audit computation error",
        code: err instanceof CoinGeckoApiError ? "UPSTREAM_COINGECKO_ERROR" : "AUDIT_ERROR",
      },
      {
        status,
        headers:
          status === 429
            ? { "Cache-Control": "no-store", "Retry-After": "15" }
            : { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  }
}
