import { isAddress } from "@solana/kit";

export const BASE58_ADDRESS_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const BASE64_TX_REGEX =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Lightweight, Zod-free Solana base58 address validator safe for client bundles
 * under strict production CSP (zero eval / Function constructor probes).
 */
export function isValidSolanaAddress(value: string): boolean {
  return BASE58_ADDRESS_REGEX.test(value) && isAddress(value);
}
