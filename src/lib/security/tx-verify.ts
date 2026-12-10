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

export const MAX_SOLANA_WIRE_TX_BYTES = 1232;
export const MIN_SLIPPAGE_BPS = 10;
export const MAX_SLIPPAGE_BPS = 500;
export const DEFAULT_MAX_TIP_LAMPORTS = 10_000_000n; // 0.01 SOL ceiling for allowlisted tip recipients

// Solana SystemProgram instruction discriminators (u32 LE)
const SYSTEM_IX_ASSIGN = 1;
const SYSTEM_IX_TRANSFER = 2;
const SYSTEM_IX_ASSIGN_WITH_SEED = 10;
const SYSTEM_IX_TRANSFER_WITH_SEED = 11;

// SPL Token instruction discriminators (u8)
const SPL_TOKEN_IX_SET_AUTHORITY = 6;

export type TxVerificationErrorCode =
  | "INVALID_TAKER"
  | "INVALID_SLIPPAGE_BPS"
  | "INVALID_BASE64_TRANSACTION"
  | "TRANSACTION_TOO_LARGE"
  | "TRANSACTION_DECODE_FAILED"
  | "EMPTY_TRANSACTION"
  | "FEE_PAYER_MISMATCH"
  | "INVALID_PROGRAM_INDEX"
  | "MALFORMED_SYSTEM_INSTRUCTION"
  | "DANGEROUS_ACCOUNT_ASSIGN"
  | "UNRESOLVED_ALT_SYSTEM_TRANSFER"
  | "UNEXPECTED_SYSTEM_TRANSFER"
  | "UNEXPECTED_TOKEN_SET_AUTHORITY";

export interface VerifySwapTransactionInput {
  readonly transactionBase64: string;
  readonly expectedTaker: string;
  readonly slippageBps: number;
  readonly maxAllowedSlippageBps?: number;
  readonly quotedSlippageBps?: number | null;
  readonly allowedSystemTransferRecipients?: readonly string[];
  readonly maxAllowedTipLamports?: bigint;
}

export interface VerifiedSwapTransactionSummary {
  readonly version: "legacy" | number;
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

interface NormalizedCompiledInstruction {
  readonly programAddressIndex: number;
  readonly accountIndices: readonly number[];
  readonly data: Uint8Array;
}

function extractCompiledInstructions(
  compiledMsg: ReturnType<
    ReturnType<typeof getCompiledTransactionMessageDecoder>["decode"]
  >
): NormalizedCompiledInstruction[] {
  if (compiledMsg.version === 1) {
    const count = Math.min(
      compiledMsg.instructionHeaders.length,
      compiledMsg.instructionPayloads.length
    );
    const out: NormalizedCompiledInstruction[] = [];
    for (let i = 0; i < count; i += 1) {
      const header = compiledMsg.instructionHeaders[i]!;
      const payload = compiledMsg.instructionPayloads[i]!;
      out.push({
        programAddressIndex: header.programAccountIndex,
        accountIndices: payload.instructionAccountIndices,
        data: Uint8Array.from(payload.instructionData),
      });
    }
    return out;
  }

  return compiledMsg.instructions.map((ix) => ({
    programAddressIndex: ix.programAddressIndex,
    accountIndices: ix.accountIndices ?? [],
    data: ix.data ? Uint8Array.from(ix.data) : new Uint8Array(0),
  }));
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(offset, true);
}

function readU64LE(bytes: Uint8Array, offset: number): bigint {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getBigUint64(offset, true);
}

/**
 * Decodes a base64 Solana VersionedTransaction (legacy or v0) using @solana/kit
 * and enforces strict pre-sign safety invariants before returning it to the client wallet:
 *
 * 1. Valid wire encoding and size <= 1232 bytes.
 * 2. Bounded slippageBps within [10, maxAllowedSlippageBps (<= 500)].
 * 3. Transaction feePayer (staticAccounts[0]) strictly equals expectedTaker.
 * 4. Zero unexpected third-party SystemProgram.transfer / TransferWithSeed instructions
 *    (including transfers whose recipient is hidden inside an Address Lookup Table).
 * 5. Zero SystemProgram.assign instructions targeting expectedTaker.
 * 6. Zero top-level SPL Token SetAuthority instructions initiated by expectedTaker.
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

  if (
    input.quotedSlippageBps !== undefined &&
    input.quotedSlippageBps !== null &&
    (!Number.isFinite(input.quotedSlippageBps) ||
      input.quotedSlippageBps < 0 ||
      input.quotedSlippageBps > maxSlippage)
  ) {
    return {
      ok: false,
      code: "INVALID_SLIPPAGE_BPS",
      reason: `Quoted slippage (${input.quotedSlippageBps} bps) exceeds allowed bound (${maxSlippage} bps).`,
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
    const decodedTx = getTransactionDecoder().decode(wireBytes);
    compiledMsg = getCompiledTransactionMessageDecoder().decode(
      decodedTx.messageBytes
    );
  } catch (err) {
    return {
      ok: false,
      code: "TRANSACTION_DECODE_FAILED",
      reason: `Unable to parse Solana VersionedTransaction: ${err instanceof Error ? err.message : "unknown decode error"}`,
    };
  }

  const staticAccounts = compiledMsg.staticAccounts.map((acc) => String(acc));
  const instructions = extractCompiledInstructions(compiledMsg);

  if (
    staticAccounts.length === 0 ||
    compiledMsg.header.numSignerAccounts < 1 ||
    instructions.length === 0
  ) {
    return {
      ok: false,
      code: "EMPTY_TRANSACTION",
      reason: "Transaction has no signers or no instructions.",
    };
  }

  const feePayer = staticAccounts[0]!;
  if (feePayer !== input.expectedTaker) {
    return {
      ok: false,
      code: "FEE_PAYER_MISMATCH",
      reason: `Transaction feePayer (${feePayer}) does not match expected taker (${input.expectedTaker}).`,
    };
  }

  const allowedRecipients = new Set(input.allowedSystemTransferRecipients ?? []);
  const maxTipLamports = input.maxAllowedTipLamports ?? DEFAULT_MAX_TIP_LAMPORTS;
  const programIds: string[] = [];

  for (let i = 0; i < instructions.length; i += 1) {
    const ix = instructions[i]!;
    const programId = staticAccounts[ix.programAddressIndex];
    if (!programId) {
      return {
        ok: false,
        code: "INVALID_PROGRAM_INDEX",
        reason: `Instruction #${i} references invalid programAddressIndex ${ix.programAddressIndex}.`,
      };
    }
    programIds.push(programId);

    const data = ix.data;
    const accountIndices = ix.accountIndices;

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
        discriminator === SYSTEM_IX_ASSIGN_WITH_SEED
      ) {
        const targetIdx = accountIndices[0];
        const targetAddr =
          targetIdx !== undefined ? staticAccounts[targetIdx] : undefined;
        if (targetAddr === input.expectedTaker || targetAddr === undefined) {
          return {
            ok: false,
            code: "DANGEROUS_ACCOUNT_ASSIGN",
            reason: `Blocked SystemProgram.assign instruction #${i} targeting taker or unresolved account.`,
          };
        }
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
          const isAllowlistedRecipient =
            allowedRecipients.has(toAddr) && lamports <= maxTipLamports;
          if (!isAllowlistedRecipient) {
            return {
              ok: false,
              code: "UNEXPECTED_SYSTEM_TRANSFER",
              reason: `Blocked unexpected SystemProgram.transfer of ${lamports.toString()} lamports from taker to third-party ${toAddr}.`,
            };
          }
        }
      }

      if (discriminator === SYSTEM_IX_TRANSFER_WITH_SEED) {
        return {
          ok: false,
          code: "UNEXPECTED_SYSTEM_TRANSFER",
          reason: `Blocked unexpected SystemProgram.transferWithSeed instruction #${i}.`,
        };
      }
    }

    if (
      (programId === SPL_TOKEN_PROGRAM_ID ||
        programId === SPL_TOKEN_2022_PROGRAM_ID) &&
      data.length > 0 &&
      data[0] === SPL_TOKEN_IX_SET_AUTHORITY
    ) {
      const authorityIndices = accountIndices.slice(1);
      const involvesTakerOrUnresolved =
        authorityIndices.length === 0 ||
        authorityIndices.some((idx) => {
          const addr = staticAccounts[idx];
          return addr === undefined || addr === input.expectedTaker;
        });

      if (involvesTakerOrUnresolved) {
        return {
          ok: false,
          code: "UNEXPECTED_TOKEN_SET_AUTHORITY",
          reason: `Blocked unexpected SPL Token SetAuthority instruction #${i} involving taker.`,
        };
      }
    }
  }

  const hasAddressTableLookups =
    "addressTableLookups" in compiledMsg &&
    Array.isArray(compiledMsg.addressTableLookups) &&
    compiledMsg.addressTableLookups.length > 0;

  return {
    ok: true,
    summary: {
      version: compiledMsg.version,
      feePayer,
      numSignerAccounts: compiledMsg.header.numSignerAccounts,
      instructionCount: instructions.length,
      programIds,
      wireByteLength: wireBytes.length,
      hasAddressTableLookups,
    },
  };
}
