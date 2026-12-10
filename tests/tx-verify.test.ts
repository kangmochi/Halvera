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
import { describe, expect, it } from "vitest";
import {
  SPL_TOKEN_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  verifySwapTransaction,
} from "../src/lib/security/tx-verify";

const TAKER = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const ATTACKER = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr";
const JUPITER_V6_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
const MOCK_BLOCKHASH = "11111111111111111111111111111111";

function encodeSystemTransferData(lamports: bigint): Uint8Array {
  const bytes = new Uint8Array(12);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 2, true); // SystemProgram::Transfer
  view.setBigUint64(4, lamports, true);
  return bytes;
}

function encodeSystemAssignData(): Uint8Array {
  const bytes = new Uint8Array(36);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 1, true); // SystemProgram::Assign
  return bytes;
}

function buildWireTransaction(
  version: "legacy" | 0,
  feePayerAddr: string,
  instructions: readonly Instruction[]
): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let msg: any = createTransactionMessage({ version });
  msg = setTransactionMessageFeePayer(address(feePayerAddr), msg);
  msg = setTransactionMessageLifetimeUsingBlockhash(
    { blockhash: MOCK_BLOCKHASH as never, lastValidBlockHeight: 1_000_000n },
    msg
  );
  for (const ix of instructions) {
    msg = appendTransactionMessageInstruction(ix, msg);
  }
  const compiled = compileTransaction(msg);
  return String(getBase64EncodedWireTransaction(compiled));
}

function makeJupiterSwapIx(taker: string): Instruction {
  return {
    programAddress: address(JUPITER_V6_PROGRAM),
    accounts: [{ address: address(taker), role: AccountRole.WRITABLE_SIGNER }],
    data: new Uint8Array([0xe5, 0x17, 0xcb, 0x97, 0x7a, 0xe3, 0xad, 0x2a]),
  };
}

function makeComputeBudgetIx(): Instruction {
  return {
    programAddress: address(COMPUTE_BUDGET_PROGRAM),
    accounts: [],
    data: new Uint8Array([2, 0x40, 0x0d, 0x03, 0x00]),
  };
}

describe("verifySwapTransaction — Solana VersionedTransaction security verifier", () => {
  it("accepts a valid v0 Jupiter swap transaction with matching feePayer and bounded slippage", () => {
    const txBase64 = buildWireTransaction(0, TAKER, [
      makeComputeBudgetIx(),
      makeJupiterSwapIx(TAKER),
    ]);

    const res = verifySwapTransaction({
      transactionBase64: txBase64,
      expectedTaker: TAKER,
      slippageBps: 50,
      quotedSlippageBps: 50,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.summary.version).toBe(0);
      expect(res.summary.feePayer).toBe(TAKER);
      expect(res.summary.instructionCount).toBe(2);
      expect(res.summary.programIds).toEqual([
        COMPUTE_BUDGET_PROGRAM,
        JUPITER_V6_PROGRAM,
      ]);
    }
  });

  it("accepts a valid legacy transaction and taker self-transfer (WSOL funding)", () => {
    const selfTransferIx: Instruction = {
      programAddress: address(SYSTEM_PROGRAM_ID),
      accounts: [
        { address: address(TAKER), role: AccountRole.WRITABLE_SIGNER },
        { address: address(TAKER), role: AccountRole.WRITABLE },
      ],
      data: encodeSystemTransferData(500_000n),
    };

    const txBase64 = buildWireTransaction("legacy", TAKER, [
      selfTransferIx,
      makeJupiterSwapIx(TAKER),
    ]);

    const res = verifySwapTransaction({
      transactionBase64: txBase64,
      expectedTaker: TAKER,
      slippageBps: 100,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.summary.version).toBe("legacy");
    }
  });

  it("rejects a tampered transaction with feePayer !== taker", () => {
    const txBase64 = buildWireTransaction(0, ATTACKER, [
      makeJupiterSwapIx(ATTACKER),
    ]);

    const res = verifySwapTransaction({
      transactionBase64: txBase64,
      expectedTaker: TAKER,
      slippageBps: 50,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("FEE_PAYER_MISMATCH");
    }
  });

  it("rejects a tampered SOL drain transaction (unexpected third-party SystemProgram.transfer)", () => {
    const drainIx: Instruction = {
      programAddress: address(SYSTEM_PROGRAM_ID),
      accounts: [
        { address: address(TAKER), role: AccountRole.WRITABLE_SIGNER },
        { address: address(ATTACKER), role: AccountRole.WRITABLE },
      ],
      data: encodeSystemTransferData(2_000_000_000n), // 2 SOL drain!
    };

    const txBase64 = buildWireTransaction(0, TAKER, [
      makeJupiterSwapIx(TAKER),
      drainIx,
    ]);

    const res = verifySwapTransaction({
      transactionBase64: txBase64,
      expectedTaker: TAKER,
      slippageBps: 50,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("UNEXPECTED_SYSTEM_TRANSFER");
      expect(res.reason).toContain(ATTACKER);
    }
  });

  it("rejects an allowlisted recipient transfer if lamports exceed the strict tip ceiling", () => {
    const oversizedTipIx: Instruction = {
      programAddress: address(SYSTEM_PROGRAM_ID),
      accounts: [
        { address: address(TAKER), role: AccountRole.WRITABLE_SIGNER },
        { address: address(ATTACKER), role: AccountRole.WRITABLE },
      ],
      data: encodeSystemTransferData(500_000_000n), // 0.5 SOL > 0.01 SOL ceiling
    };

    const txBase64 = buildWireTransaction(0, TAKER, [
      makeJupiterSwapIx(TAKER),
      oversizedTipIx,
    ]);

    const res = verifySwapTransaction({
      transactionBase64: txBase64,
      expectedTaker: TAKER,
      slippageBps: 50,
      allowedSystemTransferRecipients: [ATTACKER],
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("UNEXPECTED_SYSTEM_TRANSFER");
    }
  });

  it("rejects dangerous SystemProgram.assign targeting taker", () => {
    const assignIx: Instruction = {
      programAddress: address(SYSTEM_PROGRAM_ID),
      accounts: [{ address: address(TAKER), role: AccountRole.WRITABLE_SIGNER }],
      data: encodeSystemAssignData(),
    };

    const txBase64 = buildWireTransaction(0, TAKER, [
      makeJupiterSwapIx(TAKER),
      assignIx,
    ]);

    const res = verifySwapTransaction({
      transactionBase64: txBase64,
      expectedTaker: TAKER,
      slippageBps: 50,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("DANGEROUS_ACCOUNT_ASSIGN");
    }
  });

  it("rejects unexpected SPL Token SetAuthority instruction involving taker", () => {
    const tokenAccount = "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump";
    const setAuthorityIx: Instruction = {
      programAddress: address(SPL_TOKEN_PROGRAM_ID),
      accounts: [
        { address: address(tokenAccount), role: AccountRole.WRITABLE },
        { address: address(TAKER), role: AccountRole.READONLY_SIGNER },
      ],
      data: new Uint8Array([6, 2, 1, ...new Array(32).fill(7)]),
    };

    const txBase64 = buildWireTransaction(0, TAKER, [
      makeJupiterSwapIx(TAKER),
      setAuthorityIx,
    ]);

    const res = verifySwapTransaction({
      transactionBase64: txBase64,
      expectedTaker: TAKER,
      slippageBps: 50,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("UNEXPECTED_TOKEN_SET_AUTHORITY");
    }
  });

  it("rejects out-of-bounds slippageBps, malformed base64, and garbage bytes", () => {
    const txBase64 = buildWireTransaction(0, TAKER, [makeJupiterSwapIx(TAKER)]);

    const highSlip = verifySwapTransaction({
      transactionBase64: txBase64,
      expectedTaker: TAKER,
      slippageBps: 750,
    });
    expect(highSlip.ok).toBe(false);
    if (!highSlip.ok) expect(highSlip.code).toBe("INVALID_SLIPPAGE_BPS");

    const quotedOver = verifySwapTransaction({
      transactionBase64: txBase64,
      expectedTaker: TAKER,
      slippageBps: 50,
      quotedSlippageBps: 900,
    });
    expect(quotedOver.ok).toBe(false);
    if (!quotedOver.ok) expect(quotedOver.code).toBe("INVALID_SLIPPAGE_BPS");

    const badB64 = verifySwapTransaction({
      transactionBase64: "not-valid-base64!!!",
      expectedTaker: TAKER,
      slippageBps: 50,
    });
    expect(badB64.ok).toBe(false);
    if (!badB64.ok) expect(badB64.code).toBe("INVALID_BASE64_TRANSACTION");

    const garbage = verifySwapTransaction({
      transactionBase64: "AAAA",
      expectedTaker: TAKER,
      slippageBps: 50,
    });
    expect(garbage.ok).toBe(false);
  });
});
