import { z } from "zod";

export const BASE58_ADDRESS_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const BASE64_TX_REGEX =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
export const REQUEST_ID_REGEX = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Strict Solana base58 public key / mint validator.
 * Rejects path traversal (../), URLs, SSRF payloads, whitespace, and non-base58 characters.
 */
export const solanaAddressSchema = z
  .string()
  .min(32, "Invalid Solana address length")
  .max(44, "Invalid Solana address length")
  .refine(
    (val) => BASE58_ADDRESS_REGEX.test(val),
    "Must be a valid base58 Solana address (32-44 chars, no 0/O/I/l or special characters)"
  );

export const holdHorizonSchema = z.enum(["15m", "1h", "4h"]);

export const executableDelaySecSchema = z.union([
  z.literal(5),
  z.literal(15),
  z.literal(60),
  z.literal(300),
]);

/**
 * GET /api/audit?mint=<base58>&horizon=<15m|1h|4h>
 */
export const auditQuerySchema = z.object({
  mint: solanaAddressSchema,
  horizon: holdHorizonSchema.default("1h"),
});

export type AuditQuery = z.infer<typeof auditQuerySchema>;

/**
 * GET /api/quote-curve?mint=<base58>&userSizeUsd=<1..1000000>&slippageBps=<10..500>
 */
export const quoteCurveQuerySchema = z.object({
  mint: solanaAddressSchema,
  userSizeUsd: z.coerce
    .number()
    .refine(Number.isFinite, "userSizeUsd must be finite")
    .min(1, "userSizeUsd must be at least $1")
    .max(1_000_000, "userSizeUsd cannot exceed $1,000,000"),
  slippageBps: z.coerce
    .number()
    .int("slippageBps must be an integer")
    .min(10, "slippageBps must be at least 10 bps")
    .max(500, "slippageBps cannot exceed 500 bps")
    .default(50),
});

export type QuoteCurveQuery = z.infer<typeof quoteCurveQuerySchema>;

/**
 * POST /api/swap/order
 */
export const swapOrderBodySchema = z
  .object({
    mint: solanaAddressSchema,
    taker: solanaAddressSchema,
    sizeUsd: z
      .number()
      .refine(Number.isFinite, "sizeUsd must be finite")
      .min(1, "sizeUsd must be at least $1")
      .max(100_000, "sizeUsd cannot exceed $100,000"),
    delaySec: executableDelaySecSchema,
    horizon: holdHorizonSchema,
    slippageBps: z
      .number()
      .int("slippageBps must be an integer")
      .min(10, "slippageBps must be at least 10 bps")
      .max(500, "slippageBps cannot exceed 500 bps"),
    overrideBlockedGate: z.boolean().optional().default(false),
  })
  .strict();

export type SwapOrderBody = z.infer<typeof swapOrderBodySchema>;

/**
 * POST /api/swap/execute
 */
export const swapExecuteBodySchema = z
  .object({
    requestId: z
      .string()
      .min(1, "requestId is required")
      .max(128, "requestId too long")
      .refine(
        (val) => REQUEST_ID_REGEX.test(val),
        "requestId contains disallowed characters"
      ),
    signedTransaction: z
      .string()
      .min(64, "signedTransaction is too short")
      .max(8192, "signedTransaction exceeds max encoded Solana transaction size")
      .refine(
        (val) => BASE64_TX_REGEX.test(val),
        "signedTransaction must be valid base64"
      ),
  })
  .strict();

export type SwapExecuteBody = z.infer<typeof swapExecuteBodySchema>;

export function isValidSolanaAddress(value: string): boolean {
  return BASE58_ADDRESS_REGEX.test(value);
}

export function formatValidationError(error: z.ZodError): {
  error: string;
  code: "VALIDATION_ERROR";
  issues: Array<{ path: string; message: string }>;
} {
  return {
    error: "Invalid request parameters",
    code: "VALIDATION_ERROR",
    issues: error.issues.map((issue) => ({
      path: issue.path.join(".") || "root",
      message: issue.message,
    })),
  };
}
