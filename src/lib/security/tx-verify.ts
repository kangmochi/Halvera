import {
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import { BASE64_TX_REGEX, isValidSolanaAddress } from "./schemas";

export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111" as const;
export const SPL_TOKEN_PROGRAM_ID =
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as const;
export const SPL_TOKEN_2022_PROGRAM_ID =
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" as const;
export const ASSOCIATED_TOKEN_PROGRAM_ID =
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" as const;
export const COMPUTE_BUDGET_PROGRAM_ID =
  "ComputeBudget111111111111111111111111111111" as const;
export const MEMO_V1_PROGRAM_ID =
  "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo" as const;
export const MEMO_V2_PROGRAM_ID =
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr" as const;
export const LIGHTHOUSE_PROGRAM_ID =
  "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95" as const;

// Core Jupiter Swap V2 meta-aggregator swap router programs
export const JUPITER_V6_PROGRAM_ID =
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" as const;
export const JUPITER_ORDER_ENGINE_PROGRAM_ID =
  "61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH" as const;
export const DFLOW_V4_PROGRAM_ID =
  "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH" as const;
export const OKX_DEX_ROUTER_PROGRAM_ID =
  "6m2CDdhRgxpH4WjvdzxAYbGxwdGUz5MziiL5jek2kBma" as const;
export const OKX_PRO_V4_ROUTER_PROGRAM_ID =
  "proVF4pMXVaYqmy4NjniPh4pqKNfMmsihgd4wdkCX3u" as const;

export const DEFAULT_SWAP_ROUTER_PROGRAM_IDS: readonly string[] = [
  JUPITER_V6_PROGRAM_ID,
  JUPITER_ORDER_ENGINE_PROGRAM_ID,
  DFLOW_V4_PROGRAM_ID,
  OKX_DEX_ROUTER_PROGRAM_ID,
  OKX_PRO_V4_ROUTER_PROGRAM_ID,
] as const;

export const DEFAULT_ALLOWED_SWAP_PROGRAM_IDS: readonly string[] = [
  COMPUTE_BUDGET_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  SPL_TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  MEMO_V1_PROGRAM_ID,
  MEMO_V2_PROGRAM_ID,
  LIGHTHOUSE_PROGRAM_ID,
  ...DEFAULT_SWAP_ROUTER_PROGRAM_IDS,
] as const;

// Canonical 8 official Solana Mainnet Jito tip accounts
export const JITO_TIP_ACCOUNTS: readonly string[] = [
  "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
  "HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe",
  "Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY",
  "ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49",
  "DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh",
  "ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt",
  "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL",
  "3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT",
] as const;

export const MAX_SOLANA_WIRE_TX_BYTES = 1232;
export const MIN_SLIPPAGE_BPS = 10;
export const MAX_SLIPPAGE_BPS = 500;
export const DEFAULT_MAX_TIP_LAMPORTS = 10_000_000n; // 0.01 SOL ceiling for allowlisted tip recipients
export const JITO_MAX_TIP_LAMPORTS = 2_000_000n; // 0.002 SOL tight cap for swap routes
export const DEFAULT_MAX_PRIORITY_FEE_LAMPORTS = 10_000_000n; // 0.01 SOL priority fee cap
export const MAX_COMPUTE_UNIT_LIMIT = 1_400_000;
const DEFAULT_CU_PER_INSTRUCTION = 200_000;

// Solana SystemProgram instruction discriminators (u32 LE)
const SYSTEM_IX_CREATE_ACCOUNT = 0;
const SYSTEM_IX_ASSIGN = 1;
const SYSTEM_IX_TRANSFER = 2;
const SYSTEM_IX_CREATE_ACCOUNT_WITH_SEED = 3;
const SYSTEM_IX_WITHDRAW_NONCE_ACCOUNT = 5;
const SYSTEM_IX_ALLOCATE = 8;
const SYSTEM_IX_ALLOCATE_WITH_SEED = 9;
const SYSTEM_IX_ASSIGN_WITH_SEED = 10;
const SYSTEM_IX_TRANSFER_WITH_SEED = 11;

// SPL Token / Token-2022 instruction discriminators (u8)
const SPL_TOKEN_IX_SET_AUTHORITY = 6;
const SPL_TOKEN_IX_CLOSE_ACCOUNT = 9;
const SAFE_SPL_TOKEN_TOP_LEVEL_DISCRIMINATORS = new Set<number>([
  1, // InitializeAccount
  16, // InitializeAccount2
  17, // SyncNative
  18, // InitializeAccount3
  22, // InitializeImmutableOwner
]);

// ComputeBudget instruction discriminators (u8)
const CB_IX_REQUEST_HEAP_FRAME = 1;
const CB_IX_SET_COMPUTE_UNIT_LIMIT = 2;
const CB_IX_SET_COMPUTE_UNIT_PRICE = 3;
const CB_IX_SET_LOADED_ACCOUNTS_DATA_SIZE_LIMIT = 4;

export type TxVerificationErrorCode =
  | "INVALID_TAKER"
  | "INVALID_SLIPPAGE_BPS"
  | "INVALID_BASE64_TRANSACTION"
  | "TRANSACTION_TOO_LARGE"
  | "TRANSACTION_DECODE_FAILED"
  | "UNSUPPORTED_TRANSACTION_VERSION"
  | "INVALID_MESSAGE_HEADER"
  | "EMPTY_TRANSACTION"
  | "FEE_PAYER_MISMATCH"
  | "TAKER_NOT_A_SIGNER"
  | "INVALID_PROGRAM_INDEX"
  | "INVALID_ACCOUNT_INDEX"
  | "UNEXPECTED_PROGRAM_ID"
  | "MISSING_SWAP_ROUTER_INSTRUCTION"
  | "MALFORMED_ATA_INSTRUCTION"
  | "MALFORMED_COMPUTE_BUDGET_INSTRUCTION"
  | "EXCESSIVE_PRIORITY_FEE"
  | "MALFORMED_SYSTEM_INSTRUCTION"
  | "DANGEROUS_ACCOUNT_ASSIGN"
  | "DANGEROUS_SYSTEM_INSTRUCTION"
  | "UNRESOLVED_ALT_SYSTEM_TRANSFER"
  | "UNEXPECTED_SYSTEM_TRANSFER"
  | "MALFORMED_TOKEN_INSTRUCTION"
  | "UNEXPECTED_TOKEN_SET_AUTHORITY"
  | "UNEXPECTED_TOKEN_CLOSE_ACCOUNT"
  | "UNEXPECTED_TOKEN_INSTRUCTION"
  | "MISSING_SIGNATURE"
  | "INVALID_SIGNATURE";

export interface VerifySwapTransactionInput {
  readonly transactionBase64: string;
  readonly expectedTaker: string;
  readonly slippageBps: number;
  readonly maxAllowedSlippageBps?: number;
  readonly quotedSlippageBps?: number | null;
  readonly allowedSystemTransferRecipients?: readonly string[];
  readonly maxAllowedTipLamports?: bigint;
  readonly maxAllowedPriorityFeeLamports?: bigint;
  readonly allowedProgramIds?: readonly string[];
  readonly allowGasless?: boolean;
  readonly expectedFeePayer?: string | null;
}

export interface VerifiedSwapTransactionSummary {
  readonly version: "legacy" | 0;
  readonly feePayer: string;
  readonly numSignerAccounts: number;
  readonly instructionCount: number;
  readonly programIds: readonly string[];
  readonly wireByteLength: number;
  readonly hasAddressTableLookups: boolean;
}

export type TxVerificationResult =
  | {
      readonly ok: true;
      readonly summary: VerifiedSwapTransactionSummary;
    }
  | {
      readonly ok: false;
      readonly code: TxVerificationErrorCode;
      readonly reason: string;
    };

export interface VerifySignedSwapTransactionInput {
  readonly signedTransactionBase64: string;
  readonly expectedTaker?: string;
  readonly expectedFeePayer?: string;
  readonly allowGasless?: boolean;
  readonly slippageBps?: number;
  readonly verifySignature?: (
    messageBytes: Uint8Array,
    signerAddress: string,
    signature: Uint8Array
  ) => boolean;
  readonly allowedSystemTransferRecipients?: readonly string[];
  readonly maxAllowedTipLamports?: bigint;
  readonly maxAllowedPriorityFeeLamports?: bigint;
  readonly allowedProgramIds?: readonly string[];
}

interface NormalizedCompiledInstruction {
  readonly programAddressIndex: number;
  readonly accountIndices: readonly number[];
  readonly data: Uint8Array;
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(offset, true);
}

function readU64LE(bytes: Uint8Array, offset: number): bigint {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getBigUint64(offset, true);
}

function isNonZeroSignature(sig: Uint8Array | null | undefined): boolean {
  if (!sig || sig.length !== 64) {
    return false;
  }
  for (let i = 0; i < sig.length; i += 1) {
    if (sig[i] !== 0) {
      return true;
    }
  }
  return false;
}

/**
 * Decodes a base64 Solana VersionedTransaction (legacy or v0) using @solana/kit
 * and enforces strict pre-sign safety invariants before returning it to the client wallet:
 *
 * 1. Valid wire encoding, size <= 1232 bytes, zero trailing unparsed bytes, legacy/v0 only.
 * 2. Bounded slippageBps within [10, maxAllowedSlippageBps (<= 500)] and quotedSlippageBps <= slippageBps.
 * 3. Valid message header invariants, unique static accounts, and valid account/program index bounds.
 * 4. Strict feePayer === expectedTaker (or verified gasless relayer feePayer with expectedTaker as signer).
 * 5. Strict top-level program allowlist (Jupiter V6, JupiterZ Order Engine, DFlow v4, OKX Router,
 *    ComputeBudget, System, SPL Token, Token-2022, ATA, Memo, Lighthouse) + at least one swap router ix.
 * 6. Default-deny SystemProgram (only self-transfer or allowlisted tip with cumulative lamports cap).
 * 7. Default-deny top-level SPL Token / Token-2022 (only safe init/sync + CloseAccount back to taker).
 * 8. Bounded ComputeBudget priority fee ceiling when feePayer === expectedTaker.
 */
export function verifySwapTransaction(
  input: VerifySwapTransactionInput
): TxVerificationResult {
  if (!isValidSolanaAddress(input.expectedTaker)) {
    return {
      ok: false,
      code: "INVALID_TAKER",
      reason: "Expected taker address is not a valid Solana base58 public key.",
    };
  }

  const maxSlippage = Math.min(
    MAX_SLIPPAGE_BPS,
    input.maxAllowedSlippageBps ?? MAX_SLIPPAGE_BPS
  );

  if (
    !Number.isInteger(input.slippageBps) ||
    input.slippageBps < MIN_SLIPPAGE_BPS ||
    input.slippageBps > maxSlippage
  ) {
    return {
      ok: false,
      code: "INVALID_SLIPPAGE_BPS",
      reason: `slippageBps (${input.slippageBps}) outside allowed bounds [${MIN_SLIPPAGE_BPS}, ${maxSlippage}].`,
    };
  }

  const effectiveMaxQuotedSlippage = Math.min(input.slippageBps, maxSlippage);
  if (
    input.quotedSlippageBps !== undefined &&
    input.quotedSlippageBps !== null &&
    (!Number.isInteger(input.quotedSlippageBps) ||
      input.quotedSlippageBps < 0 ||
      input.quotedSlippageBps > effectiveMaxQuotedSlippage)
  ) {
    return {
      ok: false,
      code: "INVALID_SLIPPAGE_BPS",
      reason: `Quoted slippage (${input.quotedSlippageBps} bps) exceeds requested bound (${effectiveMaxQuotedSlippage} bps).`,
    };
  }

  const trimmedB64 = input.transactionBase64.trim();
  if (trimmedB64.length === 0 || !BASE64_TX_REGEX.test(trimmedB64)) {
    return {
      ok: false,
      code: "INVALID_BASE64_TRANSACTION",
      reason: "Transaction payload is not valid base64.",
    };
  }

  let wireBytes: Uint8Array;
  try {
    wireBytes = Uint8Array.from(getBase64Encoder().encode(trimmedB64));
  } catch {
    return {
      ok: false,
      code: "INVALID_BASE64_TRANSACTION",
      reason: "Failed to decode base64 transaction bytes.",
    };
  }

  if (wireBytes.length === 0) {
    return {
      ok: false,
      code: "EMPTY_TRANSACTION",
      reason: "Decoded transaction wire bytes are empty.",
    };
  }

  if (wireBytes.length > MAX_SOLANA_WIRE_TX_BYTES) {
    return {
      ok: false,
      code: "TRANSACTION_TOO_LARGE",
      reason: `Transaction wire size (${wireBytes.length} bytes) exceeds Solana limit (${MAX_SOLANA_WIRE_TX_BYTES} bytes).`,
    };
  }

  let compiledMsg: ReturnType<
    ReturnType<typeof getCompiledTransactionMessageDecoder>["decode"]
  >;
  try {
    const [decodedTx, txReadOffset] = getTransactionDecoder().read(wireBytes, 0);
    if (txReadOffset !== wireBytes.length) {
      return {
        ok: false,
        code: "TRANSACTION_DECODE_FAILED",
        reason: `Transaction wire payload has ${wireBytes.length - txReadOffset} trailing unparsed bytes.`,
      };
    }

    const [decodedMsg, msgReadOffset] =
      getCompiledTransactionMessageDecoder().read(decodedTx.messageBytes, 0);
    if (msgReadOffset !== decodedTx.messageBytes.length) {
      return {
        ok: false,
        code: "TRANSACTION_DECODE_FAILED",
        reason: `Compiled transaction message has ${decodedTx.messageBytes.length - msgReadOffset} trailing unparsed bytes.`,
      };
    }
    compiledMsg = decodedMsg;
  } catch (err) {
    return {
      ok: false,
      code: "TRANSACTION_DECODE_FAILED",
      reason: `Unable to parse Solana VersionedTransaction: ${err instanceof Error ? err.message : "unknown decode error"}`,
    };
  }

  if (compiledMsg.version !== "legacy" && compiledMsg.version !== 0) {
    return {
      ok: false,
      code: "UNSUPPORTED_TRANSACTION_VERSION",
      reason: `Unsupported Solana transaction version (${String(compiledMsg.version)}); only legacy and v0 are permitted.`,
    };
  }

  const staticAccounts = compiledMsg.staticAccounts.map((acc) => String(acc));
  const instructions: NormalizedCompiledInstruction[] =
    compiledMsg.instructions.map((ix) => ({
      programAddressIndex: ix.programAddressIndex,
      accountIndices: ix.accountIndices ?? [],
      data: ix.data ? Uint8Array.from(ix.data) : new Uint8Array(0),
    }));

  const {
    numSignerAccounts,
    numReadonlySignerAccounts,
    numReadonlyNonSignerAccounts,
  } = compiledMsg.header;

  if (
    staticAccounts.length === 0 ||
    numSignerAccounts < 1 ||
    instructions.length === 0
  ) {
    return {
      ok: false,
      code: "EMPTY_TRANSACTION",
      reason: "Transaction has no signers or no instructions.",
    };
  }

  if (
    numSignerAccounts > staticAccounts.length ||
    numReadonlySignerAccounts >= numSignerAccounts ||
    numSignerAccounts + numReadonlyNonSignerAccounts > staticAccounts.length ||
    new Set(staticAccounts).size !== staticAccounts.length
  ) {
    return {
      ok: false,
      code: "INVALID_MESSAGE_HEADER",
      reason: "Transaction header signer/readonly counts or static accounts are malformed.",
    };
  }

  const addressTableLookups =
    compiledMsg.version === 0 &&
    "addressTableLookups" in compiledMsg &&
    Array.isArray(compiledMsg.addressTableLookups)
      ? compiledMsg.addressTableLookups
      : [];

  let totalAltAccounts = 0;
  for (const lookup of addressTableLookups) {
    totalAltAccounts +=
      lookup.writableIndexes.length + lookup.readonlyIndexes.length;
  }
  const totalAccountCount = staticAccounts.length + totalAltAccounts;

  const feePayer = staticAccounts[0]!;
  const signerAccounts = staticAccounts.slice(0, numSignerAccounts);

  if (input.allowGasless) {
    if (input.expectedFeePayer) {
      if (
        !isValidSolanaAddress(input.expectedFeePayer) ||
        feePayer !== input.expectedFeePayer
      ) {
        return {
          ok: false,
          code: "FEE_PAYER_MISMATCH",
          reason: `Gasless transaction feePayer (${feePayer}) does not match expected relayer (${input.expectedFeePayer}).`,
        };
      }
    }
    if (!signerAccounts.includes(input.expectedTaker)) {
      return {
        ok: false,
        code: "TAKER_NOT_A_SIGNER",
        reason: `Expected taker (${input.expectedTaker}) is not a required signer on gasless transaction.`,
      };
    }
  } else if (feePayer !== input.expectedTaker) {
    return {
      ok: false,
      code: "FEE_PAYER_MISMATCH",
      reason: `Transaction feePayer (${feePayer}) does not match expected taker (${input.expectedTaker}).`,
    };
  }

  const allowedRecipients = new Set(input.allowedSystemTransferRecipients ?? []);
  const maxTipLamports = input.maxAllowedTipLamports ?? DEFAULT_MAX_TIP_LAMPORTS;
  const maxPriorityFeeLamports =
    input.maxAllowedPriorityFeeLamports ?? DEFAULT_MAX_PRIORITY_FEE_LAMPORTS;

  const allowedProgramSet = new Set(
    input.allowedProgramIds ?? DEFAULT_ALLOWED_SWAP_PROGRAM_IDS
  );
  const routerProgramSet = new Set(DEFAULT_SWAP_ROUTER_PROGRAM_IDS);
  if (input.allowedProgramIds) {
    for (const prog of input.allowedProgramIds) {
      if (
        prog !== COMPUTE_BUDGET_PROGRAM_ID &&
        prog !== SYSTEM_PROGRAM_ID &&
        prog !== SPL_TOKEN_PROGRAM_ID &&
        prog !== SPL_TOKEN_2022_PROGRAM_ID &&
        prog !== ASSOCIATED_TOKEN_PROGRAM_ID &&
        prog !== MEMO_V1_PROGRAM_ID &&
        prog !== MEMO_V2_PROGRAM_ID &&
        prog !== LIGHTHOUSE_PROGRAM_ID
      ) {
        routerProgramSet.add(prog);
      }
    }
  }

  const programIds: string[] = [];
  let cumulativeTipLamports = 0n;
  let explicitComputeUnitLimit: number | null = null;
  let computeUnitPriceMicroLamports = 0n;
  let nonComputeBudgetIxCount = 0;
  let hasSwapRouterIx = false;

  for (let i = 0; i < instructions.length; i += 1) {
    const ix = instructions[i]!;
    if (
      ix.programAddressIndex <= 0 ||
      ix.programAddressIndex >= staticAccounts.length
    ) {
      return {
        ok: false,
        code: "INVALID_PROGRAM_INDEX",
        reason: `Instruction #${i} references invalid programAddressIndex ${ix.programAddressIndex}.`,
      };
    }

    const programId = staticAccounts[ix.programAddressIndex]!;
    programIds.push(programId);

    const accountIndices = ix.accountIndices;
    for (const acctIdx of accountIndices) {
      if (acctIdx < 0 || acctIdx >= totalAccountCount) {
        return {
          ok: false,
          code: "INVALID_ACCOUNT_INDEX",
          reason: `Instruction #${i} references out-of-bounds account index ${acctIdx} (max ${totalAccountCount - 1}).`,
        };
      }
    }

    if (!allowedProgramSet.has(programId)) {
      return {
        ok: false,
        code: "UNEXPECTED_PROGRAM_ID",
        reason: `Blocked unverified top-level program ${programId} at instruction #${i}.`,
      };
    }

    if (routerProgramSet.has(programId)) {
      hasSwapRouterIx = true;
    }

    const data = ix.data;

    if (programId === COMPUTE_BUDGET_PROGRAM_ID) {
      if (data.length < 1) {
        return {
          ok: false,
          code: "MALFORMED_COMPUTE_BUDGET_INSTRUCTION",
          reason: `ComputeBudget instruction #${i} is empty.`,
        };
      }
      const cbDisc = data[0]!;
      if (cbDisc === CB_IX_REQUEST_HEAP_FRAME) {
        if (data.length !== 5) {
          return {
            ok: false,
            code: "MALFORMED_COMPUTE_BUDGET_INSTRUCTION",
            reason: `ComputeBudget.RequestHeapFrame #${i} has invalid length ${data.length}.`,
          };
        }
      } else if (cbDisc === CB_IX_SET_COMPUTE_UNIT_LIMIT) {
        if (data.length !== 5) {
          return {
            ok: false,
            code: "MALFORMED_COMPUTE_BUDGET_INSTRUCTION",
            reason: `ComputeBudget.SetComputeUnitLimit #${i} has invalid length ${data.length}.`,
          };
        }
        const units = readU32LE(data, 1);
        if (units === 0 || units > MAX_COMPUTE_UNIT_LIMIT) {
          return {
            ok: false,
            code: "MALFORMED_COMPUTE_BUDGET_INSTRUCTION",
            reason: `ComputeBudget.SetComputeUnitLimit #${i} (${units}) exceeds Solana cap (${MAX_COMPUTE_UNIT_LIMIT}).`,
          };
        }
        explicitComputeUnitLimit = units;
      } else if (cbDisc === CB_IX_SET_COMPUTE_UNIT_PRICE) {
        if (data.length !== 9) {
          return {
            ok: false,
            code: "MALFORMED_COMPUTE_BUDGET_INSTRUCTION",
            reason: `ComputeBudget.SetComputeUnitPrice #${i} has invalid length ${data.length}.`,
          };
        }
        computeUnitPriceMicroLamports = readU64LE(data, 1);
      } else if (cbDisc === CB_IX_SET_LOADED_ACCOUNTS_DATA_SIZE_LIMIT) {
        if (data.length !== 5) {
          return {
            ok: false,
            code: "MALFORMED_COMPUTE_BUDGET_INSTRUCTION",
            reason: `ComputeBudget.SetLoadedAccountsDataSizeLimit #${i} has invalid length ${data.length}.`,
          };
        }
      } else {
        return {
          ok: false,
          code: "MALFORMED_COMPUTE_BUDGET_INSTRUCTION",
          reason: `Blocked unsupported ComputeBudget discriminator ${cbDisc} at instruction #${i}.`,
        };
      }
      continue;
    }

    nonComputeBudgetIxCount += 1;

    if (programId === ASSOCIATED_TOKEN_PROGRAM_ID) {
      const validAtaData =
        data.length === 0 ||
        (data.length === 1 && (data[0] === 0 || data[0] === 1 || data[0] === 2));
      if (!validAtaData) {
        return {
          ok: false,
          code: "MALFORMED_ATA_INSTRUCTION",
          reason: `Associated Token Program instruction #${i} has unexpected discriminator/length.`,
        };
      }
      continue;
    }

    if (programId === SYSTEM_PROGRAM_ID) {
      if (data.length < 4) {
        return {
          ok: false,
          code: "MALFORMED_SYSTEM_INSTRUCTION",
          reason: `SystemProgram instruction #${i} is missing 4-byte discriminator.`,
        };
      }

      const discriminator = readU32LE(data, 0);

      if (
        discriminator === SYSTEM_IX_ASSIGN ||
        discriminator === SYSTEM_IX_ASSIGN_WITH_SEED ||
        discriminator === SYSTEM_IX_ALLOCATE ||
        discriminator === SYSTEM_IX_ALLOCATE_WITH_SEED
      ) {
        const targetsTakerOrUnresolved =
          accountIndices.length === 0 ||
          accountIndices.some((idx) => {
            const addr = staticAccounts[idx];
            return addr === undefined || addr === input.expectedTaker;
          });
        if (targetsTakerOrUnresolved) {
          return {
            ok: false,
            code: "DANGEROUS_ACCOUNT_ASSIGN",
            reason: `Blocked SystemProgram account mutation (discriminator ${discriminator}) at instruction #${i} targeting taker or unresolved account.`,
          };
        }
        return {
          ok: false,
          code: "DANGEROUS_SYSTEM_INSTRUCTION",
          reason: `Blocked disallowed top-level SystemProgram instruction (discriminator ${discriminator}) at instruction #${i}.`,
        };
      }

      if (discriminator === SYSTEM_IX_TRANSFER) {
        if (data.length < 12 || accountIndices.length < 2) {
          return {
            ok: false,
            code: "MALFORMED_SYSTEM_INSTRUCTION",
            reason: `SystemProgram.transfer instruction #${i} has malformed data or accounts.`,
          };
        }

        const fromIdx = accountIndices[0]!;
        const toIdx = accountIndices[1]!;
        const fromAddr = staticAccounts[fromIdx];
        const toAddr = staticAccounts[toIdx];
        const lamports = readU64LE(data, 4);

        // If recipient or source is hidden in an Address Lookup Table, fail closed
        if (!fromAddr || !toAddr) {
          return {
            ok: false,
            code: "UNRESOLVED_ALT_SYSTEM_TRANSFER",
            reason: `Blocked SystemProgram.transfer instruction #${i} with unresolved ALT account index.`,
          };
        }

        if (fromAddr === input.expectedTaker && toAddr !== input.expectedTaker) {
          cumulativeTipLamports += lamports;
          const isAllowlistedRecipient =
            allowedRecipients.has(toAddr) &&
            cumulativeTipLamports <= maxTipLamports;
          if (!isAllowlistedRecipient) {
            return {
              ok: false,
              code: "UNEXPECTED_SYSTEM_TRANSFER",
              reason: `Blocked unexpected SystemProgram.transfer of ${lamports.toString()} lamports (cumulative ${cumulativeTipLamports.toString()}) from taker to third-party ${toAddr}.`,
            };
          }
        }
        continue;
      }

      if (
        discriminator === SYSTEM_IX_CREATE_ACCOUNT ||
        discriminator === SYSTEM_IX_CREATE_ACCOUNT_WITH_SEED ||
        discriminator === SYSTEM_IX_WITHDRAW_NONCE_ACCOUNT ||
        discriminator === SYSTEM_IX_TRANSFER_WITH_SEED
      ) {
        return {
          ok: false,
          code: "UNEXPECTED_SYSTEM_TRANSFER",
          reason: `Blocked unexpected SystemProgram SOL-moving instruction (discriminator ${discriminator}) at instruction #${i}.`,
        };
      }

      return {
        ok: false,
        code: "DANGEROUS_SYSTEM_INSTRUCTION",
        reason: `Blocked disallowed top-level SystemProgram instruction (discriminator ${discriminator}) at instruction #${i}.`,
      };
    }

    if (
      programId === SPL_TOKEN_PROGRAM_ID ||
      programId === SPL_TOKEN_2022_PROGRAM_ID
    ) {
      if (data.length < 1) {
        return {
          ok: false,
          code: "MALFORMED_TOKEN_INSTRUCTION",
          reason: `SPL Token instruction #${i} is missing discriminator byte.`,
        };
      }

      const tokenDisc = data[0]!;

      if (tokenDisc === SPL_TOKEN_IX_SET_AUTHORITY) {
        return {
          ok: false,
          code: "UNEXPECTED_TOKEN_SET_AUTHORITY",
          reason: `Blocked unexpected SPL Token SetAuthority instruction #${i}.`,
        };
      }

      if (tokenDisc === SPL_TOKEN_IX_CLOSE_ACCOUNT) {
        const destIdx = accountIndices[1];
        const destAddr =
          destIdx !== undefined ? staticAccounts[destIdx] : undefined;
        if (
          accountIndices.length < 3 ||
          !destAddr ||
          destAddr !== input.expectedTaker
        ) {
          return {
            ok: false,
            code: "UNEXPECTED_TOKEN_CLOSE_ACCOUNT",
            reason: `Blocked SPL Token CloseAccount instruction #${i} whose rent destination is not taker.`,
          };
        }
        continue;
      }

      if (!SAFE_SPL_TOKEN_TOP_LEVEL_DISCRIMINATORS.has(tokenDisc)) {
        return {
          ok: false,
          code: "UNEXPECTED_TOKEN_INSTRUCTION",
          reason: `Blocked disallowed top-level SPL Token instruction (discriminator ${tokenDisc}) at instruction #${i}.`,
        };
      }
    }
  }

  // Enforce ComputeBudget priority fee cap when taker is paying transaction fees
  if (feePayer === input.expectedTaker && computeUnitPriceMicroLamports > 0n) {
    const effectiveCuLimit =
      explicitComputeUnitLimit ??
      Math.min(
        MAX_COMPUTE_UNIT_LIMIT,
        Math.max(1, nonComputeBudgetIxCount) * DEFAULT_CU_PER_INSTRUCTION
      );
    const priorityFeeLamports =
      (BigInt(effectiveCuLimit) * computeUnitPriceMicroLamports + 999_999n) /
      1_000_000n;
    if (priorityFeeLamports > maxPriorityFeeLamports) {
      return {
        ok: false,
        code: "EXCESSIVE_PRIORITY_FEE",
        reason: `ComputeBudget priority fee (${priorityFeeLamports.toString()} lamports) exceeds ceiling (${maxPriorityFeeLamports.toString()} lamports).`,
      };
    }
  }

  // Post-loop check: ensure the transaction actually invokes an allowlisted swap router
  if (!hasSwapRouterIx) {
    return {
      ok: false,
      code: "MISSING_SWAP_ROUTER_INSTRUCTION",
      reason: "Transaction does not contain any allowlisted swap router instruction.",
    };
  }

  const hasAddressTableLookups = addressTableLookups.length > 0;

  return {
    ok: true,
    summary: {
      version: compiledMsg.version,
      feePayer,
      numSignerAccounts,
      instructionCount: instructions.length,
      programIds,
      wireByteLength: wireBytes.length,
      hasAddressTableLookups,
    },
  };
}

/**
 * Verifies a signed base64 transaction prior to forwarding to Jupiter Swap V2 /execute:
 * - Enforces wire size <= 1232 bytes, full-buffer legacy/v0 decode, and all structural
 *   anti-drain / program-allowlist / ComputeBudget checks.
 * - Requires at least one valid non-zero 64-byte signature (and requires the feePayer
 *   signature when numSignerAccounts === 1; allows co-signed gasless txs when > 1).
 */
export function verifySignedSwapTransaction(
  input: VerifySignedSwapTransactionInput
): TxVerificationResult {
  const trimmedB64 = input.signedTransactionBase64.trim();
  if (trimmedB64.length === 0 || !BASE64_TX_REGEX.test(trimmedB64)) {
    return {
      ok: false,
      code: "INVALID_BASE64_TRANSACTION",
      reason: "Signed transaction payload is not valid base64.",
    };
  }

  let wireBytes: Uint8Array;
  try {
    wireBytes = Uint8Array.from(getBase64Encoder().encode(trimmedB64));
  } catch {
    return {
      ok: false,
      code: "INVALID_BASE64_TRANSACTION",
      reason: "Failed to decode base64 signed transaction bytes.",
    };
  }

  if (wireBytes.length === 0) {
    return {
      ok: false,
      code: "EMPTY_TRANSACTION",
      reason: "Signed transaction wire bytes are empty.",
    };
  }

  if (wireBytes.length > MAX_SOLANA_WIRE_TX_BYTES) {
    return {
      ok: false,
      code: "TRANSACTION_TOO_LARGE",
      reason: `Signed transaction wire size (${wireBytes.length} bytes) exceeds Solana limit (${MAX_SOLANA_WIRE_TX_BYTES} bytes).`,
    };
  }

  let decodedTx: ReturnType<ReturnType<typeof getTransactionDecoder>["decode"]>;
  let compiledMsg: ReturnType<
    ReturnType<typeof getCompiledTransactionMessageDecoder>["decode"]
  >;
  try {
    const [tx, txOffset] = getTransactionDecoder().read(wireBytes, 0);
    if (txOffset !== wireBytes.length) {
      return {
        ok: false,
        code: "TRANSACTION_DECODE_FAILED",
        reason: "Signed transaction has trailing unparsed bytes.",
      };
    }
    const [msg, msgOffset] = getCompiledTransactionMessageDecoder().read(
      tx.messageBytes,
      0
    );
    if (msgOffset !== tx.messageBytes.length) {
      return {
        ok: false,
        code: "TRANSACTION_DECODE_FAILED",
        reason: "Signed transaction message has trailing unparsed bytes.",
      };
    }
    decodedTx = tx;
    compiledMsg = msg;
  } catch (err) {
    return {
      ok: false,
      code: "TRANSACTION_DECODE_FAILED",
      reason: `Unable to decode signed Solana transaction: ${err instanceof Error ? err.message : "unknown decode error"}`,
    };
  }

  if (compiledMsg.version !== "legacy" && compiledMsg.version !== 0) {
    return {
      ok: false,
      code: "UNSUPPORTED_TRANSACTION_VERSION",
      reason: `Unsupported signed transaction version (${String(compiledMsg.version)}).`,
    };
  }

  const staticAccounts = compiledMsg.staticAccounts.map((acc) => String(acc));
  const numSigners = compiledMsg.header.numSignerAccounts;
  if (staticAccounts.length === 0 || numSigners < 1) {
    return {
      ok: false,
      code: "EMPTY_TRANSACTION",
      reason: "Signed transaction has no signers.",
    };
  }

  const feePayer = staticAccounts[0]!;
  const sigEntries = Object.entries(decodedTx.signatures) as Array<
    [string, Uint8Array | null]
  >;
  const nonZeroSigEntries = sigEntries.filter(
    (entry): entry is [string, Uint8Array] => isNonZeroSignature(entry[1])
  );
  const signedAddresses = nonZeroSigEntries.map(([addr]) => addr);

  if (signedAddresses.length === 0) {
    return {
      ok: false,
      code: "MISSING_SIGNATURE",
      reason: "Signed transaction contains no non-zero Ed25519 signatures.",
    };
  }

  if (numSigners === 1 && !signedAddresses.includes(feePayer)) {
    return {
      ok: false,
      code: "MISSING_SIGNATURE",
      reason: "Single-signer transaction is missing feePayer signature.",
    };
  }

  if (input.verifySignature) {
    const rawMsgBytes = Uint8Array.from(decodedTx.messageBytes);
    for (const [signerAddr, sigBytes] of nonZeroSigEntries) {
      if (!input.verifySignature(rawMsgBytes, signerAddr, sigBytes)) {
        return {
          ok: false,
          code: "INVALID_SIGNATURE",
          reason: `Ed25519 signature verification failed for signer ${signerAddr}.`,
        };
      }
    }
  }

  const nonFeePayerSigner = signedAddresses.find((addr) => addr !== feePayer);
  const effectiveTaker =
    input.expectedTaker ??
    (numSigners === 1 ? feePayer : (nonFeePayerSigner ?? feePayer));
  const effectiveAllowGasless =
    input.allowGasless !== undefined ? input.allowGasless : numSigners > 1;
  const effectiveFeePayer =
    input.expectedFeePayer ?? (effectiveAllowGasless ? feePayer : effectiveTaker);
  const effectiveSlippageBps = input.slippageBps ?? 50;

  if (!signedAddresses.includes(effectiveTaker)) {
    return {
      ok: false,
      code: "MISSING_SIGNATURE",
      reason: "Signed transaction is missing the required taker signature.",
    };
  }

  // For non-gasless transactions, EVERY required signer in the header must carry a signature
  // (for gasless JupiterZ swaps, the relayer feePayer signs server-side during /execute).
  if (!effectiveAllowGasless) {
    const requiredSigners = staticAccounts.slice(0, numSigners);
    for (const reqSigner of requiredSigners) {
      if (!signedAddresses.includes(reqSigner)) {
        return {
          ok: false,
          code: "MISSING_SIGNATURE",
          reason: `Non-gasless transaction is missing required signature for ${reqSigner}.`,
        };
      }
    }
  }

  return verifySwapTransaction({
    transactionBase64: trimmedB64,
    expectedTaker: effectiveTaker,
    slippageBps: effectiveSlippageBps,
    allowGasless: effectiveAllowGasless,
    expectedFeePayer: effectiveFeePayer,
    allowedSystemTransferRecipients:
      input.allowedSystemTransferRecipients ?? JITO_TIP_ACCOUNTS,
    maxAllowedTipLamports: input.maxAllowedTipLamports ?? JITO_MAX_TIP_LAMPORTS,
    maxAllowedPriorityFeeLamports:
      input.maxAllowedPriorityFeeLamports ?? DEFAULT_MAX_PRIORITY_FEE_LAMPORTS,
    allowedProgramIds: input.allowedProgramIds,
  });
}
