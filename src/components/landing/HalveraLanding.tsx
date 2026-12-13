"use client";

import { ArrowRight, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AmbientBackdrop } from "@/components/chrome/AmbientBackdrop";
import { DotMatrixWordmark } from "@/components/chrome/DotMatrixWordmark";
import {
  COINGECKO_ATTRIBUTION_TEXT,
  COINGECKO_ATTRIBUTION_URL,
  HALVERA_DISCLAIMER,
  normalizeSolanaMint,
  USDC_MINT,
} from "@/lib/presets";
import { isValidSolanaAddress } from "@/lib/security/address";

const TICKER_ITEMS =
  "TICK-LEVEL REPLAY · MEV BOT EXCLUSION (>300 BUYS) · 2-LEG JUPITER V2 RT COST · EXACT BIGINT S_MAX · ED25519 PRE-SIGN VERIFY · ZERO CLIENT RPC · DATA BY COINGECKO API · ";

const PIPELINE_LINES = [
  { kind: "cmd", text: "$ GET /api/audit?mint=<base58>&horizon=1h" },
  { kind: "out", text: "  coingecko analyst pro · <= 22 calls · coalesced" },
  { kind: "out", text: "  mev filter: excluding wallets with >300 buys & anomalous fills" },
  { kind: "out", text: "  tick replay: +0s · +5s · +15s · +60s · +5m (Solscan cited)" },
  { kind: "cmd", text: "$ GET /api/quote-curve?mint=<base58>&slippageBps=50" },
  { kind: "out", text: "  jupiter swap v2 · 2-leg BigInt RT_cost(S) · $250..$50,000" },
  { kind: "cmd", text: "$ POST /api/swap/order → verifySwapTransaction()" },
  { kind: "out", text: "  program allowlist · Ed25519 + HMAC orderToken · 0 drain vectors" },
] as const;

type EngineLayerKey = "replay" | "sizing" | "security";

const ENGINE_LAYERS: Record<
  EngineLayerKey,
  {
    readonly label: string;
    readonly caption: string;
    readonly cells: readonly [
      { readonly key: string; readonly val: string; readonly sub: string },
      { readonly key: string; readonly val: string; readonly sub: string },
      { readonly key: string; readonly val: string; readonly sub: string },
    ];
  }
> = {
  replay: {
    label: "Delay Replay",
    caption: "CoinGecko Analyst Pro · Deterministic Tick Event Study",
    cells: [
      { key: "DELAY BUCKETS", val: "+0s → +5m", sub: "Exact tick fills + badged 1m OHLCV fallback" },
      { key: "MEV EXCLUSION", val: "> 300 buys", sub: "High-frequency bots & anomalous swaps stripped" },
      { key: "HOLD HORIZONS", val: "15m · 1h · 4h", sub: "Outlier-resistant median; unelapsed marked Open" },
    ],
  },
  sizing: {
    label: "Sizing & S_max",
    caption: "Jupiter Swap V2 · Exact BigInt 2-Leg Round-Trip Economics",
    cells: [
      { key: "QUOTE LADDER", val: "$250 – $50K", sub: "2-wave USDC → Token → USDC in BigInt base units" },
      { key: "BREAKEVEN CAP", val: "S_max USD", sub: "Exact piecewise-linear crossing where Net_EV = 0%" },
      { key: "CLIENT RECOMPUTE", val: "< 1 ms", sub: "Zero extra upstream API calls on delay/size slide" },
    ],
  },
  security: {
    label: "Pre-Sign Guard",
    caption: "Default-Deny Solana VersionedTransaction Verifier",
    cells: [
      { key: "LOCKED SURFACE", val: "4 API Routes", sub: "Zero open proxy · zero browser RPC · strict CSP" },
      { key: "TX VERIFICATION", val: "Default-Deny", sub: "Program allowlist · System/SPL/ComputeBudget caps" },
      { key: "EXECUTION BINDING", val: "Ed25519 + HMAC", sub: "Single-use orderToken · Phantom Lighthouse safe" },
    ],
  },
};

const SCHEMATIC_POINTS = [
  { x: 18, y: 24, label: "+0s" },
  { x: 86, y: 42, label: "+5s" },
  { x: 154, y: 66, label: "+15s" },
  { x: 222, y: 84, label: "+60s" },
  { x: 286, y: 98, label: "+5m" },
] as const;

export function HalveraLanding() {
  const router = useRouter();
  const [mintQuery, setMintQuery] = useState("");
  const [mintError, setMintError] = useState<string | null>(null);
  const [visibleLines, setVisibleLines] = useState<number>(PIPELINE_LINES.length);
  const [activeLayer, setActiveLayer] = useState<EngineLayerKey>("replay");

  // Progressive terminal reveal (respects prefers-reduced-motion)
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setVisibleLines(PIPELINE_LINES.length);
      return;
    }
    setVisibleLines(1);
    let count = 1;
    const id = window.setInterval(() => {
      count += 1;
      setVisibleLines(count);
      if (count >= PIPELINE_LINES.length) {
        window.clearInterval(id);
      }
    }, 420);
    return () => window.clearInterval(id);
  }, []);

  function handleLaunchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = mintQuery.trim();
    if (!cleaned) {
      router.push("/terminal");
      return;
    }
    if (!isValidSolanaAddress(cleaned)) {
      setMintError("Enter a valid Solana base58 mint (32–44 chars) or leave blank for default preset.");
      return;
    }
    if (normalizeSolanaMint(cleaned) === USDC_MINT) {
      setMintError("USDC is the quote currency—enter a Solana target token mint to audit.");
      return;
    }
    setMintError(null);
    router.push(`/terminal?mint=${encodeURIComponent(cleaned)}`);
  }

  const currentLayer = ENGINE_LAYERS[activeLayer];

  return (
    <div className="relative min-h-screen overflow-x-clip bg-[#09090b] text-white/75">
      <AmbientBackdrop enableTilt />

      {/* ── Floating Glass Capsule Navigation ───────────────────────────── */}
      <header className="fixed top-[18px] left-1/2 z-50 -translate-x-1/2">
        <nav
          aria-label="Primary navigation"
          className="capsule-nav glass-edge flex items-center gap-5 py-[7px] pr-[8px] pl-[16px]"
        >
          <Link
            href="/"
            className="flex items-center gap-2.5 font-mono text-[12px] tracking-[0.22em] text-white/95"
          >
            <img
              src="/brand/halvera-icon-night.svg"
              alt="Halvera"
              width={20}
              height={20}
              className="h-5 w-5 shrink-0"
            />
            <span>HALVERA</span>
          </Link>

          <div className="hidden items-center gap-5 text-[13px] text-white/60 md:flex">
            <a href="#engine" className="transition-colors hover:text-white">
              Engine
            </a>
            <a href="#benchmarks" className="transition-colors hover:text-white">
              Benchmarks
            </a>
            <a href="#charter" className="transition-colors hover:text-white">
              Charter
            </a>
            <a href="#faq" className="transition-colors hover:text-white">
              FAQ
            </a>
          </div>

          <Link
            href="/terminal"
            className="btn-solid !px-4 !py-2 !text-[11.5px]"
          >
            <span>Launch Terminal</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </nav>
      </header>

      <main className="relative z-[2]">
        {/* ── HERO ──────────────────────────────────────────────────────── */}
        <section className="relative flex min-h-[100svh] flex-col items-center justify-center px-6 pt-32 pb-20 text-center">
          {/* Subtle monochrome radial halo behind hero */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-1/2 h-[540px] w-[760px] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-20 blur-[110px]"
            style={{
              background:
                "radial-gradient(circle, rgba(255,255,255,0.45) 0%, rgba(255,255,255,0) 68%)",
            }}
          />

          <p className="hero-enter hero-d1 font-mono text-[11px] uppercase tracking-[0.3em] text-white/50">
            SOLANA EXECUTION-DELAY WORKBENCH · COINGECKO × JUPITER V2
          </p>

          <h1
            className="hero-enter hero-d2 font-editorial mt-6 max-w-[12ch] text-white/95"
            style={{
              fontSize: "clamp(52px, 9.2vw, 114px)",
              lineHeight: 1.02,
              letterSpacing: "-0.015em",
            }}
          >
            See where alpha
            <br />
            <em className="font-editorial-italic font-normal text-white">halves</em>.
          </h1>

          <p className="hero-enter hero-d3 mt-7 max-w-[46ch] text-[16px] leading-[1.7] text-white/55">
            Deterministic tick-level replay across{" "}
            <span className="font-mono text-white/80">+0s</span> to{" "}
            <span className="font-mono text-white/80">+5m</span> execution delay
            and live 2-leg Jupiter Swap V2 round-trip sizing (
            <span className="font-mono text-white/80">S_max</span>)—before you
            sign a single Solana transaction.
          </p>

          <p className="hero-enter hero-d4 mt-4 font-mono text-[10.5px] uppercase tracking-[0.24em] text-white/35">
            ZERO CLIENT RPC · FOUR LOCKED ROUTES · PRE-SIGN VERIFIED
          </p>

          {/* Interactive Mint Audit Launcher Pill */}
          <div className="hero-enter hero-d5 mt-9 w-full max-w-[520px]">
            <form
              onSubmit={handleLaunchSubmit}
              noValidate
              className="glass glass-edge flex items-center gap-2 !rounded-full p-[6px] pl-5"
            >
              <input
                type="text"
                value={mintQuery}
                onChange={(e) => {
                  setMintQuery(e.target.value);
                  if (mintError) setMintError(null);
                }}
                placeholder="Paste any Solana mainnet mint (base58)…"
                aria-label="Solana token mint address"
                className="min-w-0 flex-1 bg-transparent font-mono text-[12.5px] text-white/90 placeholder:text-white/35 focus:outline-none"
              />
              <button type="submit" className="btn-solid shrink-0">
                <span>Audit Token</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </form>

            {mintError ? (
              <p role="status" className="mt-2.5 font-mono text-[11px] text-white/75">
                {mintError}
              </p>
            ) : null}

            <p className="mt-4 font-mono text-[10.5px] uppercase tracking-[0.16em] text-white/38">
              SUPPORTS ANY SOLANA MAINNET SPL TOKEN · LEAVE BLANK TO OPEN LIVE TERMINAL
            </p>
          </div>

          {/* Ultra-thin horizon hairline */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute right-0 bottom-0 left-0 h-px bg-gradient-to-r from-transparent via-white/15 to-transparent"
          />
        </section>

        {/* ── MONOCHROME TICKER ─────────────────────────────────────────── */}
        <div
          aria-hidden="true"
          className="overflow-hidden border-y border-white/[0.08] py-3.5"
        >
          <div className="ticker-track font-mono text-[11.5px] uppercase tracking-[0.22em] text-white/35">
            <span className="pr-2">{TICKER_ITEMS}</span>
            <span className="pr-2">{TICKER_ITEMS}</span>
            <span className="pr-2">{TICKER_ITEMS}</span>
            <span className="pr-2">{TICKER_ITEMS}</span>
          </div>
        </div>

        {/* ── SECTION 01: DETERMINISTIC ENGINE ──────────────────────────── */}
        <section id="engine" className="landing-section">
          <div className="wrap relative">
            <span className="ghost-num" aria-hidden="true">
              01
            </span>
            <div className="rail reveal">
              <span className="ix">01</span>
              <span>ENGINE — EXECUTION PIPELINE</span>
              <span className="rail-meta">FOUR LOCKED ROUTES · MAINNET</span>
            </div>

            <div className="reveal max-w-[640px]">
              <h2
                className="font-editorial text-white/95"
                style={{ fontSize: "clamp(34px, 5vw, 56px)", lineHeight: 1.08 }}
              >
                A deterministic{" "}
                <em className="font-editorial-italic font-normal">quant engine</em>,
                <br />
                auditing every fill.
              </h2>
              <p className="mt-4 text-[15.5px] text-white/55">
                Every calculation runs on live CoinGecko Analyst Pro ticks and
                2-leg Jupiter Swap V2 quotes—zero black-box scoring.{" "}
                <span className="demo-tag ml-1">ARCHITECTURE PREVIEW</span>
              </p>
            </div>

            <div
              data-tilt
              className="reveal glass glass-edge mt-12 grid grid-cols-1 gap-7 p-7 lg:grid-cols-[1.25fr_0.9fr]"
            >
              {/* Left monochrome pipeline terminal */}
              <div className="flex flex-col justify-between rounded-[14px] border border-white/[0.08] bg-black/45 p-5">
                <div className="flex items-center justify-between border-b border-white/[0.08] pb-3 font-mono text-[11px] text-white/45">
                  <div className="flex items-center gap-2">
                    <span className="h-2 w-2 rounded-full bg-white/20" />
                    <span className="h-2 w-2 rounded-full bg-white/20" />
                    <span className="h-2 w-2 rounded-full bg-white/20" />
                    <span className="ml-2">halvera-engine — server</span>
                  </div>
                  <span className="flex items-center gap-1.5 text-white/75">
                    <span className="h-1.5 w-1.5 rounded-full bg-white/80" />
                    READY
                  </span>
                </div>

                <div className="mt-4 min-h-[212px] space-y-1 font-mono text-[12.5px] leading-[1.95]">
                  {PIPELINE_LINES.slice(0, visibleLines).map((line, i) => (
                    <div
                      key={i}
                      className={
                        line.kind === "cmd" ? "text-white/90" : "text-white/45"
                      }
                    >
                      {line.text}
                      {i === visibleLines - 1 ? (
                        <span className="term-cursor" aria-hidden="true" />
                      ) : null}
                    </div>
                  ))}
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-white/[0.08] pt-3 font-mono text-[10.5px] text-white/40">
                  <span>OPEN /TERMINAL FOR LIVE ON-CHAIN AUDIT</span>
                  <Link
                    href="/terminal"
                    className="inline-flex items-center gap-1 text-white/80 transition-colors hover:text-white"
                  >
                    <span>Run live</span>
                    <ArrowRight className="h-3 w-3" />
                  </Link>
                </div>
              </div>

              {/* Right schematic half-life gauge + verified invariants */}
              <div className="flex flex-col justify-between">
                <div>
                  <div className="flex items-baseline justify-between">
                    <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-white/45">
                      ALPHA HALF-LIFE SCHEMATIC
                    </span>
                    <span className="font-mono text-[11px] text-white/60">
                      +0s → +5m
                    </span>
                  </div>

                  <div className="mt-3 rounded-[14px] border border-white/[0.07] bg-white/[0.02] p-4">
                    <svg
                      viewBox="0 0 304 126"
                      className="h-[126px] w-full"
                      role="img"
                      aria-label="Schematic illustration of execution-delay alpha decay from +0s to +5m"
                    >
                      <defs>
                        <linearGradient id="halveraDecayArea" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.20" />
                          <stop offset="100%" stopColor="#ffffff" stopOpacity="0.0" />
                        </linearGradient>
                      </defs>
                      <line
                        x1="12"
                        y1="106"
                        x2="292"
                        y2="106"
                        stroke="rgba(255,255,255,0.12)"
                        strokeDasharray="3 4"
                      />
                      <path
                        d="M 18 24 L 86 42 L 154 66 L 222 84 L 286 98 L 286 106 L 18 106 Z"
                        fill="url(#halveraDecayArea)"
                      />
                      <polyline
                        fill="none"
                        stroke="rgba(255,255,255,0.88)"
                        strokeWidth="1.75"
                        points="18,24 86,42 154,66 222,84 286,98"
                      />
                      {SCHEMATIC_POINTS.map((pt) => (
                        <g key={pt.label}>
                          <circle
                            cx={pt.x}
                            cy={pt.y}
                            r="3.2"
                            fill="#09090b"
                            stroke="#ffffff"
                            strokeWidth="1.5"
                          />
                          <text
                            x={pt.x}
                            y="120"
                            textAnchor="middle"
                            fill="rgba(255,255,255,0.42)"
                            fontSize="9"
                            fontFamily="var(--mono)"
                          >
                            {pt.label}
                          </text>
                        </g>
                      ))}
                    </svg>
                  </div>
                </div>

                {/* 3 Verified Architectural Invariants */}
                <div className="mt-5 space-y-3.5 font-mono text-[11px]">
                  <div>
                    <div className="flex justify-between text-white/55">
                      <span>LOCKED API SURFACE</span>
                      <span className="text-white/90">4 / 4 ROUTES</span>
                    </div>
                    <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-white/10">
                      <div className="h-full w-full bg-white/80" />
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between text-white/55">
                      <span>SECURITY &amp; MATH SUITE</span>
                      <span className="text-white/90">59 / 59 PASS</span>
                    </div>
                    <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-white/10">
                      <div className="h-full w-full bg-white/80" />
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between text-white/55">
                      <span>BROWSER RPC EXPOSURE</span>
                      <span className="text-white/90">0 CALLS · CSP SELF</span>
                    </div>
                    <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-white/10">
                      <div className="h-full w-[12%] bg-white/45" />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ── SECTION 02: VERIFIED BENCHMARKS ───────────────────────────── */}
        <section id="benchmarks" className="landing-section">
          <div className="wrap relative">
            <span className="ghost-num" aria-hidden="true">
              02
            </span>
            <div className="rail reveal">
              <span className="ix">02</span>
              <span>BENCHMARKS — MEASURED TELEMETRY</span>
              <span className="rail-meta">NPM RUN BENCH · 7/7 PASS</span>
            </div>

            <div className="reveal grid grid-cols-1 border-y border-white/[0.10] sm:grid-cols-2 lg:grid-cols-4">
              {[
                {
                  val: "4.18",
                  unit: "ms",
                  label: "Math throughput (500 trades × 20 traders × 5 delays)",
                },
                {
                  val: "≤ 22",
                  unit: "calls",
                  label: "Hard CoinGecko cap per cold audit (≤ 12 Jupiter V2)",
                },
                {
                  val: "35",
                  unit: "ms",
                  label: "Warm Vercel Edge CDN hit with 0 upstream API calls",
                },
                {
                  val: "59/59",
                  unit: "pass",
                  label: "Unit, 200-seed fuzz, Ed25519 tx-verify & security gates",
                },
              ].map((item, idx) => (
                <div
                  key={item.label}
                  className={`py-9 ${
                    idx > 0 ? "border-t border-white/[0.10] sm:border-t-0" : ""
                  } ${
                    idx % 2 === 1 ? "sm:border-l sm:border-white/[0.10]" : ""
                  } ${
                    idx >= 2 ? "sm:border-t sm:border-white/[0.10] lg:border-t-0" : ""
                  } ${
                    idx > 0 ? "lg:border-l lg:border-white/[0.10]" : ""
                  } px-6`}
                >
                  <div className="flex items-baseline gap-2">
                    <span className="font-editorial text-[46px] leading-none text-white/95 tabular-nums">
                      {item.val}
                    </span>
                    <span className="font-mono text-[12px] uppercase tracking-[0.14em] text-white/45">
                      {item.unit}
                    </span>
                  </div>
                  <p className="mt-3 text-[13.5px] leading-relaxed text-white/50">
                    {item.label}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ── SECTION 03: BLOCK-0 ILLUSION VS HALVERA ───────────────────── */}
        <section className="landing-section">
          <div className="wrap relative">
            <span className="ghost-num" aria-hidden="true">
              03
            </span>
            <div className="rail reveal">
              <span className="ix">03</span>
              <span>CONTRAST — EXECUTION TRUTH</span>
              <span className="rail-meta">ZERO HYPE · ZERO BLIND SIGNING</span>
            </div>

            <div className="reveal max-w-[640px]">
              <h2
                className="font-editorial text-white/95"
                style={{ fontSize: "clamp(34px, 5vw, 56px)", lineHeight: 1.08 }}
              >
                Leaving block-0
                <br />
                illusions{" "}
                <em className="font-editorial-italic font-normal">behind</em>.
              </h2>
            </div>

            <div className="reveal mt-12 grid grid-cols-1 gap-6 md:grid-cols-2">
              {/* Ghost dashed card */}
              <div className="rounded-[20px] border border-dashed border-white/[0.14] bg-transparent p-8">
                <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                  <span className="font-editorial text-[24px] text-white/65">
                    Naive Copy-Trading
                  </span>
                  <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-white/35">
                    STATUS QUO
                  </span>
                </div>
                <ul className="mt-6 space-y-4 text-[14.5px] text-white/45">
                  {[
                    "Evaluates wallet P&L at unexecutable block-0 entry prices",
                    "Mixes directional whales with >300-buy MEV & arbitrage bots",
                    "Ignores 2-leg DEX price impact that erases thin long-tail edge",
                    "Blind-signs opaque transactions without pre-sign drain guards",
                  ].map((item) => (
                    <li key={item} className="flex items-start gap-3">
                      <span className="mt-0.5 font-mono text-[13px] text-white/30">
                        ×
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Liquid Glass lead card */}
              <div
                data-tilt
                className="glass glass-edge p-8"
              >
                <div className="flex items-center justify-between border-b border-white/[0.10] pb-4">
                  <span className="font-editorial text-[24px] text-white/95">
                    Halvera Workbench
                  </span>
                  <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-white/65">
                    EXECUTION TRUTH
                  </span>
                </div>
                <ul className="mt-6 space-y-4 text-[14.5px] text-white/80">
                  {[
                    "Tick-replayed fills at +5s, +15s, +60s, and +5m with Solscan tx_hash",
                    "Transparently excludes MEV bots (>300 buys) and anomalous fills",
                    "Exact BigInt 2-leg Jupiter V2 RT_cost(S) & breakeven S_max cap",
                    "Default-deny pre-sign & post-sign Ed25519 + HMAC orderToken guard",
                  ].map((item) => (
                    <li key={item} className="flex items-start gap-3">
                      <span className="mt-0.5 font-mono text-[13px] text-white/90">
                        ✓
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* ── SECTION 04: THREE ENGINE LAYERS (INTERACTIVE SEGMENTED) ───── */}
        <section className="landing-section">
          <div className="wrap relative">
            <span className="ghost-num" aria-hidden="true">
              04
            </span>
            <div className="rail reveal">
              <span className="ix">04</span>
              <span>ARCHITECTURE — THREE LAYERS</span>
              <span className="rail-meta">STATELESS · DETERMINISTIC</span>
            </div>

            <div className="reveal flex flex-col justify-between gap-6 md:flex-row md:items-end">
              <div>
                <h2
                  className="font-editorial text-white/95"
                  style={{ fontSize: "clamp(34px, 5vw, 56px)", lineHeight: 1.08 }}
                >
                  Three{" "}
                  <em className="font-editorial-italic font-normal">layers</em> of
                  proof.
                </h2>
                <p className="mt-3 text-[15px] text-white/50">
                  {currentLayer.caption}
                </p>
              </div>

              {/* Segmented Pill Control */}
              <div
                role="group"
                aria-label="Halvera engine layers"
                className="inline-flex rounded-full border border-white/[0.12] bg-white/[0.03] p-1 font-mono text-[11.5px]"
              >
                {(Object.keys(ENGINE_LAYERS) as EngineLayerKey[]).map((key) => {
                  const active = activeLayer === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setActiveLayer(key)}
                      className={`rounded-full px-4 py-2 transition-all ${
                        active
                          ? "bg-white text-[#09090b] font-medium"
                          : "text-white/55 hover:text-white"
                      }`}
                    >
                      {ENGINE_LAYERS[key].label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div
              data-tilt
              className="reveal glass glass-edge mt-10 grid grid-cols-1 divide-y divide-white/[0.08] md:grid-cols-3 md:divide-x md:divide-y-0"
            >
              {currentLayer.cells.map((cell) => (
                <div key={cell.key} className="p-8">
                  <div className="font-mono text-[10.5px] uppercase tracking-[0.2em] text-white/40">
                    {cell.key}
                  </div>
                  <div className="font-editorial mt-3 text-[34px] leading-tight text-white/95 tabular-nums">
                    {cell.val}
                  </div>
                  <p className="mt-3 text-[13.5px] leading-relaxed text-white/55">
                    {cell.sub}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ── SECTION 05: DESIGN CHARTER (3 NON-NEGOTIABLES) ────────────── */}
        <section id="charter" className="landing-section">
          <div className="wrap relative">
            <span className="ghost-num" aria-hidden="true">
              05
            </span>
            <div className="rail reveal">
              <span className="ix">05</span>
              <span>CHARTER — NON-NEGOTIABLES</span>
              <span className="rail-meta">AUDITABLE BY DESIGN</span>
            </div>

            <div className="mx-auto max-w-[720px]">
              <h2
                className="reveal font-editorial text-center text-white/95"
                style={{ fontSize: "clamp(34px, 5vw, 54px)", lineHeight: 1.08 }}
              >
                <em className="font-editorial-italic font-normal">Three</em>{" "}
                non-negotiables.
              </h2>

              <ol className="reveal mt-12 border-b border-white/[0.10]">
                {[
                  {
                    n: "01",
                    title: "Zero Fabricated Data",
                    desc: "Every non-fallback simulated fill cites a real CoinGecko tx_hash and block_timestamp linked to Solscan. Overflow or silent windows carry an explicit \"1m OHLCV fallback\" badge; inactive whales are labeled \"No entries in last 30d\".",
                  },
                  {
                    n: "02",
                    title: "Deterministic Math, Never Opaque Scores",
                    desc: "No black-box 0–100 ratings, Buy/Watch/Avoid feeds, or LLM wrappers. Every Edge Gate state reduces cleanly to Net_EV(d, H, S) = Median_R(d, H) − RT_cost(S) and piecewise-linear S_max.",
                  },
                  {
                    n: "03",
                    title: "Verify Before You Sign",
                    desc: "Four locked server routes, zero browser RPC calls under strict CSP connect-src 'self', default-deny Solana instruction verification, Ed25519 signature checks, and single-use HMAC order tokens.",
                  },
                ].map((item) => (
                  <li
                    key={item.n}
                    className="grid grid-cols-1 gap-3 border-t border-white/[0.10] py-8 sm:grid-cols-[64px_1fr]"
                  >
                    <span className="font-mono text-[12px] tracking-[0.2em] text-white/35">
                      {item.n}
                    </span>
                    <div>
                      <h3 className="font-editorial text-[27px] leading-snug text-white/95">
                        {item.title}
                      </h3>
                      <p className="mt-2 max-w-[54ch] text-[14.5px] leading-relaxed text-white/55">
                        {item.desc}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        {/* ── SECTION 06: FAQ ───────────────────────────────────────────── */}
        <section id="faq" className="landing-section">
          <div className="wrap relative">
            <span className="ghost-num" aria-hidden="true">
              06
            </span>
            <div className="rail reveal">
              <span className="ix">06</span>
              <span>FAQ — TECHNICAL NOTES</span>
              <span className="rail-meta">COINGECKO × SOLANA</span>
            </div>

            <div className="mx-auto max-w-[720px]">
              <h2
                className="reveal font-editorial text-center text-white/95"
                style={{ fontSize: "clamp(32px, 4.5vw, 48px)", lineHeight: 1.1 }}
              >
                Questions worth asking.
              </h2>

              <div className="reveal mt-12">
                <details className="halvera-faq" open>
                  <summary>
                    <span>How does Halvera compute execution-delay alpha decay?</span>
                    <span className="faq-icon" aria-hidden="true" />
                  </summary>
                  <p className="pb-6 text-[14.5px] leading-relaxed text-white/55">
                    Halvera pulls top traders from CoinGecko Analyst Pro, strips
                    high-frequency MEV/MM bots (&gt;300 buys) and anomalous fills,
                    then replays real on-chain pool ticks inside [T, T + 75s] to
                    price +5s, +15s, and +60s delayed entries (plus 1m OHLCV for
                    +5m and badged fallbacks) across 15m, 1h, and 4h forward
                    horizons using outlier-resistant medians.
                  </p>
                </details>

                <details className="halvera-faq">
                  <summary>
                    <span>Why measure 2-leg round-trip slippage instead of 1-leg impact?</span>
                    <span className="faq-icon" aria-hidden="true" />
                  </summary>
                  <p className="pb-6 text-[14.5px] leading-relaxed text-white/55">
                    A trade is not profitable until you can exit. Halvera quotes
                    USDC → Token → USDC in exact BigInt base units across $250 to
                    $50,000 on Jupiter Swap V2 to compute true round-trip friction
                    RT_cost(S) and solve for the exact breakeven cap S_max.
                  </p>
                </details>

                <details className="halvera-faq">
                  <summary>
                    <span>What protects my wallet before signing a mainnet swap?</span>
                    <span className="faq-icon" aria-hidden="true" />
                  </summary>
                  <p className="pb-6 text-[14.5px] leading-relaxed text-white/55">
                    Both server and browser decode the compiled Solana
                    VersionedTransaction via @solana/kit, enforcing a strict
                    top-level program allowlist, bounded priority fees and Jito
                    tips, zero unauthorized System or SPL Token drains, live
                    quote-drift guards, Ed25519 signature verification, and
                    single-use HMAC orderToken binding.
                  </p>
                </details>

                <details className="halvera-faq">
                  <summary>
                    <span>How are API keys and rate limits protected?</span>
                    <span className="faq-icon" aria-hidden="true" />
                  </summary>
                  <p className="pb-6 text-[14.5px] leading-relaxed text-white/55">
                    CoinGecko Analyst Pro, Jupiter Swap V2, and Solana mainnet RPC
                    credentials remain strictly server-side and are never bundled
                    into the browser. All traffic passes through 4 locked
                    Zod-validated endpoints with in-flight coalescing, Vercel Edge
                    CDN caching, and sliding-window per-IP rate limits.
                  </p>
                </details>
              </div>
            </div>
          </div>
        </section>

        {/* ── FINAL CTA ─────────────────────────────────────────────────── */}
        <section className="landing-section relative text-center">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-1/2 h-[380px] w-[620px] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-20 blur-[110px]"
            style={{
              background:
                "radial-gradient(circle, rgba(255,255,255,0.42) 0%, rgba(255,255,255,0) 70%)",
            }}
          />
          <div className="wrap relative">
            <p className="demo-tag">SOLANA MAINNET · FOUR LOCKED ROUTES</p>
            <h2
              className="font-editorial mt-5 text-white/95"
              style={{ fontSize: "clamp(40px, 6.5vw, 76px)", lineHeight: 1.04 }}
            >
              Audit before you{" "}
              <em className="font-editorial-italic font-normal">sign</em>.
            </h2>
            <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
              <Link href="/terminal" className="btn-solid !px-7 !py-3.5 !text-[12.5px]">
                <span>Open Halvera Terminal</span>
                <ArrowRight className="h-4 w-4" />
              </Link>
              <a
                href={COINGECKO_ATTRIBUTION_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-ghost !px-6 !py-3.5 !text-[12px]"
              >
                <span>{COINGECKO_ATTRIBUTION_TEXT}</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>
        </section>
      </main>

      {/* ── FOOTER + DOT-MATRIX WORDMARK ────────────────────────────────── */}
      <footer className="relative z-[2] border-t border-white/[0.08] pt-14">
        <div className="wrap">
          <div className="flex flex-col justify-between gap-8 md:flex-row md:items-start">
            <div className="max-w-[580px]">
              <img
                src="/brand/halvera-logo-night.svg"
                alt="Halvera"
                width={132}
                height={32}
                className="h-7 w-auto"
              />
              <p className="mt-4 text-[12px] leading-relaxed text-white/45">
                {HALVERA_DISCLAIMER}
              </p>
            </div>

            <div className="flex flex-col items-start gap-3 font-mono text-[11px] uppercase tracking-[0.16em] text-white/45 md:items-end">
              <a
                href={COINGECKO_ATTRIBUTION_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] px-3.5 py-1.5 text-[11px] text-white/85 transition-colors hover:border-white/35 hover:text-white"
              >
                <span>{COINGECKO_ATTRIBUTION_TEXT}</span>
                <ExternalLink className="h-3 w-3" />
              </a>
              <div>SOLANA MAINNET · JUPITER SWAP V2 · NODE 26</div>
              <div>4 LOCKED ROUTES · ZERO CLIENT RPC · EST. 2026</div>
            </div>
          </div>
        </div>

        <DotMatrixWordmark text="HALVERA" />
      </footer>
    </div>
  );
}
