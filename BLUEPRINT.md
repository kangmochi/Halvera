# HALVERA — Master Core Build Blueprint

> **Purpose:** Self-contained, zero-context-loss engineering & compliance blueprint for building **Halvera** in a fresh session.
> **Scope Rule:** **CORE BUILD ONLY** — single-screen quantitative trading workbench, 4 locked API routes, deterministic math engine, Jupiter Swap V2 execution, automated security & benchmark suites, and hackathon submission deliverables. **NO** marketing landing page, blog, pricing page, user auth/DB, Redis, WebSocket daemons, or non-core fluff.

---

## 1. Hackathon Identity, Track & Deadlines

- **Project Name:** `Halvera` *(Swedish: "to halve" — reflects on-chain alpha half-life; verified 0 collisions across Solana/crypto/DeFi/fintech/SaaS)*
- **One-Line Pitch:** *Execution-delay alpha-decay workbench and slippage-gated Jupiter swap terminal for Solana long-tail tokens.*
- **Event:** Long Tail: a CoinGecko API Hackathon on Solana (CoinGecko × Superteam)
- **Target Track (ONLY THIS TRACK — 1 project = 1 track):** **Trading & Financial Markets**
  - **Submission Listing URL:** `https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data`
  - **Prize Pool:** 1st: `$3,000 USDC + 1-yr CoinGecko Lite ($5,988)` | 2nd: `$2,000 USDC + 1-yr Lite` | 3rd: `$1,250 USDC + 1-yr Lite` | 4th–5th: `1-yr Analyst ($1,548)`
- **Builder Details (Verified Eligible — Indonesia is NOT on Excluded Countries List; `HUMAN_ONLY` satisfied):**
  - **Owner:** `pranesta kresa`
  - **Superteam Earn Profile:** `https://superteam.fun/earn/t/Nesrich`
  - **X (Twitter):** `@nestarich07`
  - **GitHub:** `https://github.com/kangmochi` (target public repo: `https://github.com/kangmochi/halvera`)
- **Critical Deadlines (UTC & WIB = UTC+7):**
  - **Internal Freeze (Deploy + Benchmarks + Video Buffer):** `2026-12-15 18:00 UTC` (**`2026-12-16 01:00 WIB`**)
  - **Hard Submission Deadline:** **`2026-12-15 23:59:59 UTC`** (**`2026-12-16 06:59:59 WIB`**)
  - **Winners Announced:** `2026-12-22 12:00 UTC` (**`2026-12-22 19:00 WIB`**)
  - **Complimentary CoinGecko Analyst Key Expiry:** `2026-12-31 23:59 UTC` *(stays active throughout Dec 16–22 judging — preserve the 500k credit cap with Edge caching & request coalescing!)*

---

## 2. Tool & Environment Readiness Matrix

### Already Ready (Verified on User's Windows PC & Accounts)
| Resource | Status | Verified Details |
|---|---|---|
| **Local Runtime** | ✅ READY | `Node v26.13.1`, `npm 11.20.0`, `git 2.56.1.windows.1` |
| **Workspace Path** | ✅ READY | `C:\Users\Ness\.gemini\antigravity\scratch\halvera` |
| **Superteam Earn Profile** | ✅ READY | `https://superteam.fun/earn/t/Nesrich` (Talent profile active) |
| **CoinGecko Analyst API Key** | ✅ RECEIVED | Received via email (`nestarich07@gmail.com`); valid through Dec 31, 2026 (`500k` credits, `500 RPM`, Pro base URL `https://pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`) |
| **Jupiter Server API Key** | ✅ CREATED | Server key from `developers.jup.ag` (`50 req/10s`, `https://api.jup.ag/swap/v2`, header `x-api-key`, Mainnet ONLY) |
| **Helius Solana Mainnet RPC** | ✅ CREATED | Free plan (`1M credits · 10 req/s`, `https://mainnet.helius-rpc.com/?api-key=...`) |

### Still Needed Before Deploy & Submission
| Item | Action Required | Notes |
|---|---|---|
| **`.env.local` (Local Secrets)** | Paste the 3 keys into `.env.local` (git-ignored) | Never paste secrets into chat, git commits, or screenshots |
| **Public GitHub Repo** | Create `https://github.com/kangmochi/halvera` in GitHub Web UI & `git push` | `gh` CLI is not installed globally; standard `git` is installed |
| **Vercel Free Hosting** | Import `kangmochi/halvera` at `vercel.com/new` (or `npx vercel`) + add 3 server env vars | `vercel` CLI is not installed globally; GitHub import is fastest |
| **Mainnet Dust Wallet** | Phantom/Solflare with `~$5–$10` SOL + USDC | Required for 1× live mainnet swap verification & demo video (Jupiter V2 is Mainnet-only) |
| **Demo Video (≤ 3:00)** | Record ≤ 2:50 public/unlisted video (YouTube/Loom/X) | Verify playback in Incognito before submitting |

---

## 3. Hard Compliance & Anti-DQ Guardrails (NEVER VIOLATE)

### Track Judging Lens & 5 Official Criteria
- **Trading Track Lens:** *"Are the numbers right, and is the risk handled?"*
- **FAQ Boundary:** Tools that **size, risk-gate, and execute** positions belong 100% in **Trading & Financial Markets** (not Analytics). Mainnet, devnet, or paper trading are permitted; no requirement to show profits.
- **5 Criteria:** (1) Usefulness, (2) CoinGecko data at work, (3) Execution, (4) Solana integration, (5) Design & demo.

### 6 Zero-Tolerance Anti-DQ Rules
1. **ZERO Leaked API Keys (Instant DQ):** `COINGECKO_PRO_API_KEY`, `JUPITER_API_KEY`, and `SOLANA_RPC_URL` MUST remain strictly server-side. Never prefix with `NEXT_PUBLIC_`, never commit `.env.local`, never bundle into `.next/static/**`.
2. **ZERO Open Catch-All Proxy (Access Terms Revocation Risk):** **FORBIDDEN** to create `/api/cg/[...path]`. Expose **ONLY** the 4 strict, Zod-validated, base58-checked, rate-limited & cached endpoints below.
3. **ZERO Builder Kit `trading-screener` Reskin Risk (Instant DQ):** The official Builder Kit recipe `trading-screener` uses `/top_traders`, `/wallets/pnl`, `/info`, and `/top_holders` with a megafilter feed, a `0–100` score, and a `Buy / Watch / Avoid` decision log.
   - **STRICTLY FORBIDDEN in Halvera:** Megafilter token feeds, generic `0–100` token scores, `Buy / Watch / Avoid` decision logs, or qualitative AI/LLM chat wrappers.
   - **HERO WORKFLOW:** Token-first & size-first **Execution-Delay Alpha-Decay Workbench**: `(Token Mint + Position Size $ + Execution Delay + Hold Horizon)` → **Deterministic Delay-Decay Curve (`+0s / +5s / +15s / +60s / +5m`)** + **Live Jupiter Round-Trip Slippage & `S_max` Cap** + **Edge-Gated Jupiter Swap V2 Execution**.
4. **ZERO Fabricated Data (Instant DQ):** Every non-fallback simulated fill MUST cite a real CoinGecko `tx_hash` + `block_timestamp` (clickable Solscan link). Fallback fills MUST carry an explicit `"1m OHLCV fallback"` badge. Inactive >30d whales MUST be labeled `"No entries in last 30d"` (never fake zeros). Excluded bots (`total_buy_count > 300`) and unroutable pools (`NO_ROUTES_FOUND`) MUST display explicit structured risk states.
5. **Mandatory CoinGecko Brand Attribution & `KIT.md` Section 5 UI Disclaimer:**
   - Display visible **`Data by Coingecko API`** (≥10px legible font, clickable link to `https://www.coingecko.com/en/api`, following `https://brand.coingecko.com/resources/attribution-guide`) in the global footer AND inside every chart/audit card.
   - Display the mandatory `KIT.md` Section 5 disclaimer in the UI:
     > `Data by Coingecko API. Alpha-decay curves, MEV/bot exclusions, max profitable size (S_max), and Edge Gate states are deterministic computations by Halvera on CoinGecko API & Jupiter data — not CoinGecko API fields or financial advice.`
6. **Freshness & Single-Track Rule:** Built from scratch in Dec 2026; submit ONLY to **Trading & Financial Markets**.

---

## 4. Technical Stack & Pinned Compatibility Rules (Node v26 + React 19)

### Dependencies
- **Runtime:** `next@^16` (or `^15`), `react@^19`, `react-dom@^19`, `zod`, `lightweight-charts@^5`, `@solana/kit`, `@solana/client`, `@solana/react-hooks`, `@wallet-ui/react`, `lucide-react`
- **Dev:** `typescript`, **`@types/node@^26`** *(REQUIRED to match local Node v26.13.1 + Vitest)*, `@types/react@^19`, `@types/react-dom@^19`, `tailwindcss@^4`, `vitest`, `jsdom`, `@testing-library/react`, `tsx`

### 3 Mandatory Build Pins (Avoid Common Traps)
1. **No Legacy Wallet Adapter:** **DO NOT** install `@solana/wallet-adapter-react` (causes React 19 peer-dependency conflicts and drags in legacy `@solana/web3.js` v1). Use `@solana/kit` + `@solana/client` (`autoDiscover()`) + `@solana/react-hooks` + `@wallet-ui/react` for Phantom/Solflare/Backpack Wallet Standard support.
2. **`lightweight-charts` v5 API & SSR:** v5 removed `chart.addLineSeries()`. Use `chart.addSeries(LineSeries, opts)` / `AreaSeries` / `HistogramSeries`. Wrap chart components in `'use client'` + `next/dynamic(..., { ssr: false })` and mock canvas/charts in `vitest.setup.ts`.
3. **Zero Client RPC Exposure:** Never expose `SOLANA_RPC_URL` to the browser. Client signs the verified `VersionedTransaction` via Wallet Standard and submits the signed base64 tx to server-side `POST /api/swap/execute`.

### Environment Variables (`.env.example` — Committed With Placeholders Only)
```env
# Server-only secrets — NEVER prefix with NEXT_PUBLIC_
COINGECKO_PRO_API_KEY=your_coingecko_analyst_key_here
JUPITER_API_KEY=your_jupiter_server_api_key_here
SOLANA_RPC_URL=https://mainnet.helius-rpc.com/?api-key=your_helius_key_here

# Public app origin (safe for client)
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

---

## 5. Core Architecture & File Tree (Single-Screen Workbench Only)

```text
halvera/
├─ BLUEPRINT.md                  # This master specification
├─ README.md                     # Mandatory hackathon submission README (checklist in Section 9)
├─ .env.example                  # Placeholder env vars only (ZERO real keys)
├─ next.config.ts                # Strict CSP, X-Frame-Options: DENY, X-Content-Type-Options: nosniff
├─ package.json                  # Includes test, test:security, bench scripts
├─ src/
│  ├─ app/
│  │  ├─ layout.tsx              # Dark quant shell + SolanaProviders
│  │  ├─ page.tsx                # Single-screen Halvera Workbench (NO marketing landing page)
│  │  └─ api/
│  │     ├─ audit/route.ts       # GET  /api/audit?mint=&horizon=
│  │     ├─ quote-curve/route.ts # GET  /api/quote-curve?mint=&userSizeUsd=&slippageBps=
│  │     └─ swap/
│  │        ├─ order/route.ts    # POST /api/swap/order
│  │        └─ execute/route.ts  # POST /api/swap/execute
│  ├─ lib/
│  │  ├─ presets.ts              # 4 verified post-Sept-2023 Solana mainnet mints + USDC quote mint
│  │  ├─ coingecko.ts            # Typed Pro API client (x-cg-pro-api-key), backoff, call counter
│  │  ├─ jupiter.ts              # Typed Swap V2 client (x-api-key), BigInt base-unit scaling
│  │  ├─ rpc.ts                  # Server-only Helius helper (mint decimals fallback / tx check)
│  │  ├─ math/
│  │  │  ├─ decay.ts             # Event-study buy anchor, +0s/+5s/+15s/+60s/+5m replay, bot filter, median
│  │  │  ├─ sizing.ts            # 2-leg RT_cost(S), Net_EV(d, S), S_max, Edge Gate (shared client+server)
│  │  │  └─ guards.ts            # assertFiniteNumber, anomalous/stale/unroutable structured states
│  │  └─ security/
│  │     ├─ schemas.ts           # Strict Zod + base58 regex validators
│  │     ├─ rate-limit.ts        # Sliding-window per-IP rate limiter
│  │     ├─ coalesce.ts          # In-flight promise deduplicator (Map<string, Promise>)
│  │     └─ tx-verify.ts         # Pre-sign VersionedTransaction feePayer & unexpected-drain verifier
│  └─ components/
│     ├─ SolanaProviders.tsx     # @solana/client + @solana/react-hooks ('use client')
│     ├─ Workbench.tsx           # Preset/mint bar, size/delay/horizon controls, attribution + disclaimer
│     ├─ DecayChart.tsx          # Delay-decay curve (+0s..+5m) + 1m OHLCV (lightweight-charts v5)
│     ├─ SizingCurve.tsx         # Live Jupiter RT slippage vs delayed median edge + S_max marker
│     ├─ SwapGatePanel.tsx       # Edge Gate (OPEN/WARN/BLOCKED) + Wallet Connect + Jupiter V2 swap
│     ├─ CitationTable.tsx       # Auditable fills table: tx_hash + block_timestamp + Solscan links
│     └─ RiskStrip.tsx           # GT Score, mint/freeze authority, LP-drain events, top-10 holders
├─ tests/
│  ├─ math.test.ts               # Deterministic math + fuzz + edge-case tests
│  ├─ tx-verify.test.ts          # Valid vs tampered-drain VersionedTransaction tests
│  ├─ security.test.ts           # SSRF/invalid-base58 400s, rate-limit 429, CSP headers
│  └─ fixtures/                  # Schema-exact recorded CoinGecko & Jupiter fixtures
└─ scripts/
   ├─ scan-bundle.ts             # Scans .next/static/** + public/** for 0 secret leaks
   └─ bench.ts                   # Math throughput + cold/warm latency + coalescing + citation audit
```

---

## 6. Verified Presets & 4 Locked Backend API Routes

### Verified Post-Sept-2023 Mainnet Presets (`src/lib/presets.ts`)
*(Required because CoinGecko `top_traders` Beta covers tokens created after `2023-09-01` and excludes stablecoins/wrapped native tokens.)*

| Symbol | Mainnet Mint Address | Decimals | Launch / Role |
|---|---|---:|---|
| **WIF** | `EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm` | `6` | Nov 2023 — Active long-tail benchmark |
| **POPCAT** | `7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr` | `9` | Dec 2023 — Active memecoin volatility |
| **FARTCOIN** | `9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump` | `6` | Oct 2024 — Pump.fun graduation dynamics |
| **JUP** | `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` | `6` | Jan 2024 — Deep-liquidity contrast preset |
| **USDC** *(Quote)* | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | `6` | Quote & settlement currency |

### Exact 4 Backend Routes (`export const maxDuration = 30` on all routes)
All routes enforce Zod validation (base58 regex `^[1-9A-HJ-NP-Za-km-z]{32,44}$`), per-IP sliding-window rate limits (`429`), and in-flight promise coalescing (`Map<string, Promise>`).

1. **`GET /api/audit?mint=<base58>&horizon=<15m|1h|4h>`**
   - **Cache Header:** `Cache-Control: public, s-maxage=60, stale-while-revalidate=300` *(Vercel Edge CDN serves warm judge clicks in <100ms with 0 upstream calls)*
   - **CoinGecko Pro Upstreams (`https://pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`):**
     - `GET /onchain/networks/solana/tokens/{mint}/info` *(symbol, decimals, `gt_score`, `gt_score_details`, `mint_authority`, `freeze_authority`)*
     - `GET /onchain/networks/solana/tokens/{mint}/pools?page=1` *(primary pool & reserves)*
     - `GET /onchain/networks/solana/tokens/{mint}/top_traders?traders=20` *(aggregate stats; tag & exclude MEV/MM bots with `total_buy_count > 300`)*
     - Top 5 non-bot traders → `GET /onchain/networks/solana/wallets/{addr}/trades?token={mint}&from={now-30d}&to={now}&per_page=100` *(exact second `block_timestamp`, `tx_hash`, `kind`, `pool_address`, `price_to_in_usd`, `volume_in_usd`, `is_anomalous`; note: `top_traders` already provides `realized_pnl_usd` & `unrealized_pnl_usd`, so skip `wallets/{addr}/pnl` on the hot audit path to stay lean)*
     - Select up to **max 6 most-recent qualifying buy events** across those top 5 non-bot traders (`kind === "buy"`, `volume_in_usd >= 100`, `is_anomalous === false`, up to 2 per trader, deduplicated by `(pool_address, T)`) → for each event fetch `GET /onchain/networks/solana/pools/{trade.pool_address}/trades/range?from={T}&to={T+75}&per_page=300` *(Unix seconds; tick-level `+5s / +15s / +60s` replay with exact `tx_hash` & `block_timestamp`)*
     - OHLCV Hold & Fallback Windows: fetch `GET /onchain/networks/solana/pools/{primary_pool}/ohlcv/minute?aggregate=1&limit=1000` *(covers latest 16.6h + chart backdrop)*; for any qualifying buy older than 16h (up to 30d), fetch a targeted window `GET /onchain/networks/solana/pools/{trade.pool_address}/ohlcv/minute?aggregate=1&before_timestamp={T+15000}&limit=260` *(Unix seconds; covers `T` through `T + 4h + 10m` for `+5m` entry, `+15m/+1h/+4h` exit horizons, and badged `1m_ohlcv_fallback` if >300 swaps overflow or 0 swaps in 75s)*
     - `GET /onchain/networks/solana/pools/{primary_pool}/liquidity_events` + `GET /onchain/networks/solana/tokens/{mint}/top_holders`
   - **API Caveats Baked In:** Never use `no_honeypot` on Solana (unsupported), never use removed `community_data`/`developer_data`, never assume webhooks are active, normalize native SOL `11111111111111111111111111111111` to `So11111111111111111111111111111111111111112`.
   - **Call Budget (Mathematically Capped):** `1 (info) + 1 (pools) + 1 (top_traders) + 5 (wallets/trades) + <=6 (trades/range) + <=6 (recent/targeted ohlcv) + 2 (liquidity_events + top_holders)` = **`<= 22` CoinGecko calls** per cold audit (`~2.0–2.5s` parallelized).

2. **`GET /api/quote-curve?mint=<base58>&userSizeUsd=<1..1000000>&slippageBps=<10..500>`**
   - **Cache Header:** `Cache-Control: public, s-maxage=30, stale-while-revalidate=120`
   - **Jupiter Swap V2 Upstream (`https://api.jup.ag/swap/v2/order`, header `x-api-key`, `taker` OMITTED → read-only quote with `transaction: null`):**
     - Standard ladder `S ∈ {$250, $1_000, $5_000, $15_000, $50_000}` (+ `userSizeUsd` if not in ladder).
     - **Wave 1 (parallel):** Buy `USDC(S) -> mint(Q)` using `BigInt` base units (`S * 10^6`).
     - **Wave 2 (parallel):** Sell `mint(Q) -> USDC(S_back)` using exact Wave 1 `outAmount`.
     - **Call Budget:** `10–12` Jupiter calls (`~600–900ms`, 20–24% of `50 req/10s` free key limit).
   - **Client Instant Recompute:** Because `/api/audit` and `/api/quote-curve` are decoupled, toggling delay (`+5s/+15s/+60s/+5m`) or hold horizon (`15m/1h/4h`) recomputes `Net_EV`, `S_max`, and `Edge Gate` in `<1ms` via `src/lib/math/sizing.ts` with **0 extra Jupiter calls**.

3. **`POST /api/swap/order`**
   - **Zod Body:** `{ mint: base58, taker: base58, sizeUsd: 1..100000, delaySec: 5|15|60|300, horizon: "15m"|"1h"|"4h", slippageBps: 10..500, overrideBlockedGate?: boolean }`
   - **Server-Side Edge Gate Enforcement:** Re-evaluates `edgeGate` against cached audit + quote curve; rejects with `409 Conflict` (`EDGE_GATE_BLOCKED`) unless `overrideBlockedGate === true` is explicitly confirmed by the user.
   - Calls `GET https://api.jup.ag/swap/v2/order?inputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&outputMint={mint}&amount={rawUsdc}&taker={taker}&slippageBps={slippageBps}`.
   - Runs **`verifySwapTransaction()`** (`src/lib/security/tx-verify.ts`) to decode the base64 `VersionedTransaction` and verify `feePayer === taker`, bounded slippage, and zero unexpected third-party `SystemProgram.transfer` instructions before returning `{ requestId, transaction, inAmount, outAmount, priceImpactPct, routePlan }`.

4. **`POST /api/swap/execute`**
   - **Zod Body:** `{ requestId: string, signedTransaction: base64 }`
   - Forwards to `POST https://api.jup.ag/swap/v2/execute` (`x-api-key`) and returns `{ status, signature, slot, solscanUrl }`.

---

## 7. Deterministic Quant Math Contract (`src/lib/math/`)

All functions MUST be pure, deterministic, and wrapped with `assertFiniteNumber()` — zero `NaN`, zero `Infinity`, zero LLM hallucination:

1. **MEV/Bot Exclusion:** From `/top_traders`, tag and exclude wallets with `total_buy_count > 300` (surface exact count excluded in UI).
2. **Event-Study Buy Anchoring:** For top 5 non-bot traders, collect 30-day buy events (`kind === "buy"`, `volume_in_usd >= 100`, `is_anomalous === false`), capping at the **6 most-recent qualifying buys** (max 2 per trader, deduplicated by `(pool_address, T)`). Exclude `is_anomalous === true` and `price <= 0` (report count excluded). Label traders with zero buys in 30d as `"No entries in last 30d"`.
3. **Tick-Level Delay Replay (`d ∈ {0, 5, 15, 60, 300}` seconds):**
   - Query `/pools/{trade.pool_address}/trades/range?from={T}&to={T+75}&per_page=300` *(Unix seconds)* on the **exact pool of that buy**.
   - For `d ∈ {5, 15, 60}`: select first clean swap with `block_timestamp >= T + d`, recording exact `price_usd`, `tx_hash`, `block_timestamp`, and `source: "tick_trade"`.
   - For `d = 300` (`+5m`) OR if >300 swaps overflow / 0 swaps occur in window: use the targeted 1m OHLCV window (`before_timestamp={T+15000}&limit=260` for buys >16h old, or the recent `limit=1000` window for buys ≤16h old) close price at `T + d` and tag `source: "1m_ohlcv_fallback"`.
4. **Standardized Forward Hold Horizon (`H ∈ {15m, 1h, 4h}`):**
   - Evaluate exit price `P_exit(T + H)` from the matching 1m OHLCV window (`recent` for buys ≤16h old; `before_timestamp={T+15000}&limit=260` for buys >16h old). If `T + H > now`, mark `"Open"` and exclude from realized median (never treat as `0%`).
   - Delayed return per event: `R_i(d, H) = (P_exit(T_i + H) - P_entry(T_i + d)) / P_entry(T_i + d)`.
   - Aggregate using **Median** `Median_R(d, H)` (resists single-whale outlier skew), plus **Win Rate** and sample size `n`. Flag `LOW SAMPLE (n < 3)` conservatively when `n < 3`.
5. **Exact 2-Leg Round-Trip Slippage & `S_max`:**
   - `RT_cost(S) = (S - S_back) / S` (computed from Wave 1 + Wave 2 Jupiter quotes in `BigInt`).
   - `Net_EV(d, H, S) = Median_R(d, H) - RT_cost(S)`.
   - **`S_max`:** Largest position size `S` (piecewise-linear interpolation on the ladder) where `Net_EV(d, H, S) >= 0`. If `Median_R(d, H) <= 0` or Jupiter returns `NO_ROUTES_FOUND`, `S_max = $0`.
6. **Edge Gate States:**
   - **`OPEN`:** `Net_EV(d, H, userSizeUsd) > +0.005` (+0.5%), `n >= 3`, routable on Jupiter, no critical LP drain/freeze risk.
   - **`WARN`:** `0 < Net_EV <= +0.005` OR `LOW SAMPLE (n < 3)` OR elevated LP/holder concentration risk.
   - **`BLOCKED`:** `Net_EV <= 0` (`userSizeUsd > S_max`) OR `NO_ROUTES_FOUND` (requires explicit manual Risk Override toggle to proceed).

---

## 8. Verification, Security & Benchmark Suites (Mandatory Before Deploy)

### 1. Unit & Math Suite (`npm run test`)
- `vitest run tests/math.test.ts tests/tx-verify.test.ts`
- Must verify: 0 `NaN`/`Infinity`, MEV bot exclusion (`>300` buys), `is_anomalous` exclusion, unelapsed `"Open"` horizons, `1m_ohlcv_fallback` badge, unroutable `S_max = $0` / `BLOCKED`, valid vs tampered-drain `VersionedTransaction` rejection.

### 2. Automated Security Suite (`npm run test:security`)
- `npm run build && vitest run tests/security.test.ts && npx tsx scripts/scan-bundle.ts && npm audit --omit=dev --audit-level=high` *(runs fresh `next build` first so `.next/static/**` is always freshly scanned)*
- Must verify:
  - **0 secret strings** (`CG-`, `COINGECKO_PRO_API_KEY`, `JUPITER_API_KEY`, `HELIUS`, `x-cg-pro-api-key`) in production `.next/static/**` and `public/**` + `.env.local` in `.gitignore`.
  - **100% `400 Bad Request` with 0 upstream calls** on invalid base58, path-traversal (`../`), SSRF strings, out-of-bounds `sizeUsd`, or invalid `delaySec`.
  - **Per-IP rate limiting (`429`)** and **CSP / `X-Frame-Options: DENY` / `nosniff`** headers verified.

### 3. Automated Benchmark Suite (`npm run bench`)
- `npx tsx scripts/bench.ts` (publish real numbers in `README.md`!)
- Pass targets:
  - **Math Engine Throughput:** 500 trades × 20 traders × 5 delays in **`< 5 ms`**.
  - **Live Cold Audit (3 real preset tokens):** **`<= 3.0s p95`**, **`<= 22` CoinGecko calls**, **`<= 12` Jupiter calls**.
  - **Warm Cache:** **`< 100 ms p95`**, **`0` upstream calls**.
  - **Concurrency Coalescing:** 10 simultaneous cold requests for 1 mint → **`1` upstream batch**, **`0` `429` errors**.
  - **Citation Completeness:** **100%** of non-fallback fills include valid `tx_hash`, `block_timestamp >= T + d`, and finite `price_usd > 0`.

---

## 9. Sprint Plan (Dec 10–15) & Submission Checklist

### Execution Roadmap (4.5 Days + 1-Day Buffer)
- **Phase 1 (Day 1 — Dec 10–11):** Scaffold Next.js + TS + Tailwind + Vitest in `halvera/`, configure `.env.example`/`.env.local`/CSP headers, build `src/lib/math/*` + `src/lib/security/*` + `tests/math.test.ts` & `tests/tx-verify.test.ts` (100% green).
- **Phase 2 (Day 2 — Dec 11–12):** Wire live CoinGecko Pro (`coingecko.ts`) + Jupiter Swap V2 (`jupiter.ts`) + Helius (`rpc.ts`) across the 4 locked API routes + live integration & security test verification (`npm run test:security`).
- **Phase 3 (Day 3 — Dec 12–13):** Build single-screen dark quant UI (`Workbench`, `DecayChart`, `SizingCurve`, `SwapGatePanel`, `CitationTable`, `RiskStrip`, Wallet Standard connect, attribution + disclaimer), run live browser E2E inspection & `npm run bench`.
- **Phase 4 (Day 4 — Dec 13–14):** Push public repo `https://github.com/kangmochi/halvera`, deploy to Vercel (set 3 server env vars), run live smoke test + 1× real mainnet $1–$2 dust swap with user's Phantom/Solflare, capture 2–4 clean screenshots/GIFs, write complete `README.md`.
- **Phase 5 (Day 5 — Dec 15, Freeze by Dec 16 01:00 WIB):** Record ≤ 2:50 demo video (verify in Incognito), run final `git log` secret check, submit to Superteam Earn **before `2026-12-16 06:59:59 WIB`**.

### Mandatory `README.md` Sections
1. Project overview & freshness note (*"Built from scratch for the Long Tail Hackathon, Dec 2026"*)
2. **2–4 embedded screenshots / GIFs** (Delay-Decay Curve + Tx Proof Drawer, `S_max` Slippage Curve, Edge Gate Blocked vs. Clear + Live Swap Receipt)
3. Exact local setup & run steps (`git clone`, `npm install`, `cp .env.example .env.local`, `npm run dev`, `npm run test`, `npm run test:security`, `npm run bench`)
4. `## How Coingecko API is used` (exact endpoint table, Analyst-tier role, caching/proxy, attribution)
5. `## How Solana is used` (Wallet Standard `@solana/kit`, Jupiter Swap V2 2-leg round-trip sizing + execution, Solscan verification)
6. Security & Benchmark results summary

### Superteam Earn Submission Form Fields (`.../listing/long-tail-trading-and-financial-markets-with-coingecko-data`)
- **Live App URL:** `https://<halvera>.vercel.app`
- **Public GitHub Repo [req]:** `https://github.com/kangmochi/halvera`
- **Demo Video ≤ 3 min [req]:** Public/unlisted YouTube, Loom, or X link (target `2:45`)
  - `0:00–0:25` Problem (raw block-0 PnL hides latency + slippage decay) → introduce **Halvera**
  - `0:25–1:10` Click live preset → show `<2.5s` CoinGecko Analyst replay (`+0s → +5s → +15s → +60s → +5m`) + open **Tx Proof Drawer** (`tx_hash` → Solscan)
  - `1:10–1:55` Slide size past `S_max` → live Jupiter 2-leg round-trip slippage triggers **Edge Gate `BLOCKED`** (*"risk handled"*)
  - `1:55–2:30` Lower size under `S_max` → **Edge Gate `OPEN`** → connect wallet → sign & execute live $1–$2 mainnet Jupiter V2 swap → show Solscan receipt
  - `2:30–2:50` Show visible `Data by Coingecko API` attribution + `KIT.md` disclaimer + security/benchmark pass summary
- **Project Name & One-Line Pitch [req]:** `Halvera — Execution-delay alpha-decay workbench and slippage-gated Jupiter swap terminal for Solana long-tail tokens.`
- **Role of CoinGecko API [req]:** Detail Analyst-tier on-chain endpoints (`top_traders`, `wallets/trades`, `pools/trades/range`, `ohlcv/minute`, `liquidity_events`, `top_holders`, `tokens/info`) powering deterministic tick-level delay replay impossible with RPC/DEX routers alone.
- **How Solana is Used [req]:** Detail `@solana/kit` Wallet Standard, Jupiter Swap V2 `/order` & `/execute` 2-leg round-trip sizing + edge-gated mainnet execution, and Solscan tx verification.
- **Team Members' X Handles [req]:** `@nestarich07`
- **API Feedback [opt]:** Constructive developer feedback on CoinGecko Analyst Solana endpoints.
