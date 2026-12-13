import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

interface Finding {
  readonly file: string;
  readonly rule: string;
}

const STATIC_FORBIDDEN_PATTERNS: ReadonlyArray<{
  readonly name: string;
  readonly regex: RegExp;
}> = [
  { name: "COINGECKO_PRO_API_KEY_NAME", regex: /COINGECKO_PRO_API_KEY/i },
  { name: "JUPITER_API_KEY_NAME", regex: /JUPITER_API_KEY/i },
  { name: "SOLANA_RPC_URL_NAME", regex: /SOLANA_RPC_URL/i },
  { name: "ORDER_TOKEN_SECRET_NAME", regex: /ORDER_TOKEN_SECRET/i },
  { name: "COINGECKO_PRO_HEADER", regex: /x-cg-pro-api-key/i },
  { name: "COINGECKO_PRO_HOST", regex: /pro-api\.coingecko\.com/i },
  { name: "COINGECKO_PRO_KEY_PREFIX", regex: /\bCG-[A-Za-z0-9]{10,}/ },
  { name: "JUPITER_API_HOST", regex: /api\.jup\.ag/i },
  { name: "JUPITER_API_HEADER", regex: /x-api-key/i },
  { name: "HELIUS_TOKEN", regex: /\bHELIUS\b|helius-rpc\.com/i },
  { name: "RPC_PROVIDER_TOKEN", regex: /alchemy\.com\/v2\/|quiknode\.pro/i },
];

function collectFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function addSecretPattern(
  patterns: Array<{ name: string; literal: string }>,
  seen: Set<string>,
  key: string,
  rawVal: string
): void {
  const cleaned = rawVal.trim().replace(/^["']|["']$/g, "");
  if (cleaned.length < 8 || /your_.*_here/i.test(cleaned)) return;

  if (!seen.has(cleaned)) {
    seen.add(cleaned);
    patterns.push({ name: `LIVE_SECRET_${key}`, literal: cleaned });
  }

  // Also extract ?api-key=... / ?api_key=... / ?token=... query values if present
  const apiKeyMatch = cleaned.match(/(?:api[-_]?key|key|token)=([^&\s]+)/i);
  if (apiKeyMatch && apiKeyMatch[1] && apiKeyMatch[1].length >= 8 && !seen.has(apiKeyMatch[1])) {
    seen.add(apiKeyMatch[1]);
    patterns.push({
      name: `LIVE_SECRET_${key}_PARAM`,
      literal: apiKeyMatch[1],
    });
  }
}

function loadActualSecretPatterns(): Array<{ name: string; literal: string }> {
  const secretKeys = [
    "COINGECKO_PRO_API_KEY",
    "JUPITER_API_KEY",
    "SOLANA_RPC_URL",
    "ORDER_TOKEN_SECRET",
  ] as const;
  const secretKeySet = new Set<string>(secretKeys);
  const patterns: Array<{ name: string; literal: string }> = [];
  const seen = new Set<string>();

  // 1. Check process.env first (covers CI / Vercel build environments without .env.local)
  for (const key of secretKeys) {
    const val = process.env[key];
    if (typeof val === "string") {
      addSecretPattern(patterns, seen, key, val);
    }
  }

  // 2. Also inspect local .env.local if present (never printing raw values)
  const envLocalPath = path.join(ROOT, ".env.local");
  if (fs.existsSync(envLocalPath)) {
    const lines = fs.readFileSync(envLocalPath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (!match) continue;
      const key = match[1]!;
      if (!secretKeySet.has(key)) continue;
      addSecretPattern(patterns, seen, key, match[2]!);
    }
  }

  return patterns;
}

function main(): void {
  const errors: string[] = [];
  const findings: Finding[] = [];

  // 1. Verify .env.local is listed in .gitignore
  const gitignorePath = path.join(ROOT, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    errors.push("Missing .gitignore file");
  } else {
    const gitignore = fs.readFileSync(gitignorePath, "utf8");
    const hasEnvLocal = gitignore
      .split(/\r?\n/)
      .some((line) => line.trim() === ".env.local" || line.trim() === ".env*.local");
    if (!hasEnvLocal) {
      errors.push(".env.local is NOT ignored in .gitignore");
    }
  }

  // 2. Verify .next/static exists (must run after fresh next build)
  const nextStaticDir = path.join(ROOT, ".next", "static");
  if (!fs.existsSync(nextStaticDir)) {
    errors.push(
      "Missing .next/static directory — run `npm run build` before `scan-bundle.ts`."
    );
  }

  // 3. Verify ONLY the 4 locked API routes exist under src/app/api
  const apiDir = path.join(ROOT, "src", "app", "api");
  const apiRoutes = collectFiles(apiDir)
    .filter((f) => f.endsWith("route.ts") || f.endsWith("route.tsx"))
    .map((f) => path.relative(apiDir, f).replace(/\\/g, "/"))
    .sort();
  const expectedRoutes = [
    "audit/route.ts",
    "quote-curve/route.ts",
    "swap/execute/route.ts",
    "swap/order/route.ts",
  ];
  if (JSON.stringify(apiRoutes) !== JSON.stringify(expectedRoutes)) {
    errors.push(
      `API route lock violation! Expected ${JSON.stringify(expectedRoutes)}, found ${JSON.stringify(apiRoutes)}`
    );
  }

  // 4. Scan .next/static/**, public/**, and browser-served prerendered .next/server/app/**/*.{html,rsc}
  const staticFiles = collectFiles(nextStaticDir);
  const publicFiles = collectFiles(path.join(ROOT, "public"));
  const prerenderedFiles = collectFiles(path.join(ROOT, ".next", "server", "app")).filter(
    (f) => {
      const ext = path.extname(f).toLowerCase();
      return ext === ".html" || ext === ".rsc";
    }
  );

  // Fail if browser source maps (.map) are emitted into .next/static/**
  for (const staticFile of staticFiles) {
    if (path.extname(staticFile).toLowerCase() === ".map") {
      errors.push(
        `Browser source map found in production static output: ${path
          .relative(ROOT, staticFile)
          .replace(/\\/g, "/")}`
      );
    }
  }

  const filesToScan = [...staticFiles, ...publicFiles, ...prerenderedFiles];
  const liveSecrets = loadActualSecretPatterns();

  for (const filePath of filesToScan) {
    const ext = path.extname(filePath).toLowerCase();
    // Skip binary font/image assets
    if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf"].includes(ext)) {
      continue;
    }

    const content = fs.readFileSync(filePath, "utf8");
    const relPath = path.relative(ROOT, filePath).replace(/\\/g, "/");

    for (const rule of STATIC_FORBIDDEN_PATTERNS) {
      if (rule.regex.test(content)) {
        findings.push({ file: relPath, rule: rule.name });
      }
    }

    for (const live of liveSecrets) {
      if (content.includes(live.literal)) {
        findings.push({ file: relPath, rule: live.name });
      }
    }
  }

  console.log(
    `[scan-bundle] Scanned ${filesToScan.length} client bundle/public files, verified .gitignore & 4 locked API routes.`
  );

  if (findings.length > 0) {
    console.error("[scan-bundle] FAILED — Secret leak findings:");
    for (const f of findings) {
      console.error(`  - ${f.rule} detected in ${f.file}`);
    }
    process.exit(1);
  }

  if (errors.length > 0) {
    console.error("[scan-bundle] FAILED — Compliance errors:");
    for (const e of errors) {
      console.error(`  - ${e}`);
    }
    process.exit(1);
  }

  console.log("[scan-bundle] PASS — 0 secret leaks, 4 locked API routes verified, .env.local git-ignored.");
}

main();
