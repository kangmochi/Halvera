export interface TokenPreset {
  readonly symbol: string;
  readonly name: string;
  readonly mint: string;
  readonly decimals: number;
  readonly launchLabel: string;
  readonly role: string;
}

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" as const;
export const USDC_DECIMALS = 6 as const;

export const NATIVE_SOL_RAW_MINT = "11111111111111111111111111111111" as const;
export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112" as const;

/**
 * Verified post-Sept-2023 Solana mainnet tokens compatible with CoinGecko
 * top_traders Beta (covers tokens created after 2023-09-01 and excludes
 * stablecoins and wrapped native tokens).
 */
export const TOKEN_PRESETS: readonly TokenPreset[] = [
  {
    symbol: "WIF",
    name: "dogwifhat",
    mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
    decimals: 6,
    launchLabel: "Nov 2023",
    role: "Active long-tail benchmark",
  },
  {
    symbol: "POPCAT",
    name: "Popcat",
    mint: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
    decimals: 9,
    launchLabel: "Dec 2023",
    role: "Active memecoin volatility",
  },
  {
    symbol: "FARTCOIN",
    name: "Fartcoin",
    mint: "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump",
    decimals: 6,
    launchLabel: "Oct 2024",
    role: "Pump.fun graduation dynamics",
  },
  {
    symbol: "JUP",
    name: "Jupiter",
    mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    decimals: 6,
    launchLabel: "Jan 2024",
    role: "Deep-liquidity contrast preset",
  },
] as const;

export const STANDARD_SIZE_LADDER_USD = [250, 1_000, 5_000, 15_000, 50_000] as const;

export const DELAY_BUCKETS_SEC = [0, 5, 15, 60, 300] as const;
export type DelaySec = (typeof DELAY_BUCKETS_SEC)[number];
export type ExecutableDelaySec = Exclude<DelaySec, 0>;

export const HOLD_HORIZONS = ["15m", "1h", "4h"] as const;
export type HoldHorizon = (typeof HOLD_HORIZONS)[number];

export const HORIZON_SECONDS: Readonly<Record<HoldHorizon, number>> = {
  "15m": 15 * 60,
  "1h": 60 * 60,
  "4h": 4 * 60 * 60,
};

export const COINGECKO_ATTRIBUTION_TEXT = "Data by Coingecko API" as const;
export const COINGECKO_ATTRIBUTION_URL = "https://www.coingecko.com/en/api" as const;
export const HALVERA_DISCLAIMER =
  "Data by Coingecko API. Alpha-decay curves, MEV/bot exclusions, max profitable size (S_max), and Edge Gate states are deterministic computations by Halvera on CoinGecko API & Jupiter data — not CoinGecko API fields or financial advice." as const;

/**
 * Normalizes raw native SOL system-program mint representation returned by
 * some on-chain endpoints into standard Wrapped SOL mint address.
 */
export function normalizeSolanaMint(mint: string): string {
  const trimmed = mint.trim();
  if (trimmed === NATIVE_SOL_RAW_MINT) {
    return WRAPPED_SOL_MINT;
  }
  return trimmed;
}

export function findPresetByMint(mint: string): TokenPreset | undefined {
  const normalized = normalizeSolanaMint(mint);
  return TOKEN_PRESETS.find((preset) => preset.mint === normalized);
}
