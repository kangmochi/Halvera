import { createHmac, timingSafeEqual } from "node:crypto";
import { TtlCache } from "./coalesce";
import { isValidSolanaAddress } from "./schemas";

export const DEFAULT_ORDER_TOKEN_TTL_MS = 120_000;
const ORDER_TOKEN_FORMAT_REGEX = /^[A-Za-z0-9_-]{16,440}\.[A-Za-z0-9_-]{43}$/;

// Per-instance bounded replay cache keyed by token signature
const usedOrderTokens = new TtlCache<true>(5_000);

export type OrderTokenErrorCode =
  | "INVALID_ORDER_TOKEN"
  | "ORDER_TOKEN_EXPIRED"
  | "ORDER_TOKEN_REPLAYED";

export type VerifyOrderTokenResult =
  | { readonly ok: true; readonly taker: string }
  | { readonly ok: false; readonly code: OrderTokenErrorCode; readonly reason: string };

interface OrderTokenPayload {
  readonly r: string; // requestId
  readonly t: string; // taker
  readonly e: number; // expiresAtMs (epoch ms)
}

function assertServerOnly(): void {
  if (typeof window !== "undefined") {
    throw new Error("order-token.ts must only be imported on the server.");
  }
}

function getSigningKey(): string {
  assertServerOnly();
  const key = process.env.JUPITER_API_KEY ?? "";
  if (!key) {
    throw new Error("Missing server environment variable JUPITER_API_KEY");
  }
  return key;
}

function computeMac(payloadB64: string, key: string): Buffer {
  return createHmac("sha256", key)
    .update("halvera-order-token-v1:")
    .update(payloadB64)
    .digest();
}

/**
 * Issues a stateless HMAC-SHA256 order token binding (requestId, taker, exp)
 * so POST /api/swap/execute only relays orders minted by our own /api/swap/order.
 */
export function signOrderToken(params: {
  readonly requestId: string;
  readonly taker: string;
  readonly ttlMs?: number;
}): string {
  const key = getSigningKey();
  const ttlMs = params.ttlMs ?? DEFAULT_ORDER_TOKEN_TTL_MS;
  const payload: OrderTokenPayload = {
    r: params.requestId,
    t: params.taker,
    e: Date.now() + ttlMs,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sigB64 = computeMac(payloadB64, key).toString("base64url");
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verifies an order token's HMAC signature, requestId binding, expiration, and
 * single-use replay status, returning the bound taker address on success.
 */
export function verifyAndConsumeOrderToken(
  token: string,
  requestId: string
): VerifyOrderTokenResult {
  const key = getSigningKey();
  if (!ORDER_TOKEN_FORMAT_REGEX.test(token)) {
    return {
      ok: false,
      code: "INVALID_ORDER_TOKEN",
      reason: "Order token has invalid format.",
    };
  }

  const dotIdx = token.indexOf(".");
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);

  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(sigB64, "base64url");
  } catch {
    return {
      ok: false,
      code: "INVALID_ORDER_TOKEN",
      reason: "Order token signature is malformed.",
    };
  }

  const expectedSig = computeMac(payloadB64, key);
  if (
    providedSig.length !== expectedSig.length ||
    !timingSafeEqual(providedSig, expectedSig)
  ) {
    return {
      ok: false,
      code: "INVALID_ORDER_TOKEN",
      reason: "Order token signature verification failed.",
    };
  }

  let parsed: unknown;
  try {
    const json = Buffer.from(payloadB64, "base64url").toString("utf8");
    parsed = JSON.parse(json) as unknown;
  } catch {
    return {
      ok: false,
      code: "INVALID_ORDER_TOKEN",
      reason: "Order token payload could not be decoded.",
    };
  }

  if (typeof parsed !== "object" || parsed === null) {
    return {
      ok: false,
      code: "INVALID_ORDER_TOKEN",
      reason: "Order token payload is invalid.",
    };
  }

  const rec = parsed as Record<string, unknown>;
  if (
    typeof rec.r !== "string" ||
    typeof rec.t !== "string" ||
    typeof rec.e !== "number" ||
    !Number.isFinite(rec.e) ||
    !isValidSolanaAddress(rec.t)
  ) {
    return {
      ok: false,
      code: "INVALID_ORDER_TOKEN",
      reason: "Order token payload fields are invalid.",
    };
  }

  if (rec.r !== requestId) {
    return {
      ok: false,
      code: "INVALID_ORDER_TOKEN",
      reason: "Order token does not match requestId.",
    };
  }

  const now = Date.now();
  if (now > rec.e) {
    return {
      ok: false,
      code: "ORDER_TOKEN_EXPIRED",
      reason: "Order token has expired; request a fresh quote.",
    };
  }

  const replayKey = `${requestId}:${sigB64}`;
  const existing = usedOrderTokens.get(replayKey);
  if (existing && !existing.stale) {
    return {
      ok: false,
      code: "ORDER_TOKEN_REPLAYED",
      reason: "Order token has already been used.",
    };
  }

  const remainingTtlMs = Math.max(1_000, rec.e - now);
  usedOrderTokens.set(replayKey, true, remainingTtlMs, 0);

  return { ok: true, taker: rec.t };
}

export function resetOrderTokenReplayCache(): void {
  usedOrderTokens.clear();
}
