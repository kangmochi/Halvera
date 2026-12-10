import { normalizeSolanaMint } from "./presets";
import { BASE58_ADDRESS_REGEX, BASE58_SIGNATURE_REGEX } from "./security/schemas";

const RPC_TIMEOUT_MS = 4_000;

function assertServerOnly(): void {
  if (typeof window !== "undefined") {
    throw new Error("rpc.ts must only be imported on the server.");
  }
}

function getRpcUrl(): string {
  assertServerOnly();
  const url = process.env.SOLANA_RPC_URL?.trim();
  if (!url) {
    throw new Error("Missing server environment variable SOLANA_RPC_URL");
  }
  return url;
}

/**
 * Redacts full RPC URLs (both query-string keys and path-based tokens like Alchemy/QuickNode)
 * before surfacing any error text.
 */
export function sanitizeRpcError(err: unknown, rpcUrl?: string): string {
  let raw = err instanceof Error ? err.message : String(err);
  if (rpcUrl) {
    raw = raw.split(rpcUrl).join("[REDACTED_RPC_URL]");
  }
  raw = raw.replace(/https?:\/\/[^\s"'<>]+/gi, "[REDACTED_RPC_URL]");
  raw = raw.replace(/((?:api[-_]?key|key|token)=)[^&\s"']+/gi, "$1[REDACTED]");
  return raw;
}

async function rpcCall<T>(
  method: string,
  params: unknown[],
  fetchImpl: typeof fetch = fetch
): Promise<T> {
  const url = getRpcUrl();
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });

    if (!res.ok) {
      throw new Error(`RPC HTTP ${res.status} on ${method}`);
    }

    const json = (await res.json()) as {
      result?: T;
      error?: { code?: number; message?: string };
    };
    if (json.error) {
      throw new Error(`RPC error (${json.error.code ?? "unknown"}): ${json.error.message ?? "failed"}`);
    }
    return json.result as T;
  } catch (err) {
    throw new Error(sanitizeRpcError(err, url));
  }
}

/**
 * Server-only Helius fallback to fetch SPL token mint decimals when CoinGecko /info
 * omits decimals for a newly launched long-tail token.
 */
export async function fetchMintDecimalsFromRpc(
  mint: string,
  fetchImpl: typeof fetch = fetch
): Promise<number | null> {
  try {
    const normalized = normalizeSolanaMint(mint);
    if (!BASE58_ADDRESS_REGEX.test(normalized)) {
      return null;
    }
    const result = await rpcCall<{
      value?: { decimals?: number };
    }>("getTokenSupply", [normalized], fetchImpl);
    const decimals = result?.value?.decimals;
    return typeof decimals === "number" && Number.isInteger(decimals) ? decimals : null;
  } catch {
    return null;
  }
}

export interface SignatureStatusSummary {
  readonly signature: string;
  readonly confirmationStatus: string | null;
  readonly slot: number | null;
  readonly confirmed: boolean;
  readonly err: unknown;
}

/**
 * Server-only Helius tx confirmation check (never exposes RPC URL to the client).
 */
export async function fetchSignatureStatusFromRpc(
  signature: string,
  fetchImpl: typeof fetch = fetch
): Promise<SignatureStatusSummary | null> {
  try {
    const trimmed = signature.trim();
    if (!BASE58_SIGNATURE_REGEX.test(trimmed)) {
      return null;
    }
    const result = await rpcCall<{
      value?: Array<{
        slot?: number;
        confirmationStatus?: string | null;
        err?: unknown;
      } | null>;
    }>("getSignatureStatuses", [[trimmed], { searchTransactionHistory: true }], fetchImpl);

    const status = result?.value?.[0];
    if (!status) {
      return {
        signature,
        confirmationStatus: null,
        slot: null,
        confirmed: false,
        err: null,
      };
    }

    return {
      signature,
      confirmationStatus: status.confirmationStatus ?? null,
      slot: typeof status.slot === "number" ? status.slot : null,
      confirmed:
        status.err == null &&
        (status.confirmationStatus === "confirmed" ||
          status.confirmationStatus === "finalized"),
      err: status.err ?? null,
    };
  } catch {
    return null;
  }
}
