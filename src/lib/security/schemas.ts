import { isAddress } from "@solana/kit";
import { z } from "zod";
import { normalizeSolanaMint, USDC_MINT } from "../presets";

export const BASE58_ADDRESS_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const BASE58_SIGNATURE_REGEX = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
export const BASE64_TX_REGEX =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
export const REQUEST_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const STRICT_DECIMAL_REGEX = /^\d+(?:\.\d+)?$/;
const STRICT_INT_REGEX = /^\d+$/;

function roundUsdToCents(value: number): number {
  return Math.round(value * 100) / 100;
}

const strictDecimalQueryNumber = z
  .union([
    z.number(),
    z
      .string()
      .trim()
      .refine((val) => STRICT_DECIMAL_REGEX.test(val), "Must be a valid decimal number")
      .transform((val) => Number(val)),
  ])
  .refine(Number.isFinite, "Must be a finite number");

const strictIntQueryNumber = z
  .union([
    z.number(),
    z
      .string()
      .trim()
      .refine((val) => STRICT_INT_REGEX.test(val), "Must be a valid decimal integer")
      .transform((val) => Number(val)),
  ])
  .refine((val) => Number.isInteger(val), "Must be an integer");

/**
 * Strict Solana base58 public key / mint validator.
 * Verifies both base58 regex and exact 32-byte decoded Solana address length via @solana/kit.
 * Rejects path traversal (../), URLs, SSRF payloads, whitespace, and non-32-byte strings.
 */
export const solanaAddressSchema = z
  .string()
  .min(32, "Invalid Solana address length")
  .max(44, "Invalid Solana address length")
  .refine(
    (val) => BASE58_ADDRESS_REGEX.test(val) && isAddress(val),
    "Must be a valid 32-byte base58 Solana address (32-44 chars, no 0/O/I/l or special characters)"
  );

const nonUsdcTargetMintSchema = solanaAddressSchema.refine(
  (val) => normalizeSolanaMint(val) !== USDC_MINT,
  "Target mint cannot be USDC (quote currency)"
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
  mint: nonUsdcTargetMintSchema,
  userSizeUsd: strictDecimalQueryNumber
    .refine((val) => val >= 1, "userSizeUsd must be at least $1")
    .refine((val) => val <= 1_000_000, "userSizeUsd cannot exceed $1,000,000")
    .transform(roundUsdToCents),
  slippageBps: strictIntQueryNumber
    .refine((val) => val >= 10, "slippageBps must be at least 10 bps")
    .refine((val) => val <= 500, "slippageBps cannot exceed 500 bps")
    .default(50),
});

export type QuoteCurveQuery = z.infer<typeof quoteCurveQuerySchema>;

/**
 * POST /api/swap/order
 */
export const swapOrderBodySchema = z
  .object({
    mint: nonUsdcTargetMintSchema,
    taker: solanaAddressSchema,
    sizeUsd: z
      .number()
      .refine(Number.isFinite, "sizeUsd must be finite")
      .min(1, "sizeUsd must be at least $1")
      .max(100_000, "sizeUsd cannot exceed $100,000")
      .transform(roundUsdToCents),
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
      .max(2048, "signedTransaction exceeds max encoded Solana transaction size")
      .refine(
        (val) => BASE64_TX_REGEX.test(val),
        "signedTransaction must be valid base64"
      ),
    orderToken: z
      .string()
      .min(16, "orderToken is required")
      .max(768, "orderToken too long")
      .refine(
        (val) => /^[A-Za-z0-9_.-]+$/.test(val),
        "Invalid orderToken format"
      ),
  })
  .strict();

export type SwapExecuteBody = z.infer<typeof swapExecuteBodySchema>;

export function isValidSolanaAddress(value: string): boolean {
  return BASE58_ADDRESS_REGEX.test(value) && isAddress(value);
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
