<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/halvera-logo-night.svg" />
    <source media="(prefers-color-scheme: light)" srcset="public/brand/halvera-logo-day.svg" />
    <img alt="halvera" src="public/brand/halvera-logo-night.svg" height="56" />
  </picture>
</p>

**Execution-delay alpha-decay workbench and slippage-gated Jupiter Swap V2 terminal for Solana long-tail tokens.**

> **Built from scratch for the Long Tail: a CoinGecko API Hackathon on Solana (CoinGecko × Superteam), December 2026.**
> **Live App:** [https://halvera.vercel.app](https://halvera.vercel.app) · **Track:** Trading & Financial Markets (*"Are the numbers right, and is the risk handled?"*)

---

## Why Halvera Exists

Naive on-chain copy-trading and "top-trader" screens evaluate wallets at **block-0 entry prices** with **zero round-trip slippage**—and routinely mix human directional whales with high-frequency MEV/MM bots (`10,000+` swaps). On Solana long-tail tokens, execution latency (`+5s` to `+5m`) and 2-leg DEX price impact frequently erase 100% of raw block-0 alpha.

**Halvera** is a single-screen quantitative trading workbench (zero marketing fluff, zero LLM chat wrappers, zero opaque 0–100 token scores) that answers two concrete pre-trade questions before signing a single Solana transaction:

1. **Does the edge survive real execution delay?** — Deterministic tick-level event-study replay across `+0s / +5s / +15s / +60s / +5m` and standardized forward hold horizons (`15m / 1h / 4h`), excluding MEV/MM bots (`total_buy_count > 300`) and anomalous fills (`is_anomalous === true`), with clickable Solscan `tx_hash` citations for every non-fallback fill.
2. **At what exact dollar size does Jupiter round-trip slippage kill the edge?** — Live 2-leg Jupiter Swap V2 round-trip quotes (`USDC → Token → USDC`) in exact `BigInt` base units compute `RT_cost(S)`, `Net_EV(d, H, S) = Median_R(d, H) - RT_cost(S)`, and the exact breakeven cap **`S_max`**. Both client and server enforce the **Edge Gate (`OPEN` / `WARN` / `BLOCKED`)**, rejecting negative-EV orders with HTTP `409 Conflict` unless the trader confirms an explicit Manual Risk Override.

---

## Screenshots

### 1. Single-Screen Quant Workbench (`$FARTCOIN` — Edge Gate `OPEN`, `S_max = $50,000`)
![Halvera Workbench — FARTCOIN OPEN Edge Gate and S_max Curve](docs/screenshots/01-workbench-fartcoin-open.png)

### 2. Auditable Replay Citations & Expandable Tx Proof Drawer (Solscan `tx_hash` + `1m OHLCV fallback` Badge)
![Halvera Tx Proof Drawer — Solscan Citations and 1m OHLCV Fallback](docs/screenshots/02-tx-proof-drawer.png)

### 3. Slippage Breakeven Crossing & Risk Gating (`$WIF` — Exact `S_max = $935`, Size `$1,000` → Edge Gate `BLOCKED`)
![Halvera Edge Gate BLOCKED — WIF S_max Breakeven Crossing](docs/screenshots/03-edge-gate-blocked-wif.png)

### 4. Top-20 Trader Audit (MEV Bot Exclusions `>300` Buys, `"No entries in last 30d"` & CoinGecko Attribution Footer)
![Halvera Top-20 Trader Audit and Attribution Footer](docs/screenshots/04-trader-audit-footer.png)

---

## Local Setup & Run Commands

### Prerequisites
- **Node.js `v26.x`** (verified on `v26.13.1`, `npm 11.20.0`)
- Server-only API credentials (never prefixed with `NEXT_PUBLIC_`):
  - CoinGecko Analyst/Pro API Key (`COINGECKO_PRO_API_KEY`)
  - Jupiter Swap V2 Server API Key (`JUPITER_API_KEY`)
  - Helius Solana Mainnet RPC URL (`SOLANA_RPC_URL`)

### 1. Clone, Install & Configure Environment
```bash
git clone https://github.com/kangmochi/Halvera.git
cd Halvera
npm install
cp .env.example .env.local
```

Populate `.env.local` (git-ignored) with your three server-only keys:
```env
COINGECKO_PRO_API_KEY=your_coingecko_analyst_key_here
JUPITER_API_KEY=your_jupiter_server_api_key_here
SOLANA_RPC_URL=https://mainnet.helius-rpc.com/?api-key=your_helius_key_here
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

### 2. Run Development Server & Verification Suites
```bash
# Start single-screen workbench at http://localhost:3000
npm run dev

# Deterministic math, fuzzing (200 scenarios), & VersionedTransaction security tests
npm run test

# Full automated security gate (fresh build + SSRF/base58/rate-limit/CSP tests + bundle leak scan + npm audit)
npm run test:security

# Automated benchmark suite (math throughput + live cold/warm latency + coalescing + citation completeness)
npm run bench

# Strict TypeScript typecheck
npm run typecheck
```

---

## How Coingecko API is used

**Data by Coingecko API** ([https://www.coingecko.com/en/api](https://www.coingecko.com/en/api)) powers Halvera's entire on-chain historical event-study, tick-level execution-delay replay, and token risk strip—capabilities that cannot be reconstructed from a DEX quote router or raw Solana RPC alone.

### Analyst-Tier Pro Endpoints (`https://pro-api.coingecko.com/api/v3`, server header `x-cg-pro-api-key`)

| Endpoint | Role in Halvera |
|---|---|
| `GET /onchain/networks/solana/tokens/{mint}/info` | Token symbol, decimals, CoinGecko GT Score + component breakdown, `mint_authority`, `freeze_authority`, holder distribution |
| `GET /onchain/networks/solana/tokens/{mint}/pools?page=1` | Primary liquidity pool selection, DEX metadata, spot price, and USD reserve depth |
| `GET /onchain/networks/solana/tokens/{mint}/top_traders?traders=20` | Identifies top wallets and flags/excludes MEV/MM bots (`total_buy_count > 300`), surfacing exact excluded bot counts |
| `GET /onchain/networks/solana/wallets/{addr}/trades` | Fetches 30-day buy history for eligible non-bot top traders (`is_anomalous` filtered; inactive wallets labeled `"No entries in last 30d"`) |
| `GET /onchain/networks/solana/pools/{pool}/trades` | Transparent secondary anchor mode (`pool_whale_flow_24h`) when all non-bot top-20 all-time traders have zero entries in the last 30 days, excluding known MEV bot addresses |
| `GET /onchain/networks/solana/pools/{pool}/trades/range` | Exact-second tick-level replay in `[T, T + 75s]` for `+5s / +15s / +60s` simulated fills with verifiable `tx_hash` & `block_timestamp` |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute` | 1m OHLCV backdrop (`lightweight-charts` v5), `+15m / +1h / +4h` exit horizon pricing, `+5m` entry pricing, and badged `"1m OHLCV fallback"` when `>300` swaps overflow or 0 swaps occur in window |
| `GET /onchain/networks/solana/pools/{pool}/liquidity_events` | Pool LP-removal monitoring (gracefully displays `"Not tracked on DEX"` when CoinGecko returns HTTP `400` for unsupported Solana DEXs) |
| `GET /onchain/networks/solana/tokens/{mint}/top_holders` | Top-10 holder concentration percentage feeding elevated-concentration `WARN` checks |

### Caching, Rate Protection & Locked Proxy Architecture
- **Zero Open Catch-All Proxy:** No `/api/cg/[...path]` route exists. All CoinGecko access runs strictly server-side behind `GET /api/audit` (one of **4 locked, Zod-validated, base58-checked routes**).
- **Hard Call Cap & Coalescing:** Every cold audit is mathematically capped at **`<= 22` CoinGecko calls** (13–17 calls observed live), deduplicates simultaneous cold requests via an in-flight `Map<string, Promise>` coalescer, and caches responses with `Cache-Control: public, s-maxage=60, stale-while-revalidate=300` + in-memory TTL cache to preserve the 500k credit cap during judging.
- **Brand Attribution & Disclaimer:** Visible **`Data by Coingecko API`** links appear in the header, chart card, citation drawer card, and global footer alongside the deterministic computation disclaimer:
  > *Data by Coingecko API. Alpha-decay curves, MEV/bot exclusions, max profitable size (S_max), and Edge Gate states are deterministic computations by Halvera on CoinGecko API & Jupiter data — not CoinGecko API fields or financial advice.*

---

## How Solana is used

Halvera integrates modern Solana execution and verification end-to-end with **zero legacy `@solana/web3.js` v1** and **zero client-side RPC URL exposure**:

1. **Wallet Standard (`@solana/kit` + `@solana/client` + `@solana/react-hooks`):**
   - Auto-discovers Phantom, Solflare, and Backpack via `autoDiscover()` in `src/components/SolanaProviders.tsx`.
   - Runs as a wallet-only client (zero browser RPC requests), preserving strict `Content-Security-Policy: connect-src 'self'`.
2. **Jupiter Swap V2 2-Leg Round-Trip Sizing (`GET /api/quote-curve`):**
   - Queries `https://api.jup.ag/swap/v2/order` (`x-api-key`, `taker` omitted for read-only quotes) across the USD ladder `{$250, $1,000, $5,000, $15,000, $50,000}` (+ custom `userSizeUsd`) in two waves using exact `BigInt` USDC base units (`S * 10^6`).
   - Wave 1 quotes `USDC(S) → Token(Q)`; Wave 2 quotes `Token(Q) → USDC(S_back)` to compute exact 2-leg `RT_cost(S) = (S - S_back) / S`, piecewise-linear `S_max`, and structured `NO_ROUTES_FOUND` states.
3. **Edge-Gated Swap Execution & Pre-Sign Transaction Verification (`POST /api/swap/order` & `POST /api/swap/execute`):**
   - `POST /api/swap/order` re-evaluates the Edge Gate server-side (rejecting `BLOCKED` orders with `409 EDGE_GATE_BLOCKED` unless `overrideBlockedGate: true` is confirmed), fetches the executable base64 `VersionedTransaction` from Jupiter Swap V2, and inspects the compiled message using `@solana/kit` (`getTransactionDecoder` + `getCompiledTransactionMessageDecoder`) in `src/lib/security/tx-verify.ts` to enforce:
     - `feePayer === taker` (or explicit verified JupiterZ gasless relayer with `taker` as co-signer)
     - Strict top-level program allowlist (Jupiter V6/Order Engine, ComputeBudget, System, SPL Token/Token-2022, ATA, Lighthouse) & bounded ComputeBudget priority fees
     - Bounded slippage `[10..500 bps]` and `quotedSlippageBps <= slippageBps`
     - Live quote-drift guard (`409 QUOTE_DRIFT_EXCEEDED` if `|priceImpactPct| > 15%` or `outAmount` drifts `> 5%` worse than gated ladder)
     - Zero unexpected third-party `SystemProgram.transfer` / `CreateAccount` / `Assign` / nonce or SPL Token `Transfer` / `Approve` / `SetAuthority` / third-party `CloseAccount` tampering
   - `POST /api/swap/order` mints a single-use, 180s HMAC-SHA256 `orderToken` bound to `(requestId, taker)`. Client signs via Wallet Standard `wallet.signTransaction(...)` and submits `{ requestId, signedTransaction, orderToken }` to `POST /api/swap/execute`, which verifies the HMAC token, blocks replays (`403`), enforces taker signature binding (`422`), and forwards to Jupiter Swap V2 `/execute`.
4. **Helius Server-Only RPC & Solscan Verification:**
   - `src/lib/rpc.ts` uses `SOLANA_RPC_URL` strictly server-side for SPL mint decimal fallbacks (`getTokenSupply`) and signature status checks (`getSignatureStatuses`), redacting `?api-key=` from all errors.
   - Every non-fallback replay fill and every executed swap receipt links directly to `https://solscan.io/tx/<signature>`.

---

## Security & Benchmark Results Summary

### Automated Test & Security Suite (`npm run test` & `npm run test:security`)
- **Unit, Math, Fuzz & Tx Verification (`npm run test`):** **44 / 44 PASS** (`tests/math.test.ts` 23 tests including 200-scenario seeded fuzzing with 0 `NaN`/`Infinity`, non-monotonic ladder & negative-RT-cost clamps, fail-closed `UNKNOWN_AUTHORITY`, zero-lookahead 60s bar completion, and quote-token OHLCV orientation; `tests/tx-verify.test.ts` 21 tests validating legacy/v0 & gasless JupiterZ txs, HMAC `orderToken` binding/expiry/replay/taker checks, `QUOTE_DRIFT_EXCEEDED`, ComputeBudget priority-fee caps, and rejecting SOL-drain, CPI rogue-program, `SystemProgram.assign`, and SPL Token `Transfer`/`Approve`/`SetAuthority`/`CloseAccount` attacks).
- **API & Header Security (`tests/security.test.ts`):** **14 / 14 PASS** — 100% `400 Bad Request` with **0 upstream calls** on invalid base58, non-32-byte addresses, USDC self-swaps, path traversal (`../`), SSRF URLs, out-of-bounds `sizeUsd`, and invalid `delaySec`; spoof-resistant IP rate-limiting `429` + `Retry-After`; bounded `InFlightCoalescer` & true LRU `TtlCache`; server-side `409 EDGE_GATE_BLOCKED`; `422 TX_VERIFICATION_FAILED` on mocked SOL-drain tx; production CSP (`default-src 'self'`, `connect-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`; exact 4-route lock check.
- **Bundle Secret Scan (`scripts/scan-bundle.ts`):** **PASS** — **0 secret leaks**, **0** `.map` files across production `.next/static/**` & `.next/chunks/**` bundles; `.env.local` verified in `.gitignore`.
- **Dependency Audit (`npm audit --omit=dev --audit-level=high`):** **PASS** — **0 vulnerabilities**.
- **Live Browser E2E Verification:** **0 uncaught JS errors**, **0 CSP console violations**, `<1ms` client recomputation across delay/horizon/size toggles.

### Automated Benchmark Suite (`npm run bench` — 7 / 7 PASS)

| Benchmark Metric | Measured Result | Pass Target | Status |
|---|---:|---:|---|
| **Math Engine Throughput** (`500` trades × `20` traders × `5` delays) | **`4.179 ms`** median (`2.821 ms` min) | `< 5 ms` | **PASS** |
| **Live Cold Audit p95** (`WIF`, `POPCAT`, `FARTCOIN`) | **`2,599 ms`** (`1,469` / `1,815` / `2,599 ms`) | `<= 3,000 ms` | **PASS** |
| **CoinGecko Calls per Cold Audit** | **max `17`** (`17` / `13` / `15`) | `<= 22` | **PASS** |
| **Jupiter Calls per Quote Curve** | **max `10`** | `<= 12` | **PASS** |
| **Warm Cache p95 & Upstream Calls** | **`0.02 ms`**, **`0`** upstream calls | `< 100 ms`, `0` calls | **PASS** |
| **Concurrency Coalescing** (`10×` simultaneous cold `JUP`) | **`1`** upstream batch, **`9`** coalesced, **`14`** CG calls total, **`0`** `429` | `1` batch, `0` `429` | **PASS** |
| **Citation Completeness** (non-fallback tick fills) | **`48 / 48` (`100.0%`)** valid `tx_hash`, `ts >= T + d`, `price > 0` | `100%` | **PASS** |

---

## Architecture (4 Locked API Routes)

```text
src/
├─ app/
│  ├─ layout.tsx                  # Dark quant shell + Wallet-Standard-only SolanaProviders
│  ├─ page.tsx                    # Single-screen Halvera Workbench
│  └─ api/
│     ├─ audit/route.ts           # GET  /api/audit?mint=&horizon=        (s-maxage=60, SWR=300)
│     ├─ quote-curve/route.ts     # GET  /api/quote-curve?mint=&userSizeUsd=&slippageBps= (s-maxage=30, SWR=120)
│     └─ swap/
│        ├─ order/route.ts        # POST /api/swap/order                  (Edge Gate 409 + tx-verify)
│        └─ execute/route.ts      # POST /api/swap/execute                (Jupiter Swap V2 /execute)
├─ lib/
│  ├─ presets.ts                  # 4 verified post-Sept-2023 mainnet presets + USDC + native SOL normalizer
│  ├─ coingecko.ts                # Typed CoinGecko Analyst Pro client + 22-call budget cap
│  ├─ jupiter.ts                  # Typed Jupiter Swap V2 client + BigInt 2-wave ladder + 429 pacing
│  ├─ rpc.ts                      # Server-only Helius RPC helper (decimals fallback / signature status)
│  ├─ math/{decay,sizing,guards}.ts
│  ├─ security/{schemas,rate-limit,coalesce,tx-verify,order-token}.ts
│  └─ services/{audit-service,quote-service}.ts
└─ components/
   └─ {SolanaProviders,Workbench,RiskStrip,DecayChart,SizingCurve,CitationTable,SwapGatePanel}.tsx
```

---

## Brand Assets (Day & Night Mode)

All official vector (`.svg`) and high-resolution raster (`.png`) logo assets live in [`public/brand/`](public/brand/):

| Asset | Night Mode (Dark UI) | Day Mode (Light UI) |
|---|---|---|
| **Horizontal Logo (SVG)** | [`halvera-logo-night.svg`](public/brand/halvera-logo-night.svg) | [`halvera-logo-day.svg`](public/brand/halvera-logo-day.svg) |
| **Horizontal Logo (Transparent PNG)** | [`halvera-logo-night.png`](public/brand/halvera-logo-night.png) | [`halvera-logo-day.png`](public/brand/halvera-logo-day.png) |
| **Squircle App Icon (SVG)** | [`halvera-icon-night.svg`](public/brand/halvera-icon-night.svg) | [`halvera-icon-day.svg`](public/brand/halvera-icon-day.svg) |
| **Squircle App Icon (512×512 PNG)** | [`halvera-icon-night.png`](public/brand/halvera-icon-night.png) | [`halvera-icon-day.png`](public/brand/halvera-icon-day.png) |
| **16:9 Showcase Banner (1600×900 PNG)** | [`halvera-banner-night.png`](public/brand/halvera-banner-night.png) | [`halvera-banner-day.png`](public/brand/halvera-banner-day.png) |

