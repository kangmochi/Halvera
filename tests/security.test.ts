import fs from "node:fs";
import path from "node:path";
import {
  AccountRole,
  address,
  appendTransactionMessageInstruction,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Instruction,
} from "@solana/kit";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import nextConfig, {
  buildContentSecurityPolicy,
  getSecurityHeaders,
} from "../next.config";
import { GET as getAudit } from "../src/app/api/audit/route";
import { GET as getQuoteCurve } from "../src/app/api/quote-curve/route";
import { POST as postSwapExecute } from "../src/app/api/swap/execute/route";
import { POST as postSwapOrder } from "../src/app/api/swap/order/route";
import {
  fetchMintDecimalsFromRpc,
  fetchSignatureStatusFromRpc,
  sanitizeRpcError,
} from "../src/lib/rpc";
import {
  CoalescerCapacityError,
  InFlightCoalescer,
  TtlCache,
} from "../src/lib/security/coalesce";
import {
  auditRateLimiter,
  extractClientIp,
  quoteCurveRateLimiter,
  SlidingWindowRateLimiter,
  swapExecuteRateLimiter,
  swapOrderRateLimiter,
} from "../src/lib/security/rate-limit";
import {
  quoteCurveQuerySchema,
  solanaAddressSchema,
  swapExecuteBodySchema,
  swapOrderBodySchema,
} from "../src/lib/security/schemas";
import { USDC_MINT } from "../src/lib/presets";
import { SYSTEM_PROGRAM_ID } from "../src/lib/security/tx-verify";
import {
  auditResponseCache,
  type AuditResponse,
} from "../src/lib/services/audit-service";
import {
  quoteCurveCache,
  type QuoteCurveResponse,
} from "../src/lib/services/quote-service";

const VALID_MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const VALID_TAKER = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr";
const ATTACKER = "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump";

function makeReq(
  url: string,
  init: { method?: string; body?: string; ip?: string } = {}
): NextRequest {
  const headers = new Headers();
  headers.set("x-forwarded-for", init.ip ?? "203.0.113.10");
  if (init.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  return new NextRequest(url, {
    method: init.method ?? "GET",
    headers,
    body: init.body,
  });
}

function makeSeededAudit(medianReturn: number | null, sampleSize: number): AuditResponse {
  const emptyBuckets = [0, 5, 15, 60, 300].map((delaySec) => ({
    delaySec: delaySec as 0 | 5 | 15 | 60 | 300,
    medianReturn,
    winRate: medianReturn !== null && medianReturn > 0 ? 0.8 : 0.2,
    sampleSize,
    lowSample: sampleSize < 3,
    tickFillCount: sampleSize,
    fallbackFillCount: 0,
    openEventCount: 0,
  }));
  const makeCurve = (horizon: "15m" | "1h" | "4h") => ({
    horizon,
    buckets: emptyBuckets,
    events: [],
    totalQualifyingEvents: sampleSize,
    realizedEventCount: sampleSize,
    openEventCount: 0,
    fallbackFillCount: 0,
    lowSample: sampleSize < 3,
  });
  const curves = {
    "15m": makeCurve("15m"),
    "1h": makeCurve("1h"),
    "4h": makeCurve("4h"),
  } as const;

  return {
    mint: VALID_MINT,
    horizon: "1h",
    token: {
      address: VALID_MINT,
      name: "dogwifhat",
      symbol: "WIF",
      decimals: 6,
      imageUrl: null,
      gtScore: 78,
      gtScoreDetails: null,
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      mintAuthorityRaw: "no",
      freezeAuthorityRaw: "no",
      holderCount: 100000,
    },
    primaryPool: null,
    ohlcvBackdrop: [],
    anchorMode: "top_traders_30d",
    anchorModeNote: null,
    traderAudit: {
      totalTopTradersScanned: 20,
      excludedBotCount: 15,
      inactiveTraderCount: 0,
      excludedAnomalousCount: 0,
      excludedBots: [],
      evaluatedTraders: [],
    },
    risk: {
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      recentLpDrainDetected: false,
      lpDrainPct: null,
      top10HolderPct: 28,
      gtScore: 78,
    },
    liquidityEvents: { supported: false, events: [], totalRemovedUsd: 0, note: null },
    topHolders: { holders: [], top10Percentage: 28, lastUpdatedAt: null },
    activeCurve: curves["1h"],
    curvesByHorizon: curves,
    attribution: {
      text: "Data by Coingecko API",
      url: "https://www.coingecko.com/en/api",
      disclaimer:
        "Data by Coingecko API. Alpha-decay curves, MEV/bot exclusions, max profitable size (S_max), and Edge Gate states are deterministic computations by Halvera on CoinGecko API & Jupiter data — not CoinGecko API fields or financial advice.",
    },
    meta: {
      coingeckoCalls: 0,
      cached: true,
      coalesced: false,
      durationMs: 1,
      generatedAt: new Date().toISOString(),
    },
  };
}

function makeSeededQuote(sizeUsd: number, rtCost: number): QuoteCurveResponse {
  return {
    mint: VALID_MINT,
    quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    userSizeUsd: sizeUsd,
    slippageBps: 50,
    ladder: [
      { sizeUsd: 250, routable: true, rtCost: 0.005, outAmountToken: "2000000000" },
      { sizeUsd, routable: true, rtCost, outAmountToken: "4000000000" },
    ],
    unroutableCount: 0,
    allUnroutable: false,
    meta: {
      jupiterCalls: 0,
      cached: true,
      coalesced: false,
      durationMs: 1,
      generatedAt: new Date().toISOString(),
    },
  };
}

describe("Security Suite — SSRF / Base58 / Bounds Validation (100% 400 with 0 upstream calls)", () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    auditRateLimiter.reset();
    quoteCurveRateLimiter.reset();
    swapOrderRateLimiter.reset();
    swapExecuteRateLimiter.reset();
    auditResponseCache.clear();
    quoteCurveCache.clear();
    fetchSpy.mockReset();
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rejects invalid base58, path traversal, and SSRF strings on /api/audit with 400 and 0 upstream calls", async () => {
    const payloads = [
      "../etc/passwd",
      "..%2F..%2Ftokens",
      "http://169.254.169.254/latest/meta-data",
      "https://evil.example/steal",
      "0OIlInvalidBase58Address123456789012",
      "short",
      "",
    ];

    for (const badMint of payloads) {
      const req = makeReq(
        `http://localhost:3000/api/audit?mint=${encodeURIComponent(badMint)}&horizon=1h`,
        { ip: "198.51.100.1" }
      );
      const res = await getAudit(req);
      expect(res.status).toBe(400);
    }

    // Also invalid horizon
    const badHorizonRes = await getAudit(
      makeReq(`http://localhost:3000/api/audit?mint=${VALID_MINT}&horizon=24h`, {
        ip: "198.51.100.2",
      })
    );
    expect(badHorizonRes.status).toBe(400);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it("rejects out-of-bounds sizeUsd, slippageBps, and SSRF mints on /api/quote-curve with 400 and 0 upstream calls", async () => {
    const urls = [
      `http://localhost:3000/api/quote-curve?mint=../../secret&userSizeUsd=100`,
      `http://localhost:3000/api/quote-curve?mint=${VALID_MINT}&userSizeUsd=0`,
      `http://localhost:3000/api/quote-curve?mint=${VALID_MINT}&userSizeUsd=-500`,
      `http://localhost:3000/api/quote-curve?mint=${VALID_MINT}&userSizeUsd=5000000`,
      `http://localhost:3000/api/quote-curve?mint=${VALID_MINT}&userSizeUsd=100&slippageBps=5`,
      `http://localhost:3000/api/quote-curve?mint=${VALID_MINT}&userSizeUsd=100&slippageBps=999`,
    ];

    for (const url of urls) {
      const res = await getQuoteCurve(makeReq(url, { ip: "198.51.100.3" }));
      expect(res.status).toBe(400);
    }
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it("rejects invalid delaySec, out-of-bounds sizeUsd, invalid taker, and malformed JSON on /api/swap/order & /execute with 0 upstream calls", async () => {
    const badOrders = [
      JSON.stringify({
        mint: VALID_MINT,
        taker: VALID_TAKER,
        sizeUsd: 100,
        delaySec: 0, // 0s is not executable!
        horizon: "1h",
        slippageBps: 50,
      }),
      JSON.stringify({
        mint: VALID_MINT,
        taker: "../traversal",
        sizeUsd: 100,
        delaySec: 15,
        horizon: "1h",
        slippageBps: 50,
      }),
      JSON.stringify({
        mint: VALID_MINT,
        taker: VALID_TAKER,
        sizeUsd: 250_000, // > 100k ceiling
        delaySec: 15,
        horizon: "1h",
        slippageBps: 50,
      }),
      "{broken-json",
    ];

    for (const body of badOrders) {
      const res = await postSwapOrder(
        makeReq("http://localhost:3000/api/swap/order", {
          method: "POST",
          body,
          ip: "198.51.100.4",
        })
      );
      expect(res.status).toBe(400);
    }

    const validOrderToken = "order_token_1234567890.abcdef";
    const badExecutes = [
      JSON.stringify({
        requestId: "../admin",
        signedTransaction: "AAAA".repeat(20),
        orderToken: validOrderToken,
      }),
      JSON.stringify({
        requestId: "req-1",
        signedTransaction: "not*base64!",
        orderToken: validOrderToken,
      }),
      JSON.stringify({
        requestId: "req-1",
        signedTransaction: "AAAA".repeat(20),
        // missing orderToken
      }),
      JSON.stringify({
        requestId: "req-1",
        signedTransaction: "AAAA".repeat(20),
        orderToken: "short",
      }),
      JSON.stringify({
        requestId: "req-1",
        signedTransaction: "AAAA".repeat(20),
        orderToken: "bad/order/token/with/slashes",
      }),
      "{broken",
    ];

    for (const body of badExecutes) {
      const res = await postSwapExecute(
        makeReq("http://localhost:3000/api/swap/execute", {
          method: "POST",
          body,
          ip: "198.51.100.5",
        })
      );
      expect(res.status).toBe(400);
    }

    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });
});

describe("Security Suite — Rate Limiting (429), Server Edge Gate (409) & Tampered Tx Blocking", () => {
  beforeEach(() => {
    auditRateLimiter.reset();
    quoteCurveRateLimiter.reset();
    swapOrderRateLimiter.reset();
    swapExecuteRateLimiter.reset();
    auditResponseCache.clear();
    quoteCurveCache.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("enforces per-IP sliding-window rate limiting with 429 and Retry-After header", async () => {
    const ip = "203.0.113.99";
    // 20 requests allowed on /api/audit (returns 400 on invalid mint, still counts against rate limiter)
    for (let i = 0; i < 20; i += 1) {
      const res = await getAudit(
        makeReq("http://localhost:3000/api/audit?mint=bad", { ip })
      );
      expect(res.status).toBe(400);
    }
    const blocked = await getAudit(
      makeReq("http://localhost:3000/api/audit?mint=bad", { ip })
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBeTruthy();
    expect(blocked.headers.get("X-RateLimit-Remaining")).toBe("0");
  });

  it("enforces server-side Edge Gate (409 EDGE_GATE_BLOCKED) unless overrideBlockedGate=true", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    // Seed negative Net EV (-1% return vs 2% RT cost)
    auditResponseCache.set(`audit:${VALID_MINT}`, makeSeededAudit(-0.01, 5), 60_000, 60_000);
    quoteCurveCache.set(`quote:${VALID_MINT}:1000:50`, makeSeededQuote(1000, 0.02), 30_000, 30_000);

    const res = await postSwapOrder(
      makeReq("http://localhost:3000/api/swap/order", {
        method: "POST",
        ip: "203.0.113.55",
        body: JSON.stringify({
          mint: VALID_MINT,
          taker: VALID_TAKER,
          sizeUsd: 1000,
          delaySec: 15,
          horizon: "1h",
          slippageBps: 50,
          overrideBlockedGate: false,
        }),
      })
    );

    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; edgeGate: { state: string } };
    expect(body.code).toBe("EDGE_GATE_BLOCKED");
    expect(body.edgeGate.state).toBe("BLOCKED");
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it("rejects tampered SOL-drain VersionedTransaction returned by upstream Jupiter on /api/swap/order", async () => {
    // Seed passing OPEN gate (+6% median return vs 1% RT cost)
    auditResponseCache.set(`audit:${VALID_MINT}`, makeSeededAudit(0.06, 5), 60_000, 60_000);
    quoteCurveCache.set(`quote:${VALID_MINT}:500:50`, makeSeededQuote(500, 0.01), 30_000, 30_000);

    // Construct a tampered v0 transaction that drains 5 SOL from VALID_TAKER to ATTACKER
    const drainData = new Uint8Array(12);
    const dv = new DataView(drainData.buffer);
    dv.setUint32(0, 2, true);
    dv.setBigUint64(4, 5_000_000_000n, true);
    const drainIx: Instruction = {
      programAddress: address(SYSTEM_PROGRAM_ID),
      accounts: [
        { address: address(VALID_TAKER), role: AccountRole.WRITABLE_SIGNER },
        { address: address(ATTACKER), role: AccountRole.WRITABLE },
      ],
      data: drainData,
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let msg: any = createTransactionMessage({ version: 0 });
    msg = setTransactionMessageFeePayer(address(VALID_TAKER), msg);
    msg = setTransactionMessageLifetimeUsingBlockhash(
      { blockhash: "11111111111111111111111111111111" as never, lastValidBlockHeight: 100n },
      msg
    );
    msg = appendTransactionMessageInstruction(drainIx, msg);
    const tamperedB64 = String(getBase64EncodedWireTransaction(compileTransaction(msg)));

    process.env.JUPITER_API_KEY = process.env.JUPITER_API_KEY || "test-server-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            requestId: "req-tampered-1",
            inputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            outputMint: VALID_MINT,
            inAmount: "500000000",
            outAmount: "4000000000",
            slippageBps: 50,
            priceImpactPct: "-0.002",
            routePlan: [],
            transaction: tamperedB64,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );

    const res = await postSwapOrder(
      makeReq("http://localhost:3000/api/swap/order", {
        method: "POST",
        ip: "203.0.113.56",
        body: JSON.stringify({
          mint: VALID_MINT,
          taker: VALID_TAKER,
          sizeUsd: 500,
          delaySec: 15,
          horizon: "1h",
          slippageBps: 50,
        }),
      })
    );

    expect(res.status).toBe(422);
    const body = (await res.json()) as { code: string; verificationCode: string };
    expect(body.code).toBe("TX_VERIFICATION_FAILED");
    expect(body.verificationCode).toBe("UNEXPECTED_SYSTEM_TRANSFER");
  });
});

describe("Security Suite — CSP, HTTP Security Headers & Locked Route Architecture", () => {
  it("configures strict production CSP, X-Frame-Options: DENY, nosniff, and disables X-Powered-By", async () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    expect(nextConfig.productionBrowserSourceMaps).toBe(false);

    const prodCsp = buildContentSecurityPolicy(true);
    expect(prodCsp).toContain("default-src 'self'");
    expect(prodCsp).toContain("connect-src 'self'");
    expect(prodCsp).toContain("frame-ancestors 'none'");
    expect(prodCsp).toContain("object-src 'none'");
    expect(prodCsp).not.toContain("'unsafe-eval'");

    const headers = getSecurityHeaders(true);
    const map = new Map(headers.map((h) => [h.key, h.value]));
    expect(map.get("X-Frame-Options")).toBe("DENY");
    expect(map.get("X-Content-Type-Options")).toBe("nosniff");
    expect(map.get("Content-Security-Policy")).toBe(prodCsp);
    expect(map.get("Cross-Origin-Opener-Policy")).toBe("same-origin-allow-popups");
    expect(map.get("Strict-Transport-Security")).toBe(
      "max-age=63072000; includeSubDomains; preload"
    );

    const configHeaders = await nextConfig.headers?.();
    expect(configHeaders?.[0]?.source).toBe("/(.*)");
  });

  it("exposes ONLY the 4 locked API routes (zero open catch-all proxy)", () => {
    const apiRoot = path.resolve(process.cwd(), "src", "app", "api");
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name === "route.ts" || entry.name === "route.tsx") {
          found.push(path.relative(apiRoot, full).replace(/\\/g, "/"));
        }
      }
    };
    walk(apiRoot);
    found.sort();

    expect(found).toEqual([
      "audit/route.ts",
      "quote-curve/route.ts",
      "swap/execute/route.ts",
      "swap/order/route.ts",
    ]);
  });
});

describe("Security Suite — Stage 2 Hardening Regressions (IP Spoofing, TtlCache LRU, Schemas, RPC & Public CDN Headers)", () => {
  beforeEach(() => {
    auditRateLimiter.reset();
    quoteCurveRateLimiter.reset();
    swapOrderRateLimiter.reset();
    swapExecuteRateLimiter.reset();
    auditResponseCache.clear();
    quoteCurveCache.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("defeats x-forwarded-for leftmost spoofing and sweeps expired buckets before maxKeys eviction", () => {
    // 1. x-real-ip takes priority over spoofed x-forwarded-for
    const h1 = new Headers({
      "x-forwarded-for": "1.2.3.4, 5.6.7.8",
      "x-real-ip": "::ffff:203.0.113.42",
    });
    expect(extractClientIp(h1)).toBe("203.0.113.42");

    // 2. x-vercel-forwarded-for rightmost entry takes priority over x-forwarded-for
    const h2 = new Headers({
      "x-forwarded-for": "9.9.9.9",
      "x-vercel-forwarded-for": "1.1.1.1, 198.51.100.77",
    });
    expect(extractClientIp(h2)).toBe("198.51.100.77");

    // 3. x-forwarded-for fallback uses rightmost valid entry, not leftmost spoofed entry
    const h3 = new Headers({
      "x-forwarded-for": "10.0.0.1, 203.0.113.88",
    });
    expect(extractClientIp(h3)).toBe("203.0.113.88");

    // 4. Rejects invalid non-IP characters and falls back to 127.0.0.1
    const h4 = new Headers({
      "x-real-ip": "not-an-ip!@#",
      "x-forwarded-for": "bad<script>",
    });
    expect(extractClientIp(h4)).toBe("127.0.0.1");

    // 5. SlidingWindowRateLimiter sweeps expired buckets before evicting active IPs at maxKeys
    const limiter = new SlidingWindowRateLimiter({ limit: 2, windowMs: 1_000, maxKeys: 2 });
    expect(limiter.check("expired-ip", 0).allowed).toBe(true);
    expect(limiter.check("active-ip", 900).allowed).toBe(true);
    expect(limiter.check("active-ip", 950).allowed).toBe(true);
    // At t=1200, "expired-ip" is outside window; inserting "new-ip" sweeps "expired-ip", NOT "active-ip"
    expect(limiter.check("new-ip", 1_200).allowed).toBe(true);
    expect(limiter.check("active-ip", 1_250).allowed).toBe(false);
  });

  it("maintains true LRU promotion, moves refreshed stale keys to MRU tail, and sweeps expired TtlCache entries", () => {
    const cache = new TtlCache<string>(2);
    cache.set("hot-preset", "v1", 1_000, 5_000, 0);
    cache.set("other", "v1", 1_000, 5_000, 10);

    // Accessing "hot-preset" promotes it above "other"
    expect(cache.get("hot-preset", 500)).toEqual({ value: "v1", stale: false });
    cache.set("third", "v1", 1_000, 5_000, 600);
    expect(cache.get("hot-preset", 700)?.value).toBe("v1");
    expect(cache.get("other", 700)).toBeNull();

    // When "hot-preset" becomes stale (t=1500) and is refreshed via set(), it must move to MRU tail
    expect(cache.get("hot-preset", 1_500)).toEqual({ value: "v1", stale: true });
    cache.set("hot-preset", "v2", 1_000, 5_000, 1_500);
    // "third" is fresh until 1600; inserting "fourth" at t=1550 must evict "third", keeping refreshed "hot-preset"
    cache.set("fourth", "v1", 1_000, 5_000, 1_550);
    expect(cache.get("hot-preset", 1_600)).toEqual({ value: "v2", stale: false });
    expect(cache.get("third", 1_600)).toBeNull();

    // Expired/stale entries are swept before evicting fresh entries
    const cache2 = new TtlCache<string>(2);
    cache2.set("stale-entry", "old", 100, 10_000, 0);
    cache2.set("fresh-entry", "keep", 5_000, 10_000, 50);
    cache2.set("new-entry", "new", 5_000, 10_000, 200);
    expect(cache2.get("fresh-entry", 250)).toEqual({ value: "keep", stale: false });
    expect(cache2.get("stale-entry", 250)).toBeNull();
  });

  it("enforces 32-byte Solana addresses, rejects USDC self-swaps, strict decimal query params, cent rounding, and tight execute limits", () => {
    // Non-32-byte base58 strings rejected (24-byte and 33-byte decodes)
    expect(solanaAddressSchema.safeParse("2".repeat(32)).success).toBe(false);
    expect(solanaAddressSchema.safeParse("z".repeat(44)).success).toBe(false);
    // Native SOL 32-byte system address and real mainnet mints pass
    expect(solanaAddressSchema.safeParse("11111111111111111111111111111111").success).toBe(true);
    expect(solanaAddressSchema.safeParse(VALID_MINT).success).toBe(true);

    // USDC self-swap rejected on quote-curve and swap/order
    expect(
      quoteCurveQuerySchema.safeParse({ mint: USDC_MINT, userSizeUsd: "100", slippageBps: "50" })
        .success
    ).toBe(false);
    expect(
      swapOrderBodySchema.safeParse({
        mint: USDC_MINT,
        taker: VALID_TAKER,
        sizeUsd: 100,
        delaySec: 15,
        horizon: "1h",
        slippageBps: 50,
      }).success
    ).toBe(false);

    // Hex/non-decimal query strings rejected; valid decimals rounded to 2 decimal places
    expect(
      quoteCurveQuerySchema.safeParse({ mint: VALID_MINT, userSizeUsd: "0x64", slippageBps: "50" })
        .success
    ).toBe(false);
    expect(
      quoteCurveQuerySchema.safeParse({ mint: VALID_MINT, userSizeUsd: "100", slippageBps: "0x32" })
        .success
    ).toBe(false);

    const parsedQuote = quoteCurveQuerySchema.safeParse({
      mint: VALID_MINT,
      userSizeUsd: "999.996",
    });
    expect(parsedQuote.success).toBe(true);
    if (parsedQuote.success) {
      expect(parsedQuote.data.userSizeUsd).toBe(1000);
      expect(parsedQuote.data.slippageBps).toBe(50);
    }

    const parsedOrder = swapOrderBodySchema.safeParse({
      mint: VALID_MINT,
      taker: VALID_TAKER,
      sizeUsd: 50000.004,
      delaySec: 15,
      horizon: "1h",
      slippageBps: 50,
    });
    expect(parsedOrder.success).toBe(true);
    if (parsedOrder.success) {
      expect(parsedOrder.data.sizeUsd).toBe(50000);
    }

    // Tightened execute limits: leading-dot requestId, >2048-char base64, and required orderToken
    const validToken = "tok_1234567890abcdef.sig";
    expect(
      swapExecuteBodySchema.safeParse({
        requestId: "..hidden",
        signedTransaction: "AAAA".repeat(20),
        orderToken: validToken,
      }).success
    ).toBe(false);
    expect(
      swapExecuteBodySchema.safeParse({
        requestId: "req-ok-1",
        signedTransaction: "AAAA".repeat(600), // 2400 chars > 2048
        orderToken: validToken,
      }).success
    ).toBe(false);
    expect(
      swapExecuteBodySchema.safeParse({
        requestId: "req-ok-1",
        signedTransaction: "AAAA".repeat(20),
      }).success
    ).toBe(false);
    expect(
      swapExecuteBodySchema.safeParse({
        requestId: "req-ok-1",
        signedTransaction: "AAAA".repeat(20),
        orderToken: "invalid!token@chars#",
      }).success
    ).toBe(false);
    expect(
      swapExecuteBodySchema.safeParse({
        requestId: "req-ok-1",
        signedTransaction: "AAAA".repeat(20),
        orderToken: validToken,
      }).success
    ).toBe(true);
  });

  it("enforces InFlightCoalescer maxInFlight cap while allowing coalescing onto active keys", async () => {
    const coalescer = new InFlightCoalescer(2);
    let release1!: () => void;
    let release2!: () => void;
    const p1 = new Promise<string>((r) => {
      release1 = () => r("v1");
    });
    const p2 = new Promise<string>((r) => {
      release2 = () => r("v2");
    });

    const r1 = coalescer.run("k1", () => p1);
    const r2 = coalescer.run("k2", () => p2);
    // Coalescing onto an existing key succeeds even at capacity
    const r1Coalesced = coalescer.run("k1", () => Promise.resolve("unused"));

    // A 3rd distinct key exceeds maxInFlight=2 and rejects with CoalescerCapacityError
    await expect(
      coalescer.run("k3", () => Promise.resolve("v3"))
    ).rejects.toBeInstanceOf(CoalescerCapacityError);

    release1();
    release2();
    expect(await r1).toEqual({ value: "v1", coalesced: false });
    expect(await r1Coalesced).toEqual({ value: "v1", coalesced: true });
    expect(await r2).toEqual({ value: "v2", coalesced: false });

    // Capacity is released once in-flight promises settle
    expect(await coalescer.run("k3", () => Promise.resolve("v3"))).toEqual({
      value: "v3",
      coalesced: false,
    });
  });

  it("omits per-IP X-RateLimit headers on public cached 200 GET responses and accepts empty optional query params", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    auditResponseCache.set(`audit:${VALID_MINT}`, makeSeededAudit(0.05, 5), 60_000, 60_000);
    quoteCurveCache.set(`quote:${VALID_MINT}:1000:50`, makeSeededQuote(1000, 0.01), 30_000, 30_000);

    const auditRes = await getAudit(
      makeReq(`http://localhost:3000/api/audit?mint=${VALID_MINT}&horizon=`, {
        ip: "198.51.100.11",
      })
    );
    expect(auditRes.status).toBe(200);
    expect(auditRes.headers.get("Cache-Control")).toContain("public");
    expect(auditRes.headers.get("X-RateLimit-Remaining")).toBeNull();

    const quoteRes = await getQuoteCurve(
      makeReq(
        `http://localhost:3000/api/quote-curve?mint=${VALID_MINT}&userSizeUsd=1000&slippageBps=`,
        { ip: "198.51.100.12" }
      )
    );
    expect(quoteRes.status).toBe(200);
    expect(quoteRes.headers.get("Cache-Control")).toContain("public");
    expect(quoteRes.headers.get("X-RateLimit-Remaining")).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it("redacts full RPC URLs (query and path-based tokens) and skips RPC calls on invalid base58 inputs", async () => {
    const fetchSpy = vi.fn();
    expect(
      sanitizeRpcError(
        new Error("fetch failed: https://mainnet.helius-rpc.com/?api-key=secret123456"),
        "https://mainnet.helius-rpc.com/?api-key=secret123456"
      )
    ).not.toContain("secret123456");
    expect(
      sanitizeRpcError(
        new Error("ECONNREFUSED https://solana-mainnet.g.alchemy.com/v2/alchemy_secret_999")
      )
    ).not.toContain("alchemy_secret_999");
    expect(
      sanitizeRpcError(new Error("timeout on https://demo.solana-mainnet.quiknode.pro/qn_secret_888/"))
    ).not.toContain("qn_secret_888");
    expect(sanitizeRpcError(new Error("bad token=my_secret_token_777"))).not.toContain(
      "my_secret_token_777"
    );

    expect(await fetchMintDecimalsFromRpc("../bad-mint", fetchSpy as unknown as typeof fetch)).toBeNull();
    expect(
      await fetchSignatureStatusFromRpc("not-a-valid-sig", fetchSpy as unknown as typeof fetch)
    ).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });
});
