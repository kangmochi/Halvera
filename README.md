<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/halvera-logo-night.svg" />
    <source media="(prefers-color-scheme: light)" srcset="public/brand/halvera-logo-day.svg" />
    <img alt="halvera" src="public/brand/halvera-logo-night.svg" height="56" />
  </picture>
</p>

**Deterministic execution-delay alpha-decay workbench and slippage-gated Jupiter Swap V2 terminal for Solana long-tail tokens.**

> **Built from scratch for the Long Tail: a CoinGecko API Hackathon on Solana (CoinGecko × Superteam), December 2026.**
> **Live App:** [https://halvera.vercel.app](https://halvera.vercel.app) (`/`, [`/terminal`](https://halvera.vercel.app/terminal)) · **Demo Video (2m 36s):** [Watch on YouTube](https://youtu.be/MPazSciby_c) · **Track:** Trading & Financial Markets (*"Are the numbers right, and is the risk handled?"*)

---

## Why Halvera Exists

Naive on-chain copy-trading and "top-trader" screens evaluate wallets at **block-0 entry prices** with **zero round-trip slippage**—and routinely mix human directional whales with high-frequency MEV/MM bots (`10,000+` swaps). On Solana long-tail tokens, execution latency (`+5s` to `+5m`) and 2-leg DEX price impact frequently erase 100% of raw block-0 alpha.

**Halvera** (*"See where alpha halves"*) is an open-mint quantitative trading workbench (zero LLM chat wrappers, zero opaque 0–100 token scores, zero hardcoded token-preset buttons) that lets traders audit **any Solana mainnet SPL token** and answer two concrete pre-trade questions before signing a single transaction:

1. **Does the edge survive real execution delay?** — Deterministic tick-level event-study replay across `+0s / +5s / +15s / +60s / +5m` and standardized forward hold horizons (`15m / 1h / 4h`), excluding MEV/MM bots (`total_buy_count > 300`) and anomalous fills (`is_anomalous === true`), with clickable Solscan `tx_hash` citations for every non-fallback fill and transparent `1m OHLCV fallback` badges.
2. **At what exact dollar size does Jupiter round-trip slippage kill the edge?** — Live 2-leg Jupiter Swap V2 round-trip quotes (`USDC → Token → USDC`) in exact `BigInt` base units compute `RT_cost(S)`, `Net_EV(d, H, S) = Median_R(d, H) - RT_cost(S)`, and the exact breakeven cap **`S_max`**. Both client and server enforce a fail-closed **Edge Gate (`OPEN` / `WARN` / `BLOCKED`)**, rejecting negative-EV, over-sized, or active-mint/freeze-authority orders with HTTP `409 Conflict` unless the trader confirms an explicit Manual Risk Override.

---

## Demo Video (2m 36s — Product Intro + Live Mainnet Swap)

Watch the full hackathon submission walkthrough (product architecture intro + un-mocked Solana Mainnet `$BONK` audit, fail-closed Edge Gate, Phantom Wallet Standard signing, and finalized Solscan receipt):

- **YouTube (1080p):** [https://youtu.be/MPazSciby_c](https://youtu.be/MPazSciby_c)

---

## Screenshots

### 1. Monochrome Landing Page & Open Solana Mint Launcher (`/`)
![Halvera Landing Page — See where alpha halves](docs/screenshots/01-landing-hero.png)

### 2. Two-Column Quant Terminal — Alpha Decay Curve & Sticky Edge Gate (`/terminal`)
![Halvera Terminal — Alpha Decay Curve, Token Health Strip and Fail-Closed Edge Gate](docs/screenshots/02-terminal-alpha-decay.png)

### 3. Jupiter Swap V2 Round-Trip Slippage Curve, `S_max` & Quote Ladder Breakdown (`$250`–`$50k`)
![Halvera Slippage and S_max Curve with Collapsible 5-Row Quote Ladder](docs/screenshots/03-slippage-smax-ladder.png)

### 4. Auditable Tx Replay Proof Drawer (Solscan `tx_hash` + `1m OHLCV fallback` Badge) & CoinGecko Attribution Footer
![Halvera Tx Replay Proof Drawer and CoinGecko Attribution Footer](docs/screenshots/04-tx-replay-proof-footer.png)

---

## Live Solana Mainnet Verification

Halvera has been tested end-to-end on **Solana Mainnet** with a real Phantom wallet (`@solana/kit` Wallet Standard + Jupiter Swap V2 `/order` & `/execute`), including Phantom Lighthouse v0 transaction injection, native Ed25519 signature verification, and finalized on-chain settlement:

- **Live Swap #1 (`$1 USDC → 308.18 $PENGU`):** Verified `7` instructions (`feePayer = taker`), Slot `481264899` — Confirmed & Finalized on Solscan.
- **Live Swap #2 (`$1 USDC → 525,610.95 $BONK`):** Audited live in `698ms`, Edge Gate verified `BLOCKED` (`-0.28%` Net EV, `S_max = $0`), explicit Manual Risk Override tested with pre-sign allowlist + `50 bps` cap + Ed25519/HMAC verification enforced, Slot `481267038` — Confirmed & Finalized on Solscan via Jupiter Aggregator v6.

---

## Local Setup & Run Commands

### Prerequisites
- **Node.js `v26.x`** (verified on `v26.13.1`, `npm 11.20.0`)
- Server-only API credentials (never prefixed with `NEXT_PUBLIC_`):
  - CoinGecko Analyst/Pro API Key (`COINGECKO_PRO_API_KEY`)
  - Jupiter Swap V2 Server API Key (`JUPITER_API_KEY`)
  - Helius Solana Mainnet RPC URL (`SOLANA_RPC_URL`)
  - *(Recommended)* Dedicated 32-byte HMAC secret for stateless swap order tokens (`ORDER_TOKEN_SECRET`; falls back to `JUPITER_API_KEY` if unset)

### 1. Clone, Install & Configure Environment
```bash
git clone https://github.com/kangmochi/Halvera.git
cd Halvera
npm install
cp .env.example .env.local
```

Populate `.env.local` (git-ignored) with your server-only keys:
```env
COINGECKO_PRO_API_KEY=your_coingecko_analyst_key_here
JUPITER_API_KEY=your_jupiter_server_api_key_here
SOLANA_RPC_URL=https://mainnet.helius-rpc.com/?api-key=your_helius_key_here
ORDER_TOKEN_SECRET=your_random_32_byte_hex_secret_here
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

### 2. Run Development Server & Verification Suites
```bash
# Start Landing (/) and Terminal (/terminal) at http://localhost:3000
npm run dev

# Deterministic math, 200-scenario fuzzing, & VersionedTransaction security tests (46 tests)
npm run test

# Full automated security gate (fresh build + 14 API/header security tests + bundle leak scan + npm audit)
npm run test:security

# Automated benchmark suite (math throughput + live cold/warm latency + coalescing + citation completeness)
npm run bench

# Strict TypeScript typecheck
npm run typecheck
```

---

## How Coingecko API is used

**Data by Coingecko API** ([https://www.coingecko.com/en/api](https://www.coingecko.com/en/api)) powers Halvera's entire on-chain historical event-study, tick-level execution-delay replay, and token risk strip across **any Solana mainnet SPL token with an indexed DEX pool** (even long-tail tokens not listed on the main CoinGecko coin directory)—capabilities that cannot be reconstructed from a DEX quote router or raw Solana RPC alone.

### Analyst-Tier Pro Endpoints (`https://pro-api.coingecko.com/api/v3`, server header `x-cg-pro-api-key`)

| Endpoint | Role in Halvera |
|---|---|
| `GET /onchain/networks/solana/tokens/{mint}/info` | Token symbol, decimals, CoinGecko GT Score + component breakdown, `mint_authority`, `freeze_authority`, holder distribution |
| `GET /onchain/networks/solana/tokens/{mint}/pools?page=1` | Primary liquidity pool selection, DEX metadata, spot price (with quote-token orientation handling), and USD reserve depth |
| `GET /onchain/networks/solana/tokens/{mint}/top_traders?traders=20` | Identifies top wallets and flags/excludes MEV/MM bots (`total_buy_count > 300`, including `Infinity` / `1e400` guards), surfacing exact excluded bot counts |
| `GET /onchain/networks/solana/wallets/{addr}/trades` | Fetches 30-day buy history for eligible non-bot top traders (`is_anomalous` filtered; inactive wallets labeled `"No entries in last 30d"`) |
| `GET /onchain/networks/solana/pools/{pool}/trades` | Transparent secondary anchor mode (`pool_whale_flow_24h`) when all non-bot top-20 all-time traders have zero entries in the last 30 days, excluding known MEV bot & atomic sandwich addresses |
| `GET /onchain/networks/solana/pools/{pool}/trades/range` | Exact-second tick-level replay in `[T, T + 75s]` for `+5s / +15s / +60s` simulated fills with verifiable `tx_hash` & `block_timestamp` |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute` | 1m OHLCV backdrop (`lightweight-charts` v5), zero-lookahead `+15m / +1h / +4h` exit horizon pricing (60s bar completion + `candle.open` inside open bars), `+5m` entry pricing, and badged `"1m OHLCV fallback"` when `>300` swaps overflow or 0 swaps occur in window |
| `GET /onchain/networks/solana/pools/{pool}/liquidity_events` | Pool LP-removal monitoring (gracefully displays `"Not tracked on DEX"` on unsupported Solana DEXs and `"Partial (truncated)"` when cursor pagination truncates) |
| `GET /onchain/networks/solana/tokens/{mint}/top_holders` | Top-10 holder concentration percentage & >24h staleness detection feeding elevated-concentration `WARN` checks |

### Caching, Rate Protection & Locked Proxy Architecture
- **Zero Open Catch-All Proxy:** No `/api/cg/[...path]` route exists. All CoinGecko access runs strictly server-side behind `GET /api/audit` (one of **4 locked, Zod-validated, 32-byte base58-checked routes**).
- **Hard Call Cap & Coalescing:** Every cold audit is mathematically capped at **`<= 22` physical CoinGecko HTTP calls** (including retries), deduplicates simultaneous cold requests via a bounded in-flight `InFlightCoalescer`, and caches responses with `Cache-Control: public, s-maxage=60, stale-while-revalidate=300` + true-LRU TTL cache to preserve the 500k credit cap during judging.
- **Brand Attribution & Disclaimer:** Visible **`Data by Coingecko API`** links appear in the terminal header, chart card, blotter card, landing footer, and global terminal footer alongside the verbatim deterministic computation disclaimer:
  > *Data by Coingecko API. Alpha-decay curves, MEV/bot exclusions, max profitable size (S_max), and Edge Gate states are deterministic computations by Halvera on CoinGecko API & Jupiter data — not CoinGecko API fields or financial advice.*

---

## How Solana is used

Halvera integrates modern Solana execution and verification end-to-end with **zero legacy `@solana/web3.js` v1**, **zero client-side RPC URL exposure**, and **zero Zod/`eval` CSP violations in client bundles**:

1. **Wallet Standard (`@solana/kit` + `@solana/client` + `@solana/react-hooks`):**
   - Auto-discovers Phantom, Solflare, and Backpack via `autoDiscover()` in `src/components/SolanaProviders.tsx`.
   - Runs as a wallet-only client (zero browser RPC requests), preserving strict `Content-Security-Policy: connect-src 'self'`.
2. **Jupiter Swap V2 2-Leg Round-Trip Sizing (`GET /api/quote-curve`):**
   - Queries `https://api.jup.ag/swap/v2/order` (`x-api-key`, `taker` omitted for read-only quotes) across the USD ladder `{$250, $1,000, $5,000, $15,000, $50,000}` (+ custom `userSizeUsd`) using exact `BigInt` USDC base units (`S * 10^6`).
   - Uses bounded concurrency (`<= 2` concurrent requests per wave), inter-wave token-bucket pacing, and **incremental 2-call dust-quote merging** (switching to `$1` or `$2` merges into the warm standard ladder in only 2 Jupiter calls instead of 12), capped at `MAX_JUPITER_PHYSICAL_CALLS = 24`.
   - Computes exact 2-leg `RT_cost(S) = (S - S_back) / S`, non-monotonic-safe piecewise-linear `S_max`, and structured `NO_ROUTES_FOUND` states.
3. **Fail-Closed Edge Gate & Multi-Layer Pre-Sign / Post-Sign Security (`POST /api/swap/order` & `POST /api/swap/execute`):**
   - **Audit Fail-Fast Gate (`409 EDGE_GATE_BLOCKED`):** `POST /api/swap/order` evaluates the audit first—tokens with active `freeze_authority`, active `mint_authority`, critical LP drain, `0` realized events, or non-positive delayed median return fail fast with `409` and **0 Jupiter calls** unless `overrideBlockedGate: true` is explicitly confirmed.
   - **Quote-to-Order Integrity & Drift Guard:** Verifies exact `inAmount`, integer `slippageBps <= requested`, `otherAmountThreshold` floor, and fails closed (`409 QUOTE_DRIFT_EXCEEDED`) if `priceImpactPct` is missing, `|priceImpactPct| > 15%`, or live `outAmount` drifts `> 5%` worse than the gated quote ladder.
   - **Default-Deny `VersionedTransaction` Verifier (`src/lib/security/tx-verify.ts`):** Decodes legacy & v0 wire transactions using `@solana/kit` before and after signing to enforce:
     - `feePayer === taker` (or explicit verified JupiterZ gasless relayer with `taker` as co-signer)
     - Strict top-level program allowlist (Jupiter V6/Order Engine, DFlow, OKX, ComputeBudget, System, SPL Token/Token-2022, ATA, Memo, Lighthouse) & bounded ComputeBudget priority fees (`<= 0.01 SOL`)
     - Bounded slippage `[10..500 bps]` and zero trailing unparsed wire bytes
     - Zero unexpected third-party `SystemProgram.transfer` (allowlisted Jito tip cap `<= 0.002 SOL`), `CreateAccount`, `Assign`, nonce, or SPL Token `Transfer` / `Approve` / `SetAuthority` / third-party `CloseAccount` tampering
   - **Stateless HMAC `orderToken` + v0 ALT-Aware Core Instruction Binding + Native Ed25519 Verification (`src/lib/security/order-token.ts`):**
     - `POST /api/swap/order` fails closed (`422`) if transaction binding cannot be computed and mints a single-use, **120s** HMAC-SHA256 `orderToken` bound to `(requestId, taker, feePayer, gasless, slippageBps, messageHash, coreIxHash)`.
     - `coreIxHash` resolves v0 Address Lookup Table entries to canonical `(tableAddress, entryIndex, W|R)` per core instruction, keeping Phantom Lighthouse / ComputeBudget guard insertions 100% compatible while rejecting any substituted instruction or `READONLY → WRITABLE` privilege escalation.
     - `POST /api/swap/execute` verifies the HMAC token (verify-before-consume so failed `422` checks never burn the token), verifies **native `node:crypto` Ed25519 signatures** over `messageBytes`, enforces single-use replay protection (`403 ORDER_TOKEN_REPLAYED`), and relays to Jupiter Swap V2 `/execute`.
4. **Helius Server-Only RPC & Solscan Verification:**
   - `src/lib/rpc.ts` uses `SOLANA_RPC_URL` strictly server-side for SPL mint decimal fallbacks (`getTokenSupply`) and signature status checks (`getSignatureStatuses`), redacting all provider tokens and query keys from errors.
   - Every non-fallback replay fill and every executed swap receipt links directly to `https://solscan.io/tx/<signature>`.

---

## Security & Benchmark Results Summary

### Automated Test & Security Suite (`npm run test` & `npm run test:security` — 60 / 60 PASS)
- **Unit, Math, Fuzz & Tx Verification (`npm run test`):** **46 / 46 PASS**
  - `tests/math.test.ts` (**23 tests**): 200-scenario seeded fuzzing with `0` `NaN`/`Infinity`, overflow-safe `computeMedian`, critical `mintAuthorityActive` & `freezeAuthorityActive` `BLOCKED` gating, fail-closed `UNKNOWN_AUTHORITY`, zero-lookahead 60s bar completion, quote-token OHLCV orientation, and incremental 2-call dust-quote cache merge.
  - `tests/tx-verify.test.ts` (**23 tests**): legacy/v0 & gasless JupiterZ txs, native Ed25519 signature rejection of fake 64-byte sigs, v0 ALT-aware Phantom Lighthouse compatibility, `READONLY → WRITABLE` escalation rejection, fail-closed empty binding rejection, audit fail-fast `409` (0 Jupiter calls), bounded `<= 2` Jupiter ladder concurrency, clean upstream `429` headers, and SOL-drain / CPI / `SystemProgram.assign` / SPL Token attack rejections.
- **API & Header Security (`tests/security.test.ts`):** **14 / 14 PASS** — 100% `400 Bad Request` with **0 upstream calls** on invalid base58, non-32-byte addresses, USDC self-swaps, path traversal (`../`), SSRF URLs, out-of-bounds `sizeUsd`, and invalid `delaySec`; spoof-resistant IP rate-limiting `429` + `Retry-After`; bounded `InFlightCoalescer` & true-LRU `TtlCache`; server-side `409 EDGE_GATE_BLOCKED`; `422 TX_VERIFICATION_FAILED` on SOL-drain tx; production CSP (`default-src 'self'`, `connect-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`; exact 4-route lock check.
- **Bundle Secret & CSP Scan (`scripts/scan-bundle.ts`):** **PASS** — **0 secret leaks** across 91 client/public/prerendered files, **0** `.map` files, **`ZOD_EVAL_HITS=0`** across `.next/static/chunks/*.js` (Zod fully decoupled from browser bundles via `src/lib/security/address.ts`), `.env.local` verified in `.gitignore`.
- **Dependency Audit (`npm audit --omit=dev --audit-level=high`):** **PASS** — **0 vulnerabilities**.
- **External & Live Production Verification:**
  - Independently screened across **60 live Solana SPL audits** (big-cap + micro-cap `<$3M` MCAP): **100% audit HTTP 200**, `0` crashes, `0` `NaN`/`Infinity`, `0` call-budget leaks, `0` Vercel runtime errors.
  - Live browser verification on `https://halvera.vercel.app`: **0 uncaught JS errors**, **0 hydration errors**, **0 CSP violations**, SPA `?mint=` URL synchronization, `<1ms` client recomputation.

### Automated Benchmark Suite (`npm run bench` — 7 / 7 PASS)

| Benchmark Metric | Measured Result | Pass Target | Status |
|---|---:|---:|---|
| **Math Engine Throughput** (`500` trades × `20` traders × `5` delays) | **`4.179 ms`** median (`2.821 ms` min) | `< 5 ms` | **PASS** |
| **Live Cold Audit p95** (`WIF`, `POPCAT`, `FARTCOIN`) | **`2,599 ms`** (`1,469` / `1,815` / `2,599 ms`) | `<= 3,000 ms` | **PASS** |
| **CoinGecko Calls per Cold Audit** | **max `17`** (`17` / `13` / `15`) | `<= 22` | **PASS** |
| **Jupiter Calls per Quote Curve** | **max `10`** (`2` for incremental dust merge) | `<= 12` | **PASS** |
| **Warm Cache p95 & Upstream Calls** | **`0.02 ms`**, **`0`** upstream calls | `< 100 ms`, `0` calls | **PASS** |
| **Concurrency Coalescing** (`10×` simultaneous cold `JUP`) | **`1`** upstream batch, **`9`** coalesced, **`14`** CG calls total, **`0`** `429` | `1` batch, `0` `429` | **PASS** |
| **Citation Completeness** (non-fallback tick fills) | **`48 / 48` (`100.0%`)** valid `tx_hash`, `ts >= T + d`, `price > 0` | `100%` | **PASS** |

---

## Architecture (2 Routes + 4 Locked API Routes)

```text
src/
├─ app/
│  ├─ layout.tsx                  # Monochrome obsidian shell (Gloock/Work Sans/IBM Plex Mono) + SolanaProviders
│  ├─ error.tsx                   # Monochrome global runtime error boundary
│  ├─ page.tsx                    # Flagship Landing Page (/) with open Solana mint launcher
│  ├─ terminal/page.tsx           # Two-column Halvera Terminal Workbench (/terminal)
│  └─ api/
│     ├─ audit/route.ts           # GET  /api/audit?mint=&horizon=        (s-maxage=60, SWR=300)
│     ├─ quote-curve/route.ts     # GET  /api/quote-curve?mint=&userSizeUsd=&slippageBps= (s-maxage=30, SWR=120)
│     └─ swap/
│        ├─ order/route.ts        # POST /api/swap/order                  (Fail-fast Edge Gate 409 + tx-verify + HMAC)
│        └─ execute/route.ts      # POST /api/swap/execute                (Ed25519 + ALT-aware binding + Jupiter V2)
├─ lib/
│  ├─ presets.ts                  # Default mint normalizer, USDC quote mint, & attribution constants
│  ├─ coingecko.ts                # Typed CoinGecko Analyst Pro client + 22-call budget cap
│  ├─ jupiter.ts                  # Typed Jupiter Swap V2 client + BigInt 2-wave ladder + 2-call dust quote
│  ├─ rpc.ts                      # Server-only Helius RPC helper (decimals fallback / signature status)
│  ├─ client/                     # Headless hooks (useHalveraWorkbench, useHalveraSwap)
│  ├─ math/{decay,sizing,guards}.ts
│  ├─ security/{address,schemas,rate-limit,coalesce,tx-verify,order-token}.ts
│  └─ services/{audit-service,quote-service}.ts
└─ components/
   ├─ SolanaProviders.tsx         # Wallet-Standard-only provider (0 client RPC)
   ├─ chrome/{AmbientBackdrop,DotMatrixWordmark}.tsx
   ├─ landing/HalveraLanding.tsx
   └─ terminal/{TerminalWorkspace,TerminalCharts,TerminalBlotter,TerminalSwapTicket}.tsx
```

---

## Brand Assets

All official vector (`.svg`) and high-resolution raster (`.png`) logo assets live in [`public/brand/`](public/brand/):

| Asset | Night Mode (Dark UI) | Day Mode (Light UI) |
|---|---|---|
| **Horizontal Logo (SVG)** | [`halvera-logo-night.svg`](public/brand/halvera-logo-night.svg) | [`halvera-logo-day.svg`](public/brand/halvera-logo-day.svg) |
| **Horizontal Logo (Transparent PNG)** | [`halvera-logo-night.png`](public/brand/halvera-logo-night.png) | [`halvera-logo-day.png`](public/brand/halvera-logo-day.png) |
| **Squircle App Icon (SVG)** | [`halvera-icon-night.svg`](public/brand/halvera-icon-night.svg) | [`halvera-icon-day.svg`](public/brand/halvera-icon-day.svg) |
| **Squircle App Icon (512×512 PNG)** | [`halvera-icon-night.png`](public/brand/halvera-icon-night.png) | [`halvera-icon-day.png`](public/brand/halvera-icon-day.png) |
| **16:9 Showcase Banner (1600×900 PNG)** | [`halvera-banner-night.png`](public/brand/halvera-banner-night.png) | [`halvera-banner-day.png`](public/brand/halvera-banner-day.png) |
