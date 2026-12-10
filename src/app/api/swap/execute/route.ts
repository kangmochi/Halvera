import {
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import { NextRequest, NextResponse } from "next/server";
import { JupiterApiError, JupiterClient } from "@/lib/jupiter";
import { verifyAndConsumeOrderToken } from "@/lib/security/order-token";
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

  // Bind requestId + taker to an unexpired, single-use orderToken minted by /api/swap/order
  const tokenCheck = verifyAndConsumeOrderToken(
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

  // Verify signed wire transaction structure, program allowlist, and non-zero signature before forwarding
  const signedVerification = verifySignedSwapTransaction({
    signedTransactionBase64: parsed.data.signedTransaction,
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

  // Verify bound taker is a required signer with a non-zero 64-byte signature
  // (without requiring byte-identical messageBytes so Phantom Lighthouse guards stay compatible)
  try {
    const wireBytes = Uint8Array.from(
      getBase64Encoder().encode(parsed.data.signedTransaction.trim())
    );
    const decodedTx = getTransactionDecoder().decode(wireBytes);
    const compiledMsg = getCompiledTransactionMessageDecoder().decode(
      decodedTx.messageBytes
    );
    const signerAccounts = compiledMsg.staticAccounts
      .slice(0, compiledMsg.header.numSignerAccounts)
      .map((acc) => String(acc));
    const takerSig = (
      decodedTx.signatures as Readonly<Record<string, Uint8Array | null>>
    )[tokenCheck.taker];
    const hasTakerSig =
      takerSig instanceof Uint8Array &&
      takerSig.length === 64 &&
      takerSig.some((b) => b !== 0);

    if (!signerAccounts.includes(tokenCheck.taker) || !hasTakerSig) {
      return NextResponse.json(
        {
          error:
            "Signed transaction does not carry a valid signature for the bound order taker.",
          code: "INVALID_SIGNED_TRANSACTION",
          verificationCode: "TAKER_SIGNATURE_MISMATCH",
        },
        {
          status: 422,
          headers: { ...rateHeaders, "Cache-Control": "no-store" },
        }
      );
    }
  } catch {
    return NextResponse.json(
      {
        error: "Unable to verify taker signature on signed transaction.",
        code: "INVALID_SIGNED_TRANSACTION",
      },
      {
        status: 422,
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
          headers: { ...rateHeaders, "Cache-Control": "no-store" },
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
