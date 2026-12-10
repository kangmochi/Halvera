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
  auditRateLimiter,
  quoteCurveRateLimiter,
  swapExecuteRateLimiter,
  swapOrderRateLimiter,
} from "../src/lib/security/rate-limit";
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
      { sizeUsd: 250, routable: true, rtCost: 0.005 },
      { sizeUsd, routable: true, rtCost },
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

    const badExecutes = [
      JSON.stringify({ requestId: "../admin", signedTransaction: "AAAA".repeat(20) }),
      JSON.stringify({ requestId: "req-1", signedTransaction: "not*base64!" }),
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
