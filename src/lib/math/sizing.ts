import { USDC_DECIMALS } from "../presets";
import {
  assertFiniteNumber,
  assertNonNegativeFiniteNumber,
  assertPositiveFiniteNumber,
  evaluateTokenRisk,
  type RiskFlagCode,
  type TokenRiskAssessment,
} from "./guards";

export const OPEN_NET_EV_THRESHOLD = 0.005; // +0.5%
export const MIN_SAMPLE_SIZE = 3;

const USDC_SCALE = 10 ** USDC_DECIMALS; // 1_000_000
const BIGINT_RATIO_PRECISION = 1_000_000_000n; // 1e9 sub-ppb precision

export interface QuoteLadderPoint {
  readonly sizeUsd: number;
  readonly routable: boolean;
  readonly rtCost: number | null;
  readonly inAmountUsdc?: string;
  readonly outAmountToken?: string;
  readonly outAmountBackUsdc?: string;
  readonly buyPriceImpactPct?: number | null;
  readonly sellPriceImpactPct?: number | null;
  readonly errorCode?: string | null;
}

export type EdgeGateState = "OPEN" | "WARN" | "BLOCKED";

export interface EdgeGateEvaluation {
  readonly state: EdgeGateState;
  readonly netEv: number | null;
  readonly medianReturn: number | null;
  readonly rtCost: number | null;
  readonly sMaxUsd: number;
  readonly userSizeUsd: number;
  readonly sampleSize: number;
  readonly routable: boolean;
  readonly requiresOverride: boolean;
  readonly flags: readonly RiskFlagCode[];
  readonly reasons: readonly string[];
}

/**
 * Converts a USD position size into exact USDC BigInt base units (6 decimals).
 */
export function usdToUsdcBaseUnits(sizeUsd: number): bigint {
  const safeUsd = assertPositiveFiniteNumber(sizeUsd, "sizeUsd");
  const rawMicroUsdc = Math.round(safeUsd * USDC_SCALE);
  if (!Number.isFinite(rawMicroUsdc) || rawMicroUsdc <= 0) {
    throw new Error(`Position size $${sizeUsd} converts to non-positive USDC base units.`);
  }
  return BigInt(rawMicroUsdc);
}

/**
 * Converts exact USDC BigInt base units (6 decimals) back to a finite USD number.
 */
export function usdcBaseUnitsToUsd(rawAmount: bigint | string): number {
  const value = typeof rawAmount === "bigint" ? rawAmount : BigInt(rawAmount);
  if (value < 0n) {
    throw new Error(`USDC base units cannot be negative: ${value.toString()}`);
  }
  const whole = value / BigInt(USDC_SCALE);
  const frac = value % BigInt(USDC_SCALE);
  return assertNonNegativeFiniteNumber(
    Number(whole) + Number(frac) / USDC_SCALE,
    "usdcUsd"
  );
}

/**
 * Exact BigInt round-trip cost:
 * RT_cost(S) = (S - S_back) / S
 * Computed in BigInt base units before converting to a finite JS number.
 */
export function computeRoundTripCost(
  inAmountUsdc: bigint | string,
  outAmountBackUsdc: bigint | string
): number {
  const sIn = typeof inAmountUsdc === "bigint" ? inAmountUsdc : BigInt(inAmountUsdc);
  const sBack =
    typeof outAmountBackUsdc === "bigint"
      ? outAmountBackUsdc
      : BigInt(outAmountBackUsdc);

  if (sIn <= 0n) {
    throw new Error(`Input USDC base units must be > 0, received ${sIn.toString()}`);
  }
  if (sBack < 0n) {
    throw new Error(`Return USDC base units cannot be negative, received ${sBack.toString()}`);
  }

  // Cross-slot drift or RFQ skew between Wave 1 and Wave 2 can yield sBack > sIn;
  // round-trip execution friction cannot be negative (never inflate Net_EV > Median_R).
  if (sBack >= sIn) {
    return 0;
  }

  // Exact IEEE-754 float division when within MAX_SAFE_INTEGER (up to ~$9B USDC),
  // otherwise high-precision 1e9 BigInt scaling.
  const diff = sIn - sBack;
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  if (sIn <= maxSafe && diff <= maxSafe && diff >= -maxSafe) {
    return assertNonNegativeFiniteNumber(Number(diff) / Number(sIn), "rtCost");
  }

  const scaled = (diff * BIGINT_RATIO_PRECISION) / sIn;
  return assertNonNegativeFiniteNumber(
    Number(scaled) / Number(BIGINT_RATIO_PRECISION),
    "rtCost"
  );
}

/**
 * Net_EV(d, H, S) = Median_R(d, H) - RT_cost(S)
 */
export function computeNetEv(medianReturn: number, rtCost: number): number {
  const safeMedian = assertFiniteNumber(medianReturn, "medianReturn");
  const safeRtCost = Math.max(0, assertFiniteNumber(rtCost, "rtCost"));
  return assertFiniteNumber(safeMedian - safeRtCost, "netEv");
}

function sortLadder(ladder: readonly QuoteLadderPoint[]): QuoteLadderPoint[] {
  return ladder
    .filter((pt) => Number.isFinite(pt.sizeUsd) && pt.sizeUsd > 0)
    .slice()
    .sort((a, b) => a.sizeUsd - b.sizeUsd);
}

/**
 * Computes S_max: the largest position size S (via piecewise-linear interpolation
 * along the live Jupiter quote ladder) where Net_EV(d, H, S) >= 0.
 *
 * Rules:
 * - If medianReturn <= 0 or null or all points unroutable (NO_ROUTES_FOUND) -> S_max = 0.
 * - Never extrapolates above the highest quoted routable size or into unroutable points.
 * - Never interpolates below the smallest quoted size when even the smallest size is unprofitable
 *   (fixed AMM pool fees do not go to 0 at S -> 0).
 */
export function computeSmax(
  medianReturn: number | null,
  ladder: readonly QuoteLadderPoint[]
): number {
  if (medianReturn === null || !Number.isFinite(medianReturn) || medianReturn <= 0) {
    return 0;
  }

  const sorted = sortLadder(ladder);
  if (sorted.length === 0) {
    return 0;
  }

  // Extract contiguous routable prefix (stop at the first unroutable liquidity boundary)
  const routablePrefix: Array<{ sizeUsd: number; netEv: number }> = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const pt = sorted[i]!;
    if (!pt.routable || pt.rtCost === null || !Number.isFinite(pt.rtCost)) {
      break;
    }
    const netEv = computeNetEv(medianReturn, Math.max(0, pt.rtCost));
    routablePrefix.push({ sizeUsd: pt.sizeUsd, netEv });
  }

  if (routablePrefix.length === 0) {
    return 0;
  }

  // Evaluate all segments across the routable prefix so non-monotonic RFQ/AMM ladders
  // (e.g., $2 or $250 dipping below 0 while $1,000 is profitable) still report the true
  // largest breakeven size S_max without collapsing to $0.
  let maxS = 0;
  for (let i = 0; i < routablePrefix.length; i += 1) {
    const curr = routablePrefix[i]!;
    if (curr.netEv >= 0) {
      maxS = Math.max(maxS, curr.sizeUsd);
    }

    if (i < routablePrefix.length - 1) {
      const next = routablePrefix[i + 1]!;
      if (curr.netEv >= 0 && next.netEv < 0) {
        const evSpan = curr.netEv - next.netEv; // strictly > 0
        if (evSpan > 0) {
          const t = curr.netEv / evSpan;
          const crossing = curr.sizeUsd + t * (next.sizeUsd - curr.sizeUsd);
          maxS = Math.max(maxS, crossing);
        }
      }
    }
  }

  return assertNonNegativeFiniteNumber(maxS, "sMaxUsd");
}

/**
 * Estimates round-trip cost at an arbitrary userSizeUsd from a cached quote ladder
 * so UI delay/horizon/size adjustments recompute in <1ms with 0 extra Jupiter calls.
 */
export function interpolateRtCostAtSize(
  userSizeUsd: number,
  ladder: readonly QuoteLadderPoint[]
): { routable: boolean; rtCost: number | null; exactMatch: boolean } {
  const safeSize = assertPositiveFiniteNumber(userSizeUsd, "userSizeUsd");
  const sorted = sortLadder(ladder);

  if (sorted.length === 0) {
    return { routable: false, rtCost: null, exactMatch: false };
  }

  // Exact match check (within half-cent tolerance matching 2-decimal cent rounding)
  for (let i = 0; i < sorted.length; i += 1) {
    const pt = sorted[i]!;
    if (Math.abs(pt.sizeUsd - safeSize) < 0.005) {
      const valid = pt.routable && pt.rtCost !== null && Number.isFinite(pt.rtCost);
      return {
        routable: valid,
        rtCost: valid ? Math.max(0, pt.rtCost!) : null,
        exactMatch: true,
      };
    }
  }

  const routablePts = sorted.filter(
    (pt): pt is QuoteLadderPoint & { rtCost: number } =>
      pt.routable && pt.rtCost !== null && Number.isFinite(pt.rtCost)
  );
  if (routablePts.length === 0) {
    return { routable: false, rtCost: null, exactMatch: false };
  }

  // If any smaller or equal point in the full ladder is unroutable, larger sizes are unroutable
  for (const pt of sorted) {
    if (pt.sizeUsd <= safeSize && (!pt.routable || pt.rtCost === null)) {
      return { routable: false, rtCost: null, exactMatch: false };
    }
  }

  const first = routablePts[0]!;
  if (safeSize < first.sizeUsd) {
    return { routable: true, rtCost: Math.max(0, first.rtCost), exactMatch: false };
  }

  for (let i = 0; i < routablePts.length - 1; i += 1) {
    const left = routablePts[i]!;
    const right = routablePts[i + 1]!;
    if (safeSize >= left.sizeUsd && safeSize <= right.sizeUsd) {
      // Check if an unroutable point sits between left and right
      const unroutableBetween = sorted.some(
        (pt) =>
          pt.sizeUsd > left.sizeUsd &&
          pt.sizeUsd <= safeSize &&
          (!pt.routable || pt.rtCost === null)
      );
      if (unroutableBetween) {
        return { routable: false, rtCost: null, exactMatch: false };
      }
      const span = right.sizeUsd - left.sizeUsd;
      const t = span > 0 ? (safeSize - left.sizeUsd) / span : 0;
      const leftCost = Math.max(0, left.rtCost);
      const rightCost = Math.max(0, right.rtCost);
      const rtCost = assertNonNegativeFiniteNumber(
        leftCost + t * (rightCost - leftCost),
        "interpolatedRtCost"
      );
      return { routable: true, rtCost, exactMatch: false };
    }
  }

  const last = routablePts[routablePts.length - 1]!;
  // If there's an unroutable point above last in the ladder, we cannot assume sizes > last are routable
  const hasHigherUnroutable = sorted.some(
    (pt) => pt.sizeUsd > last.sizeUsd && (!pt.routable || pt.rtCost === null)
  );
  if (hasHigherUnroutable) {
    return { routable: false, rtCost: null, exactMatch: false };
  }

  return { routable: true, rtCost: Math.max(0, last.rtCost), exactMatch: false };
}

export interface EdgeGateInput {
  readonly medianReturn: number | null;
  readonly sampleSize: number;
  readonly userSizeUsd: number;
  readonly ladder: readonly QuoteLadderPoint[];
  readonly risk?: TokenRiskAssessment;
}

/**
 * Shared client + server Edge Gate evaluator.
 *
 * - OPEN:    Net_EV(d, H, userSizeUsd) > +0.005 (+0.5%), n >= 3, routable on Jupiter,
 *            userSizeUsd <= S_max, no critical or elevated token risk.
 * - WARN:    0 < Net_EV <= +0.005 OR LOW SAMPLE (n < 3) OR elevated LP/holder concentration risk.
 * - BLOCKED: Net_EV <= 0 (userSizeUsd > S_max) OR NO_ROUTES_FOUND OR no realized events
 *            OR critical freeze/mint/LP-drain risk (requires explicit manual Risk Override toggle).
 */
export function evaluateEdgeGate(input: EdgeGateInput): EdgeGateEvaluation {
  const userSizeUsd = assertPositiveFiniteNumber(input.userSizeUsd, "userSizeUsd");
  const sampleSize = assertNonNegativeFiniteNumber(input.sampleSize, "sampleSize");
  const medianReturn =
    input.medianReturn === null
      ? null
      : assertFiniteNumber(input.medianReturn, "medianReturn");

  const sMaxUsd = computeSmax(medianReturn, input.ladder);
  const quoteAtSize = interpolateRtCostAtSize(userSizeUsd, input.ladder);
  const riskEval = evaluateTokenRisk(input.risk);

  const flags: RiskFlagCode[] = [...riskEval.flags];
  const reasons: string[] = [...riskEval.reasons];

  const hasLowSample = sampleSize < MIN_SAMPLE_SIZE;
  if (hasLowSample) {
    flags.push("LOW_SAMPLE");
    reasons.push(`LOW SAMPLE (n = ${sampleSize} < ${MIN_SAMPLE_SIZE}).`);
  }

  if (!quoteAtSize.routable || quoteAtSize.rtCost === null) {
    flags.push("NO_ROUTES_FOUND");
    reasons.push("NO_ROUTES_FOUND: Token is not routable on Jupiter at requested size.");
    return {
      state: "BLOCKED",
      netEv: null,
      medianReturn,
      rtCost: null,
      sMaxUsd: 0,
      userSizeUsd,
      sampleSize,
      routable: false,
      requiresOverride: true,
      flags,
      reasons,
    };
  }

  if (medianReturn === null || sampleSize === 0) {
    flags.push("NO_REALIZED_EVENTS");
    reasons.push("No realized delay-decay events available to confirm positive edge.");
    return {
      state: "BLOCKED",
      netEv: null,
      medianReturn: null,
      rtCost: quoteAtSize.rtCost,
      sMaxUsd: 0,
      userSizeUsd,
      sampleSize,
      routable: true,
      requiresOverride: true,
      flags,
      reasons,
    };
  }

  const netEv = computeNetEv(medianReturn, quoteAtSize.rtCost);

  let isBlocked = false;
  if (netEv <= 0) {
    isBlocked = true;
    flags.push("NEGATIVE_NET_EV");
    reasons.push(
      `Net EV is ${(netEv * 100).toFixed(2)}% (<= 0%) after ${(quoteAtSize.rtCost * 100).toFixed(2)}% round-trip slippage.`
    );
  }
  if (userSizeUsd > sMaxUsd) {
    isBlocked = true;
    flags.push("SIZE_EXCEEDS_SMAX");
    reasons.push(
      `Position size $${userSizeUsd.toLocaleString("en-US")} exceeds S_max ($${Math.floor(sMaxUsd).toLocaleString("en-US")}).`
    );
  }
  if (riskEval.hasCriticalRisk) {
    isBlocked = true;
  }

  if (isBlocked) {
    return {
      state: "BLOCKED",
      netEv,
      medianReturn,
      rtCost: quoteAtSize.rtCost,
      sMaxUsd,
      userSizeUsd,
      sampleSize,
      routable: true,
      requiresOverride: true,
      flags,
      reasons,
    };
  }

  // Positive Net EV and within S_max; check WARN conditions
  let isWarn = false;
  if (netEv <= OPEN_NET_EV_THRESHOLD) {
    isWarn = true;
    flags.push("THIN_MARGIN");
    reasons.push(
      `Thin positive Net EV (${(netEv * 100).toFixed(2)}% <= +0.50% buffer).`
    );
  }
  if (hasLowSample || riskEval.hasElevatedRisk) {
    isWarn = true;
  }

  if (isWarn) {
    return {
      state: "WARN",
      netEv,
      medianReturn,
      rtCost: quoteAtSize.rtCost,
      sMaxUsd,
      userSizeUsd,
      sampleSize,
      routable: true,
      requiresOverride: false,
      flags,
      reasons,
    };
  }

  return {
    state: "OPEN",
    netEv,
    medianReturn,
    rtCost: quoteAtSize.rtCost,
    sMaxUsd,
    userSizeUsd,
    sampleSize,
    routable: true,
    requiresOverride: false,
    flags,
    reasons: [
      `Edge cleared: Net EV +${(netEv * 100).toFixed(2)}% > +0.50% with n = ${sampleSize} realized fills.`,
    ],
  };
}
