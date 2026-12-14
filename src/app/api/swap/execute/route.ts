import { NextRequest, NextResponse } from "next/server";
import { JupiterApiError, JupiterClient } from "@/lib/jupiter";
import {
  consumeOrderToken,
  verifyEd25519Signature,
  verifyOrderToken,
  verifyOrderTransactionBinding,
} from "@/lib/security/order-token";
import {
  buildRateLimitHeaders,
  extractClientIp,
  swapExecuteRateLimiter,
} from "@/lib/security/rate-limit";
import {
  formatValidationError,
  swapExecuteBodySchema,
} from "@/lib/security/schemas";
import { verifySignedSwapTransaction } from "@/lib/security/tx-verify";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

const MAX_EXECUTE_BODY_BYTES = 16_384;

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
  const rate = swapExecuteRateLimiter.check(`swap-execute:${clientIp}`);
  const rateHeaders = buildRateLimitHeaders(rate);

  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded", code: "RATE_LIMITED" },
      { status: 429, headers: { ...rateHeaders, "Cache-Control": "no-store" } }
    );
  }

  const bodyRead = await readBoundedJsonBody(request, MAX_EXECUTE_BODY_BYTES);
  if (!bodyRead.ok) {
    return NextResponse.json(
      { error: bodyRead.error, code: bodyRead.code },
      {
        status: bodyRead.status,
        headers: { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  }

  const parsed = swapExecuteBodySchema.safeParse(bodyRead.data);
  if (!parsed.success) {
    return NextResponse.json(formatValidationError(parsed.error), {
      status: 400,
      headers: { ...rateHeaders, "Cache-Control": "no-store" },
    });
  }

  // 1. Verify HMAC orderToken (read-only first so failed 422 validations don't burn the token)
  const tokenCheck = verifyOrderToken(
    parsed.data.orderToken,
    parsed.data.requestId
  );
  if (!tokenCheck.ok) {
    return NextResponse.json(
      {
        error: tokenCheck.reason,
        code: tokenCheck.code,
      },
      {
        status: 403,
        headers: { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  }

  // 2. Verify signed wire transaction structure, approved order policy (taker/feePayer/gasless/slippage),
  //    program allowlist, and cryptographic Ed25519 signatures before forwarding
  const signedVerification = verifySignedSwapTransaction({
    signedTransactionBase64: parsed.data.signedTransaction,
    expectedTaker: tokenCheck.taker,
    expectedFeePayer: tokenCheck.feePayer,
    allowGasless: tokenCheck.gasless,
    slippageBps: tokenCheck.slippageBps,
    verifySignature: verifyEd25519Signature,
  });
  if (!signedVerification.ok) {
    return NextResponse.json(
      {
        error: signedVerification.reason,
        code: "INVALID_SIGNED_TRANSACTION",
        verificationCode: signedVerification.code,
      },
      {
        status: 422,
        headers: { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  }

  // 3. Verify signed transaction matches the approved order commitment
  //    (exact messageHash for gasless/multi-signer; exact messageHash or Lighthouse-only coreIxHash for single-signer)
  const bindingCheck = verifyOrderTransactionBinding(
    parsed.data.signedTransaction,
    tokenCheck
  );
  if (!bindingCheck.ok) {
    console.warn("[halvera/swap/execute] ORDER_TRANSACTION_MISMATCH", {
      gasless: tokenCheck.gasless,
      reason: bindingCheck.reason,
      programIds: signedVerification.summary.programIds,
      instructionCount: signedVerification.summary.instructionCount,
      numSignerAccounts: signedVerification.summary.numSignerAccounts,
    });
    return NextResponse.json(
      {
        error: bindingCheck.reason,
        code: "INVALID_SIGNED_TRANSACTION",
        verificationCode: "ORDER_TRANSACTION_MISMATCH",
      },
      {
        status: 422,
        headers: { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  }

  // 4. Consume single-use orderToken atomically immediately before relaying to Jupiter
  if (!consumeOrderToken(tokenCheck.replayKey, tokenCheck.remainingTtlMs)) {
    return NextResponse.json(
      {
        error: "Order token has already been used.",
        code: "ORDER_TOKEN_REPLAYED",
      },
      {
        status: 403,
        headers: { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  }

  try {
    const jupiter = new JupiterClient();
    const result = await jupiter.executeOrder({
      requestId: parsed.data.requestId,
      signedTransaction: parsed.data.signedTransaction,
    });

    const isSuccess =
      result.status.toLowerCase() === "success" && !result.error;

    if (!isSuccess) {
      return NextResponse.json(
        {
          status: result.status,
          signature: result.signature,
          slot: result.slot,
          solscanUrl: result.solscanUrl,
          error: sanitizeUpstreamMessage(
            result.error,
            `Swap execution failed (${result.status})`
          ),
          code: "SWAP_EXECUTION_FAILED",
        },
        {
          status: 422,
          headers: { ...rateHeaders, "Cache-Control": "no-store" },
        }
      );
    }

    return NextResponse.json(
      {
        status: result.status,
        signature: result.signature,
        slot: result.slot,
        solscanUrl: result.solscanUrl,
        error: null,
      },
      {
        status: 200,
        headers: { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  } catch (err) {
    if (err instanceof JupiterApiError) {
      const status =
        err.status === 429
          ? 429
          : err.status === 401 || err.status === 403 || err.status >= 500
            ? 502
            : 422;
      const safeError =
        status === 422
          ? sanitizeUpstreamMessage(
              err.message,
              "Jupiter Swap V2 rejected the signed transaction"
            )
          : status === 429
            ? "Jupiter Swap V2 rate limit exceeded; retry shortly"
            : "Failed to execute signed swap transaction on Jupiter Swap V2";
      return NextResponse.json(
        {
          error: safeError,
          code: status === 422 ? err.code : "SWAP_EXECUTE_ERROR",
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

    return NextResponse.json(
      {
        error: "Failed to execute signed swap transaction on Jupiter Swap V2",
        code: "SWAP_EXECUTE_ERROR",
      },
      {
        status: 502,
        headers: { ...rateHeaders, "Cache-Control": "no-store" },
      }
    );
  }
}
