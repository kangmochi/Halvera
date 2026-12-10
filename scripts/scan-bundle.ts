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
  { name: "COINGECKO_PRO_HEADER", regex: /x-cg-pro-api-key/i },
  { name: "COINGECKO_PRO_KEY_PREFIX", regex: /\bCG-[A-Za-z0-9]{10,}/ },
  { name: "HELIUS_TOKEN", regex: /\bHELIUS\b|helius-rpc\.com/i },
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

function loadActualSecretPatterns(): Array<{ name: string; literal: string }> {
  const envLocalPath = path.join(ROOT, ".env.local");
  if (!fs.existsSync(envLocalPath)) return [];

  const secretKeys = new Set([
    "COINGECKO_PRO_API_KEY",
    "JUPITER_API_KEY",
    "SOLANA_RPC_URL",
  ]);
  const patterns: Array<{ name: string; literal: string }> = [];
  const lines = fs.readFileSync(envLocalPath, "utf8").split(/\r?\n/);

  for (const line of lines) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) continue;
    const key = match[1]!;
    const rawVal = match[2]!.trim().replace(/^["']|["']$/g, "");
    if (!secretKeys.has(key) || rawVal.length < 8) continue;
    if (/your_.*_here/i.test(rawVal)) continue;

    patterns.push({ name: `LIVE_SECRET_${key}`, literal: rawVal });

    // Also extract Helius ?api-key=... query value if present
    const apiKeyMatch = rawVal.match(/api-key=([^&\s]+)/i);
    if (apiKeyMatch && apiKeyMatch[1] && apiKeyMatch[1].length >= 8) {
      patterns.push({
        name: `LIVE_SECRET_${key}_PARAM`,
        literal: apiKeyMatch[1],
      });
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

  // 4. Scan .next/static/** and public/** for any secret strings or live secret values
  const scanRoots = [nextStaticDir, path.join(ROOT, "public")];
  const filesToScan = scanRoots.flatMap(collectFiles);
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
