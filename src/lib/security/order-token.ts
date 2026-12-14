import {
  createHash,
  createHmac,
  createPublicKey,
  timingSafeEqual,
  verify as cryptoVerify,
} from "node:crypto";
import {
  address,
  getAddressEncoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import { TtlCache } from "./coalesce";
import { isValidSolanaAddress } from "./address";
import {
  COMPUTE_BUDGET_PROGRAM_ID,
  LIGHTHOUSE_PROGRAM_ID,
} from "./tx-verify";

export const DEFAULT_ORDER_TOKEN_TTL_MS = 120_000;
const ORDER_TOKEN_FORMAT_REGEX = /^[A-Za-z0-9_-]{16,700}\.[A-Za-z0-9_-]{43}$/;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

// Per-instance bounded replay cache keyed by token signature
const usedOrderTokens = new TtlCache<true>(5_000);

export type OrderTokenErrorCode =
  | "INVALID_ORDER_TOKEN"
  | "ORDER_TOKEN_EXPIRED"
  | "ORDER_TOKEN_REPLAYED";

export interface VerifiedOrderToken {
  readonly ok: true;
  readonly taker: string;
  readonly feePayer: string;
  readonly gasless: boolean;
  readonly slippageBps: number;
  readonly messageHash: string | null;
  readonly coreIxHash: string | null;
  readonly replayKey: string;
  readonly remainingTtlMs: number;
}

export type VerifyOrderTokenResult =
  | VerifiedOrderToken
  | {
      readonly ok: false;
      readonly code: OrderTokenErrorCode;
      readonly reason: string;
    };

interface OrderTokenPayload {
  readonly r: string; // requestId
  readonly t: string; // taker
  readonly fp: string; // approved feePayer
  readonly g: boolean; // approved allowGasless
  readonly s: number; // approved slippageBps
  readonly h?: string; // SHA-256 base64url of original messageBytes
  readonly ix?: string; // SHA-256 base64url of canonical core instructions (excluding Lighthouse & ComputeBudget)
  readonly e: number; // expiresAtMs (epoch ms)
}

function assertServerOnly(): void {
  if (typeof window !== "undefined") {
    throw new Error("order-token.ts must only be imported on the server.");
  }
}

function getSigningKey(): string {
  assertServerOnly();
  const key = process.env.ORDER_TOKEN_SECRET ?? process.env.JUPITER_API_KEY ?? "";
  if (!key) {
    throw new Error("Missing server environment variable JUPITER_API_KEY");
  }
  return key;
}

function computeMac(payloadB64: string, key: string): Buffer {
  return createHmac("sha256", key)
    .update("halvera-order-token-v2:")
    .update(payloadB64)
    .digest();
}

/**
 * Cryptographically verifies an Ed25519 signature over Solana transaction messageBytes
 * against the base58 public key using Node.js native node:crypto (zero extra deps).
 */
export function verifyEd25519Signature(
  messageBytes: Uint8Array,
  signerAddress: string,
  signatureBytes: Uint8Array
): boolean {
  assertServerOnly();
  if (signatureBytes.length !== 64 || !isValidSolanaAddress(signerAddress)) {
    return false;
  }
  try {
    const rawPubkey = Uint8Array.from(
      getAddressEncoder().encode(address(signerAddress))
    );
    if (rawPubkey.length !== 32) {
      return false;
    }
    const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(rawPubkey)]);
    const publicKey = createPublicKey({
      key: spkiDer,
      format: "der",
      type: "spki",
    });
    return cryptoVerify(
      null,
      Buffer.from(messageBytes),
      publicKey,
      Buffer.from(signatureBytes)
    );
  } catch {
    return false;
  }
}

export interface TransactionBinding {
  readonly messageHash: string;
  readonly coreIxHash: string;
}

/**
 * Computes two cryptographic commitments for a base64 wire transaction:
 * 1. `messageHash`: SHA-256 of exact compiled `messageBytes` (enforced strictly on
 *    multi-signer / gasless transactions).
 * 2. `coreIxHash`: SHA-256 of all non-Lighthouse, non-ComputeBudget instructions
 *    (programId, resolved accounts / ALT indices, and raw data) so single-signer
 *    Phantom Lighthouse guard insertions stay compatible while any substituted
 *    or altered swap transaction is rejected.
 */
export function computeTransactionBinding(
  transactionBase64: string
): TransactionBinding | null {
  assertServerOnly();
  try {
    const wireBytes = Uint8Array.from(
      getBase64Encoder().encode(transactionBase64.trim())
    );
    const [decodedTx, txOffset] = getTransactionDecoder().read(wireBytes, 0);
    if (txOffset !== wireBytes.length) return null;
    const [compiledMsg, msgOffset] = getCompiledTransactionMessageDecoder().read(
      decodedTx.messageBytes,
      0
    );
    if (msgOffset !== decodedTx.messageBytes.length) return null;
    if (compiledMsg.version !== "legacy" && compiledMsg.version !== 0) {
      return null;
    }

    const messageHash = createHash("sha256")
      .update(Buffer.from(decodedTx.messageBytes))
      .digest("base64url");

    const staticAccounts = compiledMsg.staticAccounts.map((acc) => String(acc));
    const numSigners = compiledMsg.header.numSignerAccounts;
    const numReadonlySigners = compiledMsg.header.numReadonlySignerAccounts;
    const numReadonlyNonSigners = compiledMsg.header.numReadonlyNonSignerAccounts;
    const numWritableSigners = numSigners - numReadonlySigners;
    const numWritableNonSigners =
      staticAccounts.length - numSigners - numReadonlyNonSigners;

    const altLookups =
      compiledMsg.version === 0 && "addressTableLookups" in compiledMsg
        ? compiledMsg.addressTableLookups ?? []
        : [];

    // Resolve v0 ALT account indices to canonical (tableAddress, entryIndex, W|R)
    // so wallet Lighthouse/ComputeBudget injections that append extra ALT entries
    // or static accounts do not alter core swap instruction bindings.
    const resolvedAltAccounts: string[] = [];
    for (const lookup of altLookups) {
      const table = String(lookup.lookupTableAddress);
      for (const wIdx of lookup.writableIndexes) {
        resolvedAltAccounts.push(`alt:${table}:${wIdx}:W`);
      }
    }
    for (const lookup of altLookups) {
      const table = String(lookup.lookupTableAddress);
      for (const rIdx of lookup.readonlyIndexes) {
        resolvedAltAccounts.push(`alt:${table}:${rIdx}:R`);
      }
    }

    const describeAccount = (idx: number): string => {
      if (idx >= staticAccounts.length) {
        const altPos = idx - staticAccounts.length;
        return resolvedAltAccounts[altPos] ?? `alt-oob:${altPos}`;
      }
      const isSigner = idx < numSigners;
      const isWritable = isSigner
        ? idx < numWritableSigners
        : idx < numSigners + numWritableNonSigners;
      return `${staticAccounts[idx]!}:${isSigner ? "S" : "-"}${isWritable ? "W" : "R"}`;
    };

    const coreHash = createHash("sha256");
    coreHash.update(`v:${String(compiledMsg.version)}\n`);
    coreHash.update(`bh:${String(compiledMsg.lifetimeToken)}\n`);
    coreHash.update(`ns:${numSigners}\n`);
    coreHash.update(`fp:${describeAccount(0)}\n`);

    for (const ix of compiledMsg.instructions) {
      const programId = staticAccounts[ix.programAddressIndex] ?? `idx:${ix.programAddressIndex}`;
      if (
        programId === LIGHTHOUSE_PROGRAM_ID ||
        programId === COMPUTE_BUDGET_PROGRAM_ID
      ) {
        continue;
      }
      const accTokens = (ix.accountIndices ?? []).map((idx) =>
        describeAccount(idx)
      );
      const dataHex = ix.data ? Buffer.from(ix.data).toString("hex") : "";
      coreHash.update(`ix:${programId}|${accTokens.join(",")}|${dataHex}\n`);
    }

    return {
      messageHash,
      coreIxHash: coreHash.digest("base64url"),
    };
  } catch {
    return null;
  }
}

/**
 * Verifies that a signed transaction submitted to /api/swap/execute matches
 * the approved order transaction committed in the HMAC orderToken.
 */
export function verifyOrderTransactionBinding(
  signedTransactionBase64: string,
  bound: Pick<VerifiedOrderToken, "gasless" | "messageHash" | "coreIxHash">
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (!bound.messageHash && !bound.coreIxHash) {
    return {
      ok: false,
      reason: "Order token is missing cryptographic transaction binding hashes.",
    };
  }
  const actual = computeTransactionBinding(signedTransactionBase64);
  if (!actual) {
    return {
      ok: false,
      reason: "Unable to compute transaction binding for signed transaction.",
    };
  }
  if (bound.messageHash && actual.messageHash === bound.messageHash) {
    return { ok: true };
  }
  // Multi-signer / gasless transactions must never mutate messageBytes after order approval
  if (bound.gasless) {
    return {
      ok: false,
      reason:
        "Signed gasless transaction message bytes differ from the approved order.",
    };
  }
  // Single-signer transactions may only add Lighthouse / ComputeBudget guards while keeping core swap instructions identical
  if (bound.coreIxHash && actual.coreIxHash === bound.coreIxHash) {
    return { ok: true };
  }
  return {
    ok: false,
    reason:
      "Signed transaction instructions do not match the approved order.",
  };
}

/**
 * Issues a stateless HMAC-SHA256 order token binding
 * (requestId, taker, feePayer, gasless, slippageBps, messageHash, coreIxHash, exp)
 * so POST /api/swap/execute only relays verified orders minted by /api/swap/order.
 */
export function signOrderToken(params: {
  readonly requestId: string;
  readonly taker: string;
  readonly feePayer?: string;
  readonly gasless?: boolean;
  readonly slippageBps?: number;
  readonly messageHash?: string | null;
  readonly coreIxHash?: string | null;
  readonly ttlMs?: number;
}): string {
  const key = getSigningKey();
  const ttlMs = params.ttlMs ?? DEFAULT_ORDER_TOKEN_TTL_MS;
  const payload: OrderTokenPayload = {
    r: params.requestId,
    t: params.taker,
    fp: params.feePayer ?? params.taker,
    g: Boolean(params.gasless),
    s:
      params.slippageBps !== undefined && Number.isInteger(params.slippageBps)
        ? params.slippageBps
        : 50,
    ...(params.messageHash ? { h: params.messageHash } : {}),
    ...(params.coreIxHash ? { ix: params.coreIxHash } : {}),
    e: Date.now() + ttlMs,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sigB64 = computeMac(payloadB64, key).toString("base64url");
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verifies an order token's HMAC signature, requestId binding, policy fields,
 * expiration, and replay status WITHOUT consuming it yet (call `consumeOrderToken`
 * right before relaying to Jupiter so failed 422 validations don't burn the token).
 */
export function verifyOrderToken(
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
    typeof rec.fp !== "string" ||
    typeof rec.g !== "boolean" ||
    typeof rec.s !== "number" ||
    !Number.isInteger(rec.s) ||
    rec.s < 10 ||
    rec.s > 500 ||
    typeof rec.e !== "number" ||
    !Number.isFinite(rec.e) ||
    !isValidSolanaAddress(rec.t) ||
    !isValidSolanaAddress(rec.fp)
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
  return {
    ok: true,
    taker: rec.t,
    feePayer: rec.fp,
    gasless: rec.g,
    slippageBps: rec.s,
    messageHash: typeof rec.h === "string" ? rec.h : null,
    coreIxHash: typeof rec.ix === "string" ? rec.ix : null,
    replayKey,
    remainingTtlMs,
  };
}

/**
 * Marks a previously verified order token as consumed (single-use replay guard).
 * Returns false if another concurrent request consumed it first.
 */
export function consumeOrderToken(
  replayKey: string,
  remainingTtlMs: number
): boolean {
  const existing = usedOrderTokens.get(replayKey);
  if (existing && !existing.stale) {
    return false;
  }
  usedOrderTokens.set(replayKey, true, Math.max(1_000, remainingTtlMs), 0);
  return true;
}

/**
 * Convenience helper that verifies and immediately consumes an order token.
 */
export function verifyAndConsumeOrderToken(
  token: string,
  requestId: string
): VerifyOrderTokenResult {
  const verified = verifyOrderToken(token, requestId);
  if (!verified.ok) return verified;
  if (!consumeOrderToken(verified.replayKey, verified.remainingTtlMs)) {
    return {
      ok: false,
      code: "ORDER_TOKEN_REPLAYED",
      reason: "Order token has already been used.",
    };
  }
  return verified;
}

export function resetOrderTokenReplayCache(): void {
  usedOrderTokens.clear();
}
