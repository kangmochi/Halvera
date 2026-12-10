import { JupiterClient } from "../jupiter";
import { type QuoteLadderPoint } from "../math/sizing";
import { normalizeSolanaMint, USDC_MINT } from "../presets";
import { globalCoalescer, TtlCache } from "../security/coalesce";

export const QUOTE_CACHE_TTL_MS = 30_000;
export const QUOTE_CACHE_SWR_MS = 120_000;

export interface QuoteCurveResponse {
  readonly mint: string;
  readonly quoteMint: typeof USDC_MINT;
  readonly userSizeUsd: number;
  readonly slippageBps: number;
  readonly ladder: readonly QuoteLadderPoint[];
  readonly unroutableCount: number;
  readonly allUnroutable: boolean;
  readonly meta: {
    readonly jupiterCalls: number;
    readonly cached: boolean;
    readonly coalesced: boolean;
    readonly durationMs: number;
    readonly generatedAt: string;
  };
}

export const quoteCurveCache = new TtlCache<QuoteCurveResponse>(200);

export interface RunQuoteCurveOptions {
  readonly fetchImpl?: typeof fetch;
  readonly bypassCache?: boolean;
}

export async function runQuoteCurve(
  mint: string,
  userSizeUsd: number,
  slippageBps: number,
  options: RunQuoteCurveOptions = {}
): Promise<QuoteCurveResponse> {
  const startedAt = performance.now();
  const normalizedMint = normalizeSolanaMint(mint);
  const roundedSize = Math.round(userSizeUsd * 100) / 100;
  const cacheKey = `quote:${normalizedMint}:${roundedSize}:${slippageBps}`;

  if (!options.bypassCache) {
    const cached = quoteCurveCache.get(cacheKey);
    if (cached && !cached.stale) {
      const durationMs = Math.max(
        0,
        Math.round((performance.now() - startedAt) * 100) / 100
      );
      return {
        ...cached.value,
        meta: {
          ...cached.value.meta,
          jupiterCalls: 0,
          cached: true,
          coalesced: false,
          durationMs,
        },
      };
    }
  }

  const { value: fresh, coalesced } = await globalCoalescer.run(
    cacheKey,
    async (): Promise<QuoteCurveResponse> => {
      const batchStart = performance.now();
      const jup = new JupiterClient({ fetchImpl: options.fetchImpl });

      const { ladder, jupiterCalls, unroutableCount } =
        await jup.fetchRoundTripLadder({
          mint: normalizedMint,
          userSizeUsd: roundedSize,
          slippageBps,
        });

      const durationMs = Math.max(
        0,
        Math.round((performance.now() - batchStart) * 100) / 100
      );

      const payload: QuoteCurveResponse = {
        mint: normalizedMint,
        quoteMint: USDC_MINT,
        userSizeUsd: roundedSize,
        slippageBps,
        ladder,
        unroutableCount,
        allUnroutable: ladder.length === 0 || unroutableCount === ladder.length,
        meta: {
          jupiterCalls,
          cached: false,
          coalesced: false,
          durationMs,
          generatedAt: new Date().toISOString(),
        },
      };

      quoteCurveCache.set(
        cacheKey,
        payload,
        QUOTE_CACHE_TTL_MS,
        QUOTE_CACHE_SWR_MS
      );

      return payload;
    }
  );

  return {
    ...fresh,
    meta: {
      ...fresh.meta,
      coalesced,
      jupiterCalls: coalesced ? 0 : fresh.meta.jupiterCalls,
    },
  };
}
