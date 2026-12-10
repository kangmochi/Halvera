export class MathInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MathInvariantError";
  }
}

/**
 * Strictly asserts that a value is a finite JavaScript number (not NaN, Infinity, -Infinity).
 */
export function assertFiniteNumber(value: unknown, label = "value"): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new MathInvariantError(
      `Expected finite number for ${label}, received ${String(value)}`
    );
  }
  return value;
}

/**
 * Strictly asserts that a value is a strictly positive (> 0) finite number.
 */
export function assertPositiveFiniteNumber(value: unknown, label = "value"): number {
  const num = assertFiniteNumber(value, label);
  if (num <= 0) {
    throw new MathInvariantError(
      `Expected strictly positive finite number for ${label}, received ${num}`
    );
  }
  return num;
}

/**
 * Strictly asserts that a value is a non-negative (>= 0) finite number.
 */
export function assertNonNegativeFiniteNumber(value: unknown, label = "value"): number {
  const num = assertFiniteNumber(value, label);
  if (num < 0) {
    throw new MathInvariantError(
      `Expected non-negative finite number for ${label}, received ${num}`
    );
  }
  return num;
}

/**
 * Safely coerces an unknown API field (number or numeric string) into a finite number,
 * returning null instead of NaN/Infinity for dirty upstream fields.
 */
export function safeFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export type FillSource = "tick_trade" | "1m_ohlcv_fallback";

export type HorizonOutcomeStatus = "realized" | "open" | "missing_exit";

export type TraderActivityStatus =
  | "active"
  | "no_entries_30d"
  | "excluded_mev_bot";

export type RiskFlagCode =
  | "LOW_SAMPLE"
  | "NO_ROUTES_FOUND"
  | "FREEZE_AUTHORITY_ACTIVE"
  | "MINT_AUTHORITY_ACTIVE"
  | "UNKNOWN_AUTHORITY"
  | "LP_DRAIN_EVENT"
  | "HIGH_HOLDER_CONCENTRATION"
  | "THIN_MARGIN"
  | "NEGATIVE_NET_EV"
  | "SIZE_EXCEEDS_SMAX"
  | "NO_REALIZED_EVENTS"
  | "STALE_AUDIT_DATA"
  | "MEV_BOTS_EXCLUDED"
  | "ANOMALOUS_TRADES_EXCLUDED"
  | "OHLCV_FALLBACK_USED";

export interface TokenRiskAssessment {
  readonly mintAuthorityActive: boolean | null;
  readonly freezeAuthorityActive: boolean | null;
  readonly recentLpDrainDetected: boolean;
  readonly lpDrainPct?: number | null;
  readonly top10HolderPct?: number | null;
  readonly gtScore?: number | null;
  readonly staleData?: boolean;
}

export interface EvaluatedTokenRisk {
  readonly hasCriticalRisk: boolean;
  readonly hasElevatedRisk: boolean;
  readonly flags: readonly RiskFlagCode[];
  readonly reasons: readonly string[];
}

export const ELEVATED_TOP10_HOLDER_PCT = 50;
export const ELEVATED_LP_DRAIN_PCT = 10;

/**
 * Classifies on-chain token risk metadata into deterministic critical vs. elevated states.
 * Never fabricates missing fields: null/undefined metrics are skipped rather than treated as 0.
 */
export function evaluateTokenRisk(risk?: TokenRiskAssessment): EvaluatedTokenRisk {
  if (!risk) {
    return {
      hasCriticalRisk: false,
      hasElevatedRisk: false,
      flags: [],
      reasons: [],
    };
  }

  let hasCriticalRisk = false;
  let hasElevatedRisk = false;
  const flags: RiskFlagCode[] = [];
  const reasons: string[] = [];

  if (risk.freezeAuthorityActive === true) {
    hasCriticalRisk = true;
    flags.push("FREEZE_AUTHORITY_ACTIVE");
    reasons.push("Token freeze authority is still active.");
  }

  if (risk.recentLpDrainDetected) {
    hasCriticalRisk = true;
    flags.push("LP_DRAIN_EVENT");
    const pctText =
      risk.lpDrainPct != null && Number.isFinite(risk.lpDrainPct)
        ? ` (${risk.lpDrainPct.toFixed(1)}% removed)`
        : "";
    reasons.push(`Critical recent LP drain event detected${pctText}.`);
  } else if (
    risk.lpDrainPct != null &&
    Number.isFinite(risk.lpDrainPct) &&
    risk.lpDrainPct > ELEVATED_LP_DRAIN_PCT
  ) {
    hasElevatedRisk = true;
    flags.push("LP_DRAIN_EVENT");
    reasons.push(
      `Elevated recent LP removals detected (${risk.lpDrainPct.toFixed(1)}%).`
    );
  }

  if (risk.mintAuthorityActive === true) {
    hasElevatedRisk = true;
    flags.push("MINT_AUTHORITY_ACTIVE");
    reasons.push("Token mint authority is active (supply can be inflated).");
  }

  if (risk.freezeAuthorityActive === null || risk.mintAuthorityActive === null) {
    hasElevatedRisk = true;
    flags.push("UNKNOWN_AUTHORITY");
    reasons.push("Freeze/mint authority telemetry is unavailable (UNKNOWN).");
  }

  if (
    risk.top10HolderPct != null &&
    Number.isFinite(risk.top10HolderPct) &&
    risk.top10HolderPct > ELEVATED_TOP10_HOLDER_PCT
  ) {
    hasElevatedRisk = true;
    flags.push("HIGH_HOLDER_CONCENTRATION");
    reasons.push(
      `Elevated top-10 holder concentration (${risk.top10HolderPct.toFixed(1)}% > ${ELEVATED_TOP10_HOLDER_PCT}%).`
    );
  }

  if (risk.staleData) {
    hasElevatedRisk = true;
    flags.push("STALE_AUDIT_DATA");
    reasons.push("Audit telemetry is stale.");
  }

  return {
    hasCriticalRisk,
    hasElevatedRisk,
    flags,
    reasons,
  };
}
