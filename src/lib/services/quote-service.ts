import { JupiterClient } from "../jupiter";
import { type QuoteLadderPoint } from "../math/sizing";
import {
  normalizeSolanaMint,
  STANDARD_SIZE_LADDER_USD,
  USDC_MINT,
} from "../presets";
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

export function getCachedQuoteCurve(
  mint: string,
  userSizeUsd: number,
  slippageBps: number
): QuoteCurveResponse | null {
  const normalizedMint = normalizeSolanaMint(mint);
  const roundedSize = Math.round(userSizeUsd * 100) / 100;
  const isStandardSize = (STANDARD_SIZE_LADDER_USD as readonly number[]).includes(
    roundedSize
  );
  const exactKey = `quote:${normalizedMint}:${roundedSize}:${slippageBps}`;
  const standardKey = `quote:${normalizedMint}:standard:${slippageBps}`;
  const cached =
    quoteCurveCache.get(exactKey) ??
    (isStandardSize ? quoteCurveCache.get(standardKey) : null);
  return cached && !cached.stale ? cached.value : null;
}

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
  const isStandardSize = (STANDARD_SIZE_LADDER_USD as readonly number[]).includes(
    roundedSize
  );
  const exactKey = `quote:${normalizedMint}:${roundedSize}:${slippageBps}`;
  const standardKey = `quote:${normalizedMint}:standard:${slippageBps}`;
  const coalesceKey = isStandardSize ? standardKey : exactKey;

  if (!options.bypassCache) {
    const cached =
      quoteCurveCache.get(exactKey) ??
      (isStandardSize ? quoteCurveCache.get(standardKey) : null);
    if (cached && !cached.stale) {
      const durationMs = Math.max(
        0,
        Math.round((performance.now() - startedAt) * 100) / 100
      );
      return {
        ...cached.value,
        userSizeUsd: roundedSize,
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
    coalesceKey,
    async (): Promise<QuoteCurveResponse> => {
      const batchStart = performance.now();
      const jup = new JupiterClient({ fetchImpl: options.fetchImpl });

      // Incremental merge: when a non-standard size (e.g. $1-$2 dust swap) is requested
      // while the standard 5-point ladder is already cached, quote ONLY the 1 custom size
      // (2 Jupiter calls instead of 12) and merge it cleanly into the cached ladder.
      const warmStandard =
        !options.bypassCache && !isStandardSize
          ? quoteCurveCache.get(standardKey)
          : null;

      let ladder: readonly QuoteLadderPoint[];
      let jupiterCalls: number;
      let unroutableCount: number;

      if (warmStandard && !warmStandard.stale) {
        const single = await jup.fetchSingleRoundTripPoint({
          mint: normalizedMint,
          sizeUsd: roundedSize,
          slippageBps,
        });
        const merged = [
          ...warmStandard.value.ladder.filter(
            (pt) => Math.abs(pt.sizeUsd - roundedSize) >= 0.005
          ),
          single.point,
        ].sort((a, b) => a.sizeUsd - b.sizeUsd);
        ladder = merged;
        jupiterCalls = single.jupiterCalls;
        unroutableCount = merged.filter((pt) => !pt.routable).length;
      } else {
        const res = await jup.fetchRoundTripLadder({
          mint: normalizedMint,
          userSizeUsd: roundedSize,
          slippageBps,
        });
        ladder = res.ladder;
        jupiterCalls = res.jupiterCalls;
        unroutableCount = res.unroutableCount;
      }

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
        exactKey,
        payload,
        QUOTE_CACHE_TTL_MS,
        QUOTE_CACHE_SWR_MS
      );
      if (isStandardSize) {
        quoteCurveCache.set(
          standardKey,
          payload,
          QUOTE_CACHE_TTL_MS,
          QUOTE_CACHE_SWR_MS
        );
      } else if (!warmStandard || warmStandard.stale) {
        const standardPoints = ladder.filter((pt) =>
          (STANDARD_SIZE_LADDER_USD as readonly number[]).includes(pt.sizeUsd)
        );
        if (standardPoints.length === STANDARD_SIZE_LADDER_USD.length) {
          const standardUnroutable = standardPoints.filter(
            (pt) => !pt.routable
          ).length;
          quoteCurveCache.set(
            standardKey,
            {
              ...payload,
              userSizeUsd: STANDARD_SIZE_LADDER_USD[1]!,
              ladder: standardPoints,
              unroutableCount: standardUnroutable,
              allUnroutable: standardUnroutable === standardPoints.length,
            },
            QUOTE_CACHE_TTL_MS,
            QUOTE_CACHE_SWR_MS
          );
        }
      }

      return payload;
    }
  );

  return {
    ...fresh,
    userSizeUsd: roundedSize,
    meta: {
      ...fresh.meta,
      coalesced,
      jupiterCalls: coalesced ? 0 : fresh.meta.jupiterCalls,
    },
  };
}
