import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import {
  AccountRole,
  address,
  appendTransactionMessageInstruction,
  compileTransaction,
  createTransactionMessage,
  getAddressDecoder,
  getBase64Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
  getTransactionEncoder,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Instruction,
} from "@solana/kit";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getQuoteCurve } from "../src/app/api/quote-curve/route";
import { POST as postSwapExecute } from "../src/app/api/swap/execute/route";
import { POST as postSwapOrder } from "../src/app/api/swap/order/route";
import { JupiterApiError, JupiterClient } from "../src/lib/jupiter";
import { HALVERA_DISCLAIMER, USDC_MINT } from "../src/lib/presets";
import {
  computeTransactionBinding,
  resetOrderTokenReplayCache,
  signOrderToken,
  verifyAndConsumeOrderToken,
  verifyEd25519Signature,
  verifyOrderTransactionBinding,
} from "../src/lib/security/order-token";
import {
  quoteCurveRateLimiter,
  swapExecuteRateLimiter,
  swapOrderRateLimiter,
} from "../src/lib/security/rate-limit";
import {
  JITO_MAX_TIP_LAMPORTS,
  JITO_TIP_ACCOUNTS,
  JUPITER_ORDER_ENGINE_PROGRAM_ID,
  LIGHTHOUSE_PROGRAM_ID,
  SPL_TOKEN_2022_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  verifySignedSwapTransaction,
  verifySwapTransaction,
} from "../src/lib/security/tx-verify";
import { auditResponseCache } from "../src/lib/services/audit-service";
import { quoteCurveCache } from "../src/lib/services/quote-service";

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

function makeRealEd25519Signer(): {
  address: string;
  signTxBase64: (unsignedB64: string) => string;
} {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spkiDer = publicKey.export({ format: "der", type: "spki" });
  const rawPubkey32 = new Uint8Array(spkiDer.subarray(spkiDer.length - 32));
  const signerAddress = String(getAddressDecoder().decode(rawPubkey32));
  return {
    address: signerAddress,
    signTxBase64: (unsignedB64: string) => {
      const decoded = getTransactionDecoder().decode(
        getBase64Encoder().encode(unsignedB64)
      );
      const sig = new Uint8Array(
        cryptoSign(null, Buffer.from(decoded.messageBytes), privateKey)
      );
      const signedWire = getTransactionEncoder().encode({
        ...decoded,
        signatures: {
          ...decoded.signatures,
          [address(signerAddress)]: sig,
        } as typeof decoded.signatures,
      });
      return String(getBase64Decoder().decode(signedWire));
    },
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

  it("blocks unverified custom top-level programIds (CPI drain vector) and 0-router transactions", () => {
    const rogueProgram = "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump";
    const rogueIx: Instruction = {
      programAddress: address(rogueProgram),
      accounts: [{ address: address(TAKER), role: AccountRole.WRITABLE_SIGNER }],
      data: new Uint8Array([1, 2, 3, 4]),
    };

    const rogueTx = buildWireTransaction(0, TAKER, [
      makeJupiterSwapIx(TAKER),
      rogueIx,
    ]);
    const rogueRes = verifySwapTransaction({
      transactionBase64: rogueTx,
      expectedTaker: TAKER,
      slippageBps: 50,
    });
    expect(rogueRes.ok).toBe(false);
    if (!rogueRes.ok) expect(rogueRes.code).toBe("UNEXPECTED_PROGRAM_ID");

    const noRouterTx = buildWireTransaction(0, TAKER, [makeComputeBudgetIx()]);
    const noRouterRes = verifySwapTransaction({
      transactionBase64: noRouterTx,
      expectedTaker: TAKER,
      slippageBps: 50,
    });
    expect(noRouterRes.ok).toBe(false);
    if (!noRouterRes.ok) {
      expect(noRouterRes.code).toBe("MISSING_SWAP_ROUTER_INSTRUCTION");
    }

    // Evaluation-order check: a 1-ix malicious SystemProgram.transfer without a router
    // still reports UNEXPECTED_SYSTEM_TRANSFER rather than MISSING_SWAP_ROUTER_INSTRUCTION
    const drainOnlyTx = buildWireTransaction(0, TAKER, [
      {
        programAddress: address(SYSTEM_PROGRAM_ID),
        accounts: [
          { address: address(TAKER), role: AccountRole.WRITABLE_SIGNER },
          { address: address(ATTACKER), role: AccountRole.WRITABLE },
        ],
        data: encodeSystemTransferData(1_000_000_000n),
      },
    ]);
    const drainOnlyRes = verifySwapTransaction({
      transactionBase64: drainOnlyTx,
      expectedTaker: TAKER,
      slippageBps: 50,
    });
    expect(drainOnlyRes.ok).toBe(false);
    if (!drainOnlyRes.ok) {
      expect(drainOnlyRes.code).toBe("UNEXPECTED_SYSTEM_TRANSFER");
    }
  });

  it("allows Phantom/Backpack Lighthouse guard instructions alongside Jupiter V6", () => {
    const lighthouseIx: Instruction = {
      programAddress: address(LIGHTHOUSE_PROGRAM_ID),
      accounts: [{ address: address(TAKER), role: AccountRole.READONLY }],
      data: new Uint8Array([1, 0, 0, 0]),
    };
    const tx = buildWireTransaction(0, TAKER, [
      makeComputeBudgetIx(),
      makeJupiterSwapIx(TAKER),
      lighthouseIx,
    ]);
    const res = verifySwapTransaction({
      transactionBase64: tx,
      expectedTaker: TAKER,
      slippageBps: 50,
    });
    expect(res.ok).toBe(true);
  });

  it("blocks SystemProgram CreateAccount, CreateAccountWithSeed, AdvanceNonce, WithdrawNonce, AssignWithSeed (base=taker), and cumulative multi-tip split", () => {
    const makeSysIx = (disc: number, accounts: Instruction["accounts"], len = 12): Instruction => {
      const data = new Uint8Array(len);
      new DataView(data.buffer).setUint32(0, disc, true);
      return {
        programAddress: address(SYSTEM_PROGRAM_ID),
        accounts,
        data,
      };
    };

    const seededAccount = "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump";
    const cases: Array<{ ix: Instruction; expectedCode: string }> = [
      {
        ix: makeSysIx(
          0,
          [
            { address: address(TAKER), role: AccountRole.WRITABLE_SIGNER },
            { address: address(ATTACKER), role: AccountRole.WRITABLE_SIGNER },
          ],
          52
        ),
        expectedCode: "UNEXPECTED_SYSTEM_TRANSFER",
      },
      {
        ix: makeSysIx(
          3,
          [
            { address: address(TAKER), role: AccountRole.WRITABLE_SIGNER },
            { address: address(seededAccount), role: AccountRole.WRITABLE },
            { address: address(TAKER), role: AccountRole.READONLY_SIGNER },
          ],
          52
        ),
        expectedCode: "UNEXPECTED_SYSTEM_TRANSFER",
      },
      {
        ix: makeSysIx(
          4,
          [{ address: address(seededAccount), role: AccountRole.WRITABLE }],
          4
        ),
        expectedCode: "DANGEROUS_SYSTEM_INSTRUCTION",
      },
      {
        ix: makeSysIx(
          5,
          [
            { address: address(seededAccount), role: AccountRole.WRITABLE },
            { address: address(ATTACKER), role: AccountRole.WRITABLE },
          ],
          12
        ),
        expectedCode: "UNEXPECTED_SYSTEM_TRANSFER",
      },
      {
        // AssignWithSeed: seededAccount at index 0, base signer (TAKER) at index 1
        ix: makeSysIx(
          10,
          [
            { address: address(seededAccount), role: AccountRole.WRITABLE },
            { address: address(TAKER), role: AccountRole.READONLY_SIGNER },
          ],
          40
        ),
        expectedCode: "DANGEROUS_ACCOUNT_ASSIGN",
      },
    ];

    for (const c of cases) {
      const tx = buildWireTransaction(0, TAKER, [makeJupiterSwapIx(TAKER), c.ix]);
      const res = verifySwapTransaction({
        transactionBase64: tx,
        expectedTaker: TAKER,
        slippageBps: 50,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe(c.expectedCode);
    }

    // Multi-tip split exceeding cumulative cap (2 * 1_500_000n > 2_000_000n)
    const jitoTip = JITO_TIP_ACCOUNTS[0]!;
    const tipIx: Instruction = {
      programAddress: address(SYSTEM_PROGRAM_ID),
      accounts: [
        { address: address(TAKER), role: AccountRole.WRITABLE_SIGNER },
        { address: address(jitoTip), role: AccountRole.WRITABLE },
      ],
      data: encodeSystemTransferData(1_500_000n),
    };
    const splitTipTx = buildWireTransaction(0, TAKER, [
      makeJupiterSwapIx(TAKER),
      tipIx,
      tipIx,
    ]);
    const splitRes = verifySwapTransaction({
      transactionBase64: splitTipTx,
      expectedTaker: TAKER,
      slippageBps: 50,
      allowedSystemTransferRecipients: JITO_TIP_ACCOUNTS,
      maxAllowedTipLamports: JITO_MAX_TIP_LAMPORTS,
    });
    expect(splitRes.ok).toBe(false);
    if (!splitRes.ok) expect(splitRes.code).toBe("UNEXPECTED_SYSTEM_TRANSFER");

    // Single official Jito tip within ceiling passes
    const validTipTx = buildWireTransaction(0, TAKER, [
      makeJupiterSwapIx(TAKER),
      tipIx,
    ]);
    expect(
      verifySwapTransaction({
        transactionBase64: validTipTx,
        expectedTaker: TAKER,
        slippageBps: 50,
        allowedSystemTransferRecipients: JITO_TIP_ACCOUNTS,
        maxAllowedTipLamports: JITO_MAX_TIP_LAMPORTS,
      }).ok
    ).toBe(true);
  });

  it("blocks top-level SPL Token & Token-2022 Transfer/Approve/CloseAccount(third-party) while allowing CloseAccount back to taker", () => {
    const tokenAccount = "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump";
    const destAccount = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

    for (const [program, disc] of [
      [SPL_TOKEN_PROGRAM_ID, 3], // Transfer
      [SPL_TOKEN_PROGRAM_ID, 4], // Approve
      [SPL_TOKEN_PROGRAM_ID, 8], // Burn
      [SPL_TOKEN_2022_PROGRAM_ID, 12], // TransferChecked
      [SPL_TOKEN_2022_PROGRAM_ID, 13], // ApproveChecked
      [SPL_TOKEN_2022_PROGRAM_ID, 28], // Token-2022 CpiGuard extension
    ] as const) {
      const ix: Instruction = {
        programAddress: address(program),
        accounts: [
          { address: address(tokenAccount), role: AccountRole.WRITABLE },
          { address: address(destAccount), role: AccountRole.WRITABLE },
          { address: address(TAKER), role: AccountRole.READONLY_SIGNER },
        ],
        data: new Uint8Array([disc, 1, 0, 0, 0, 0, 0, 0, 0]),
      };
      const tx = buildWireTransaction(0, TAKER, [makeJupiterSwapIx(TAKER), ix]);
      const res = verifySwapTransaction({
        transactionBase64: tx,
        expectedTaker: TAKER,
        slippageBps: 50,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("UNEXPECTED_TOKEN_INSTRUCTION");
    }

    // CloseAccount sending rent to ATTACKER is blocked
    const badCloseTx = buildWireTransaction(0, TAKER, [
      makeJupiterSwapIx(TAKER),
      {
        programAddress: address(SPL_TOKEN_PROGRAM_ID),
        accounts: [
          { address: address(tokenAccount), role: AccountRole.WRITABLE },
          { address: address(ATTACKER), role: AccountRole.WRITABLE },
          { address: address(TAKER), role: AccountRole.READONLY_SIGNER },
        ],
        data: new Uint8Array([9]),
      },
    ]);
    const badCloseRes = verifySwapTransaction({
      transactionBase64: badCloseTx,
      expectedTaker: TAKER,
      slippageBps: 50,
    });
    expect(badCloseRes.ok).toBe(false);
    if (!badCloseRes.ok) expect(badCloseRes.code).toBe("UNEXPECTED_TOKEN_CLOSE_ACCOUNT");

    // CloseAccount returning WSOL rent back to TAKER is allowed
    const safeCloseTx = buildWireTransaction(0, TAKER, [
      makeJupiterSwapIx(TAKER),
      {
        programAddress: address(SPL_TOKEN_PROGRAM_ID),
        accounts: [
          { address: address(tokenAccount), role: AccountRole.WRITABLE },
          { address: address(TAKER), role: AccountRole.WRITABLE },
          { address: address(TAKER), role: AccountRole.READONLY_SIGNER },
        ],
        data: new Uint8Array([9]),
      },
    ]);
    expect(
      verifySwapTransaction({
        transactionBase64: safeCloseTx,
        expectedTaker: TAKER,
        slippageBps: 50,
      }).ok
    ).toBe(true);
  });

  it("blocks excessive ComputeBudget priority fees, quotedSlippageBps > slippageBps, and trailing wire bytes", () => {
    const cuLimitData = new Uint8Array(5);
    cuLimitData[0] = 2;
    new DataView(cuLimitData.buffer).setUint32(1, 1_400_000, true);

    const cuPriceData = new Uint8Array(9);
    cuPriceData[0] = 3;
    new DataView(cuPriceData.buffer).setBigUint64(1, 100_000_000n, true); // 0.14 SOL priority fee!

    const feeBurnTx = buildWireTransaction(0, TAKER, [
      { programAddress: address(COMPUTE_BUDGET_PROGRAM), accounts: [], data: cuLimitData },
      { programAddress: address(COMPUTE_BUDGET_PROGRAM), accounts: [], data: cuPriceData },
      makeJupiterSwapIx(TAKER),
    ]);
    const feeBurnRes = verifySwapTransaction({
      transactionBase64: feeBurnTx,
      expectedTaker: TAKER,
      slippageBps: 50,
    });
    expect(feeBurnRes.ok).toBe(false);
    if (!feeBurnRes.ok) expect(feeBurnRes.code).toBe("EXCESSIVE_PRIORITY_FEE");

    // quotedSlippageBps > requested slippageBps (even if <= 500) must fail
    const cleanTx = buildWireTransaction(0, TAKER, [makeJupiterSwapIx(TAKER)]);
    const overQuoted = verifySwapTransaction({
      transactionBase64: cleanTx,
      expectedTaker: TAKER,
      slippageBps: 25,
      quotedSlippageBps: 200,
    });
    expect(overQuoted.ok).toBe(false);
    if (!overQuoted.ok) expect(overQuoted.code).toBe("INVALID_SLIPPAGE_BPS");

    // Trailing unparsed bytes on wire transaction must fail
    const raw = Uint8Array.from(getBase64Encoder().encode(cleanTx));
    const padded = new Uint8Array(raw.length + 4);
    padded.set(raw);
    padded.set([0xde, 0xad, 0xbe, 0xef], raw.length);
    const paddedB64 = String(getBase64Decoder().decode(padded));
    const trailingRes = verifySwapTransaction({
      transactionBase64: paddedB64,
      expectedTaker: TAKER,
      slippageBps: 50,
    });
    expect(trailingRes.ok).toBe(false);
    if (!trailingRes.ok) expect(trailingRes.code).toBe("TRANSACTION_DECODE_FAILED");
  });

  it("supports verified gasless JupiterZ RFQ transactions (relayer feePayer + taker co-signer) and rejects non-signer taker", () => {
    const relayer = ATTACKER;
    const jupZFillIx: Instruction = {
      programAddress: address(JUPITER_ORDER_ENGINE_PROGRAM_ID),
      accounts: [
        { address: address(relayer), role: AccountRole.WRITABLE_SIGNER },
        { address: address(TAKER), role: AccountRole.WRITABLE_SIGNER },
      ],
      data: new Uint8Array([1, 2, 3, 4]),
    };

    const gaslessTx = buildWireTransaction(0, relayer, [jupZFillIx]);

    // Default strict mode rejects relayer !== taker
    expect(
      verifySwapTransaction({
        transactionBase64: gaslessTx,
        expectedTaker: TAKER,
        slippageBps: 50,
      }).ok
    ).toBe(false);

    // Explicit gasless mode with matching signatureFeePayer & taker co-signer passes
    const gaslessOk = verifySwapTransaction({
      transactionBase64: gaslessTx,
      expectedTaker: TAKER,
      slippageBps: 50,
      allowGasless: true,
      expectedFeePayer: relayer,
    });
    expect(gaslessOk.ok).toBe(true);
    if (gaslessOk.ok) {
      expect(gaslessOk.summary.feePayer).toBe(relayer);
      expect(gaslessOk.summary.numSignerAccounts).toBe(2);
    }

    // Gasless tx where expectedTaker is NOT a signer is rejected
    const missingTakerTx = buildWireTransaction(0, relayer, [
      {
        programAddress: address(JUPITER_ORDER_ENGINE_PROGRAM_ID),
        accounts: [{ address: address(relayer), role: AccountRole.WRITABLE_SIGNER }],
        data: new Uint8Array([1, 2, 3, 4]),
      },
    ]);
    const missingTakerRes = verifySwapTransaction({
      transactionBase64: missingTakerTx,
      expectedTaker: TAKER,
      slippageBps: 50,
      allowGasless: true,
      expectedFeePayer: relayer,
    });
    expect(missingTakerRes.ok).toBe(false);
    if (!missingTakerRes.ok) expect(missingTakerRes.code).toBe("TAKER_NOT_A_SIGNER");
  });

  it("verifySignedSwapTransaction rejects unsigned transactions and accepts validly signed transactions", () => {
    const unsignedB64 = buildWireTransaction(0, TAKER, [makeJupiterSwapIx(TAKER)]);
    const unsignedRes = verifySignedSwapTransaction({
      signedTransactionBase64: unsignedB64,
    });
    expect(unsignedRes.ok).toBe(false);
    if (!unsignedRes.ok) expect(unsignedRes.code).toBe("MISSING_SIGNATURE");

    // Populate a non-zero 64-byte signature for TAKER
    const decoded = getTransactionDecoder().decode(
      getBase64Encoder().encode(unsignedB64)
    );
    const fakeSig = new Uint8Array(64).fill(7);
    const signedWire = getTransactionEncoder().encode({
      ...decoded,
      signatures: {
        ...decoded.signatures,
        [address(TAKER)]: fakeSig,
      } as typeof decoded.signatures,
    });
    const signedB64 = String(getBase64Decoder().decode(signedWire));
    const signedRes = verifySignedSwapTransaction({
      signedTransactionBase64: signedB64,
    });
    expect(signedRes.ok).toBe(true);
  });
});

describe("Swap Routes & JupiterClient Hardening Regressions", () => {
  beforeEach(() => {
    swapOrderRateLimiter.reset();
    swapExecuteRateLimiter.reset();
    auditResponseCache.clear();
    quoteCurveCache.clear();
    resetOrderTokenReplayCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rejects USDC self-swap (400) and >4KB bodies (413) on /api/swap/order with 0 upstream calls", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const selfSwapRes = await postSwapOrder(
      new NextRequest("http://localhost:3000/api/swap/order", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "198.51.100.81",
        },
        body: JSON.stringify({
          mint: USDC_MINT,
          taker: TAKER,
          sizeUsd: 10,
          delaySec: 15,
          horizon: "1h",
          slippageBps: 50,
        }),
      })
    );
    expect(selfSwapRes.status).toBe(400);

    const hugeRes = await postSwapOrder(
      new NextRequest("http://localhost:3000/api/swap/order", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "198.51.100.82",
        },
        body: JSON.stringify({ pad: "a".repeat(5_000) }),
      })
    );
    expect(hugeRes.status).toBe(413);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it("rejects unsigned tx (422, 0 upstream calls) and turns HTTP 200 status=Failed into 422 on /api/swap/execute", async () => {
    const signer = makeRealEd25519Signer();
    const unsignedB64 = buildWireTransaction(0, signer.address, [
      makeJupiterSwapIx(signer.address),
    ]);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    process.env.JUPITER_API_KEY = process.env.JUPITER_API_KEY || "test-key";
    const unsignedOrderToken = signOrderToken({
      requestId: "req-unsigned-1",
      taker: signer.address,
    });
    const unsignedRes = await postSwapExecute(
      new NextRequest("http://localhost:3000/api/swap/execute", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "198.51.100.83",
        },
        body: JSON.stringify({
          requestId: "req-unsigned-1",
          signedTransaction: unsignedB64,
          orderToken: unsignedOrderToken,
        }),
      })
    );
    expect(unsignedRes.status).toBe(422);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // Validly Ed25519-signed tx where Jupiter returns HTTP 200 { status: "Failed", error: "Slippage" }
    const signedB64 = signer.signTxBase64(unsignedB64);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            status: "Failed",
            signature: "5".repeat(88),
            error: "SlippageToleranceExceeded",
            code: 6001,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );

    const binding = computeTransactionBinding(unsignedB64);
    const failedOrderToken = signOrderToken({
      requestId: "req-failed-1",
      taker: signer.address,
      messageHash: binding?.messageHash,
      coreIxHash: binding?.coreIxHash,
    });
    const failedRes = await postSwapExecute(
      new NextRequest("http://localhost:3000/api/swap/execute", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "198.51.100.84",
        },
        body: JSON.stringify({
          requestId: "req-failed-1",
          signedTransaction: signedB64,
          orderToken: failedOrderToken,
        }),
      })
    );
    expect(failedRes.status).toBe(422);
    const failedBody = (await failedRes.json()) as { code: string; solscanUrl: string | null };
    expect(failedBody.code).toBe("SWAP_EXECUTION_FAILED");
    expect(failedBody.solscanUrl).toBe(`https://solscan.io/tx/${"5".repeat(88)}`);
  });

  it("enforces stateless HMAC orderToken binding, expiry, single-use replay, and 403 forged rejection", async () => {
    process.env.JUPITER_API_KEY = process.env.JUPITER_API_KEY || "test-key";
    const token = signOrderToken({ requestId: "req-hmac-1", taker: TAKER });
    expect(token).toMatch(/^[A-Za-z0-9_.-]{16,512}$/);

    // Wrong requestId -> INVALID_ORDER_TOKEN
    const wrongReq = verifyAndConsumeOrderToken(token, "req-other");
    expect(wrongReq.ok).toBe(false);
    if (!wrongReq.ok) expect(wrongReq.code).toBe("INVALID_ORDER_TOKEN");

    // Tampered token -> INVALID_ORDER_TOKEN
    const tampered = `${token.slice(0, -2)}AA`;
    const tamperedRes = verifyAndConsumeOrderToken(tampered, "req-hmac-1");
    expect(tamperedRes.ok).toBe(false);
    if (!tamperedRes.ok) expect(tamperedRes.code).toBe("INVALID_ORDER_TOKEN");

    // First valid verify consumes token
    const first = verifyAndConsumeOrderToken(token, "req-hmac-1");
    expect(first).toMatchObject({ ok: true, taker: TAKER });

    // Second verify -> ORDER_TOKEN_REPLAYED
    const replay = verifyAndConsumeOrderToken(token, "req-hmac-1");
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(replay.code).toBe("ORDER_TOKEN_REPLAYED");

    // Expired token -> ORDER_TOKEN_EXPIRED
    const expiredToken = signOrderToken({
      requestId: "req-expired-1",
      taker: TAKER,
      ttlMs: -10,
    });
    const expiredRes = verifyAndConsumeOrderToken(expiredToken, "req-expired-1");
    expect(expiredRes.ok).toBe(false);
    if (!expiredRes.ok) expect(expiredRes.code).toBe("ORDER_TOKEN_EXPIRED");

    // Forged token on /api/swap/execute returns 403 with 0 upstream calls
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const unsignedB64 = buildWireTransaction(0, TAKER, [makeJupiterSwapIx(TAKER)]);
    const forgedRes = await postSwapExecute(
      new NextRequest("http://localhost:3000/api/swap/execute", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "198.51.100.85",
        },
        body: JSON.stringify({
          requestId: "req-forged-1",
          signedTransaction: unsignedB64,
          orderToken: "forgedPayloadValue.forgedSignatureValue1234567890123456789",
        }),
      })
    );
    expect(forgedRes.status).toBe(403);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // Signed by ATTACKER (real Ed25519) instead of the bound TAKER -> 422 MISSING_SIGNATURE (0 upstream calls)
    const attackerSigner = makeRealEd25519Signer();
    const attackerUnsignedB64 = buildWireTransaction(0, attackerSigner.address, [
      makeJupiterSwapIx(attackerSigner.address),
    ]);
    const attackerSignedB64 = attackerSigner.signTxBase64(attackerUnsignedB64);
    const boundToTakerToken = signOrderToken({
      requestId: "req-taker-mismatch-1",
      taker: TAKER,
    });
    const mismatchRes = await postSwapExecute(
      new NextRequest("http://localhost:3000/api/swap/execute", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "198.51.100.86",
        },
        body: JSON.stringify({
          requestId: "req-taker-mismatch-1",
          signedTransaction: attackerSignedB64,
          orderToken: boundToTakerToken,
        }),
      })
    );
    expect(mismatchRes.status).toBe(422);
    const mismatchBody = (await mismatchRes.json()) as {
      code: string;
      verificationCode?: string;
    };
    expect(mismatchBody.verificationCode).toBe("MISSING_SIGNATURE");
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it("Stage 4 (R-C1, R-C2, R-M1, R-M8): rejects fake Ed25519 sigs & substituted txs, keeps Phantom Lighthouse compatible, and does not burn token on 422", async () => {
    process.env.JUPITER_API_KEY = process.env.JUPITER_API_KEY || "test-key";
    const signer = makeRealEd25519Signer();
    const approvedUnsigned = buildWireTransaction(0, signer.address, [
      makeComputeBudgetIx(),
      makeJupiterSwapIx(signer.address),
    ]);
    const binding = computeTransactionBinding(approvedUnsigned);
    expect(binding).not.toBeNull();

    // 1. Fake 64-byte non-zero signature (fill(7)) is rejected cryptographically (R-C2)
    const decoded = getTransactionDecoder().decode(
      getBase64Encoder().encode(approvedUnsigned)
    );
    const fakeSigWire = getTransactionEncoder().encode({
      ...decoded,
      signatures: {
        ...decoded.signatures,
        [address(signer.address)]: new Uint8Array(64).fill(7),
      } as typeof decoded.signatures,
    });
    const fakeSignedB64 = String(getBase64Decoder().decode(fakeSigWire));
    const fakeVerify = verifySignedSwapTransaction({
      signedTransactionBase64: fakeSignedB64,
      expectedTaker: signer.address,
      verifySignature: verifyEd25519Signature,
    });
    expect(fakeVerify.ok).toBe(false);
    if (!fakeVerify.ok) expect(fakeVerify.code).toBe("INVALID_SIGNATURE");

    // 2. Verify-before-consume (R-M1): submitting fake sig (422) must NOT burn orderToken!
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          status: "Success",
          signature: "5".repeat(88),
          slot: 12345,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchSpy);

    const token = signOrderToken({
      requestId: "req-stage4-1",
      taker: signer.address,
      feePayer: signer.address,
      gasless: false,
      slippageBps: 50,
      messageHash: binding!.messageHash,
      coreIxHash: binding!.coreIxHash,
    });

    const badSigRes = await postSwapExecute(
      new NextRequest("http://localhost:3000/api/swap/execute", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "198.51.100.91" },
        body: JSON.stringify({
          requestId: "req-stage4-1",
          signedTransaction: fakeSignedB64,
          orderToken: token,
        }),
      })
    );
    expect(badSigRes.status).toBe(422);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // 3. Substituted different transaction with real Ed25519 signature -> 422 ORDER_TRANSACTION_MISMATCH (R-C1)
    const differentSwapIx: Instruction = {
      programAddress: address(JUPITER_V6_PROGRAM),
      accounts: [{ address: address(signer.address), role: AccountRole.WRITABLE_SIGNER }],
      data: new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]),
    };
    const swappedUnsigned = buildWireTransaction(0, signer.address, [differentSwapIx]);
    const swappedSigned = signer.signTxBase64(swappedUnsigned);
    const swappedRes = await postSwapExecute(
      new NextRequest("http://localhost:3000/api/swap/execute", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "198.51.100.92" },
        body: JSON.stringify({
          requestId: "req-stage4-1",
          signedTransaction: swappedSigned,
          orderToken: token,
        }),
      })
    );
    expect(swappedRes.status).toBe(422);
    expect(((await swappedRes.json()) as { verificationCode?: string }).verificationCode).toBe(
      "ORDER_TRANSACTION_MISMATCH"
    );
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // 4. Same token STILL valid after two 422 rejections, and accepts Phantom Lighthouse guard + extra static/ALT accounts appended!
    const lighthouseIx: Instruction = {
      programAddress: address(LIGHTHOUSE_PROGRAM_ID),
      accounts: [
        { address: address(signer.address), role: AccountRole.READONLY },
        { address: address(ATTACKER), role: AccountRole.READONLY },
      ],
      data: new Uint8Array([1, 0, 0, 0]),
    };
    const phantomUnsigned = buildWireTransaction(0, signer.address, [
      makeComputeBudgetIx(),
      makeJupiterSwapIx(signer.address),
      lighthouseIx,
    ]);
    const phantomSigned = signer.signTxBase64(phantomUnsigned);
    const okRes = await postSwapExecute(
      new NextRequest("http://localhost:3000/api/swap/execute", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "198.51.100.93" },
        body: JSON.stringify({
          requestId: "req-stage4-1",
          signedTransaction: phantomSigned,
          orderToken: token,
        }),
      })
    );
    expect(okRes.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 5. Replay after successful relay -> 403 ORDER_TOKEN_REPLAYED
    const replayRes = await postSwapExecute(
      new NextRequest("http://localhost:3000/api/swap/execute", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "198.51.100.94" },
        body: JSON.stringify({
          requestId: "req-stage4-1",
          signedTransaction: phantomSigned,
          orderToken: token,
        }),
      })
    );
    expect(replayRes.status).toBe(403);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 6. Stage 5: header/privilege escalation (READONLY -> WRITABLE on core account) changes coreIxHash!
    const readonlyExtra = ATTACKER;
    const baseWithReadonly = buildWireTransaction(0, signer.address, [
      {
        programAddress: address(JUPITER_V6_PROGRAM),
        accounts: [
          { address: address(signer.address), role: AccountRole.WRITABLE_SIGNER },
          { address: address(readonlyExtra), role: AccountRole.READONLY },
        ],
        data: new Uint8Array([0xe5, 0x17, 0xcb, 0x97, 0x7a, 0xe3, 0xad, 0x2a]),
      },
    ]);
    const escalatedWritable = buildWireTransaction(0, signer.address, [
      {
        programAddress: address(JUPITER_V6_PROGRAM),
        accounts: [
          { address: address(signer.address), role: AccountRole.WRITABLE_SIGNER },
          { address: address(readonlyExtra), role: AccountRole.WRITABLE },
        ],
        data: new Uint8Array([0xe5, 0x17, 0xcb, 0x97, 0x7a, 0xe3, 0xad, 0x2a]),
      },
    ]);
    const bindBase = computeTransactionBinding(baseWithReadonly);
    const bindEscalated = computeTransactionBinding(escalatedWritable);
    expect(bindBase?.coreIxHash).not.toBe(bindEscalated?.coreIxHash);

    // 7. Stage 5: non-gasless 2-signer transaction missing 2nd signer is rejected with MISSING_SIGNATURE
    const secondSigner = makeRealEd25519Signer();
    const twoSignerUnsigned = buildWireTransaction(0, signer.address, [
      {
        programAddress: address(JUPITER_V6_PROGRAM),
        accounts: [
          { address: address(signer.address), role: AccountRole.WRITABLE_SIGNER },
          { address: address(secondSigner.address), role: AccountRole.READONLY_SIGNER },
        ],
        data: new Uint8Array([0xe5, 0x17, 0xcb, 0x97, 0x7a, 0xe3, 0xad, 0x2a]),
      },
    ]);
    const partiallySigned = signer.signTxBase64(twoSignerUnsigned);
    const partialRes = verifySignedSwapTransaction({
      signedTransactionBase64: partiallySigned,
      expectedTaker: signer.address,
      expectedFeePayer: signer.address,
      allowGasless: false,
      verifySignature: verifyEd25519Signature,
    });
    expect(partialRes.ok).toBe(false);
    if (!partialRes.ok) expect(partialRes.code).toBe("MISSING_SIGNATURE");
  });

  it("GAP-2: blocks live >15% priceImpactPct or >5% outAmount drift (409 QUOTE_DRIFT_EXCEEDED) and mints valid orderToken on clean 200 order", async () => {
    const MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
    const emptyBuckets = [0, 5, 15, 60, 300].map((delaySec) => ({
      delaySec: delaySec as 0 | 5 | 15 | 60 | 300,
      medianReturn: 0.06,
      winRate: 0.8,
      sampleSize: 5,
      lowSample: false,
      tickFillCount: 5,
      fallbackFillCount: 0,
      openEventCount: 0,
    }));
    const makeCurve = (horizon: "15m" | "1h" | "4h") => ({
      horizon,
      buckets: emptyBuckets,
      events: [],
      totalQualifyingEvents: 5,
      realizedEventCount: 5,
      openEventCount: 0,
      fallbackFillCount: 0,
      lowSample: false,
    });
    const curves = {
      "15m": makeCurve("15m"),
      "1h": makeCurve("1h"),
      "4h": makeCurve("4h"),
    } as const;

    auditResponseCache.set(
      `audit:${MINT}`,
      {
        mint: MINT,
        horizon: "1h",
        token: {
          address: MINT,
          name: "dogwifhat",
          symbol: "WIF",
          decimals: 6,
          imageUrl: null,
          gtScore: 80,
          gtScoreDetails: null,
          mintAuthorityActive: false,
          freezeAuthorityActive: false,
          mintAuthorityRaw: "no",
          freezeAuthorityRaw: "no",
          holderCount: 100_000,
        },
        primaryPool: null,
        ohlcvBackdrop: [],
        anchorMode: "top_traders_30d",
        anchorModeNote: null,
        traderAudit: {
          totalTopTradersScanned: 10,
          excludedBotCount: 2,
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
          top10HolderPct: 20,
          gtScore: 80,
        },
        liquidityEvents: {
          supported: false,
          events: [],
          totalRemovedUsd: 0,
          note: null,
        },
        topHolders: { holders: [], top10Percentage: 20, lastUpdatedAt: null },
        activeCurve: curves["1h"],
        curvesByHorizon: curves,
        attribution: {
          text: "Data by Coingecko API",
          url: "https://www.coingecko.com/en/api",
          disclaimer: HALVERA_DISCLAIMER,
        },
        meta: {
          coingeckoCalls: 0,
          cached: true,
          coalesced: false,
          durationMs: 1,
          generatedAt: new Date().toISOString(),
        },
      },
      60_000,
      60_000
    );

    quoteCurveCache.set(
      `quote:${MINT}:500:50`,
      {
        mint: MINT,
        quoteMint: USDC_MINT,
        userSizeUsd: 500,
        slippageBps: 50,
        ladder: [
          {
            sizeUsd: 250,
            routable: true,
            rtCost: 0.005,
            outAmountToken: "500000000",
          },
          {
            sizeUsd: 500,
            routable: true,
            rtCost: 0.01,
            outAmountToken: "1000000000",
          },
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
      },
      30_000,
      30_000
    );

    process.env.JUPITER_API_KEY = process.env.JUPITER_API_KEY || "test-key";
    const cleanTxB64 = buildWireTransaction(0, TAKER, [
      makeComputeBudgetIx(),
      makeJupiterSwapIx(TAKER),
    ]);

    const makeOrderReq = (ip: string) =>
      new NextRequest("http://localhost:3000/api/swap/order", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": ip,
        },
        body: JSON.stringify({
          mint: MINT,
          taker: TAKER,
          sizeUsd: 500,
          delaySec: 15,
          horizon: "1h",
          slippageBps: 50,
        }),
      });

    // Case A: live |priceImpactPct| = 0.22 (> 15%) -> 409 QUOTE_DRIFT_EXCEEDED
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            requestId: "req-drift-impact",
            inputMint: USDC_MINT,
            outputMint: MINT,
            inAmount: "500000000",
            outAmount: "990000000",
            otherAmountThreshold: "985050000",
            slippageBps: 50,
            priceImpactPct: "-0.22",
            routePlan: [],
            transaction: cleanTxB64,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );
    const impactRes = await postSwapOrder(makeOrderReq("198.51.100.87"));
    expect(impactRes.status).toBe(409);
    expect(((await impactRes.json()) as { code: string }).code).toBe(
      "QUOTE_DRIFT_EXCEEDED"
    );

    // Case B: live outAmount drifted >5% worse than gated ladder (940M vs 1000M) -> 409 QUOTE_DRIFT_EXCEEDED
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            requestId: "req-drift-out",
            inputMint: USDC_MINT,
            outputMint: MINT,
            inAmount: "500000000",
            outAmount: "940000000",
            otherAmountThreshold: "935300000",
            slippageBps: 50,
            priceImpactPct: "-0.02",
            routePlan: [],
            transaction: cleanTxB64,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );
    const driftRes = await postSwapOrder(makeOrderReq("198.51.100.88"));
    expect(driftRes.status).toBe(409);
    expect(((await driftRes.json()) as { code: string }).code).toBe(
      "QUOTE_DRIFT_EXCEEDED"
    );

    // Case C: clean live order returns 200 with valid bound HMAC orderToken
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            requestId: "req-clean-200",
            inputMint: USDC_MINT,
            outputMint: MINT,
            inAmount: "500000000",
            outAmount: "995000000",
            otherAmountThreshold: "990025000",
            slippageBps: 50,
            priceImpactPct: "-0.005",
            routePlan: [],
            transaction: cleanTxB64,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );
    const okRes = await postSwapOrder(makeOrderReq("198.51.100.89"));
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      requestId: string;
      orderToken: string;
    };
    expect(okBody.requestId).toBe("req-clean-200");
    expect(verifyAndConsumeOrderToken(okBody.orderToken, "req-clean-200")).toMatchObject({
      ok: true,
      taker: TAKER,
      feePayer: TAKER,
      gasless: false,
      slippageBps: 50,
    });

    // R-H1: inAmount !== rawUsdcAmount ("1" vs "500000000"), fractional slippage (9.5), or threshold "1" -> 422 ORDER_QUOTE_MISMATCH
    for (const badOrder of [
      { inAmount: "1", outAmount: "995000000", otherAmountThreshold: "990000000", slippageBps: 50 },
      { inAmount: "500000000", outAmount: "995000000", otherAmountThreshold: "1", slippageBps: 50 },
      { inAmount: "500000000", outAmount: "995000000", otherAmountThreshold: "990000000", slippageBps: 9.5 },
    ]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          new Response(
            JSON.stringify({
              requestId: "req-bad-quote",
              inputMint: USDC_MINT,
              outputMint: MINT,
              ...badOrder,
              priceImpactPct: "-0.005",
              routePlan: [],
              transaction: cleanTxB64,
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        )
      );
      const badQuoteRes = await postSwapOrder(makeOrderReq("198.51.100.90"));
      expect(badQuoteRes.status).toBe(422);
      expect(((await badQuoteRes.json()) as { code: string }).code).toBe("ORDER_QUOTE_MISMATCH");
    }

    // Stage 5: fail-closed when priceImpactPct is null on live order -> 409 QUOTE_DRIFT_EXCEEDED
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            requestId: "req-null-impact",
            inputMint: USDC_MINT,
            outputMint: MINT,
            inAmount: "500000000",
            outAmount: "995000000",
            otherAmountThreshold: "990025000",
            slippageBps: 50,
            priceImpactPct: null,
            routePlan: [],
            transaction: cleanTxB64,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );
    const nullImpactRes = await postSwapOrder(makeOrderReq("198.51.100.95"));
    expect(nullImpactRes.status).toBe(409);
    expect(((await nullImpactRes.json()) as { code: string }).code).toBe("QUOTE_DRIFT_EXCEEDED");
  });

  it("counts every physical HTTP retry attempt in JupiterClient.callsUsed", async () => {
    let attempts = 0;
    const client = new JupiterClient({
      apiKey: "test-key",
      fetchImpl: (async () => {
        attempts += 1;
        if (attempts < 3) {
          return new Response(JSON.stringify({ error: "Rate limited" }), {
            status: 429,
            headers: { "content-type": "application/json", "retry-after": "0" },
          });
        }
        return new Response(
          JSON.stringify({
            inputMint: USDC_MINT,
            outputMint: TAKER,
            inAmount: "10000000",
            outAmount: "50000000",
            slippageBps: 50,
            routePlan: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }) as typeof fetch,
    });

    const res = await client.getOrder({
      inputMint: USDC_MINT,
      outputMint: TAKER,
      amount: 10_000_000n,
      slippageBps: 50,
      maxRetries: 3,
    });
    expect(res.ok).toBe(true);
    expect(attempts).toBe(3);
    expect(client.callsUsed).toBe(3);

    // R-M2: hard physical maxCalls budget cap stops runaway retries
    let cappedAttempts = 0;
    const cappedClient = new JupiterClient({
      apiKey: "test-key",
      maxCalls: 2,
      fetchImpl: (async () => {
        cappedAttempts += 1;
        return new Response(JSON.stringify({ error: "Rate limited" }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "0" },
        });
      }) as typeof fetch,
    });
    await expect(
      cappedClient.getOrder({
        inputMint: USDC_MINT,
        outputMint: TAKER,
        amount: 10_000_000n,
        slippageBps: 50,
        maxRetries: 4,
      })
    ).rejects.toThrow(/JUPITER_BUDGET_EXCEEDED/);
    expect(cappedAttempts).toBe(2);
    expect(cappedClient.callsUsed).toBe(2);
  }, 10_000);

  it("rethrows Jupiter 429/503 outages in fetchRoundTripLadder instead of caching NO_ROUTES_FOUND", async () => {
    const client = new JupiterClient({
      apiKey: "test-key",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ error: "Service unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        })) as typeof fetch,
    });

    await expect(
      client.fetchRoundTripLadder({
        mint: TAKER,
        userSizeUsd: 250,
        slippageBps: 50,
      })
    ).rejects.toBeInstanceOf(JupiterApiError);
  }, 15_000);

  it("QA patches (F-A, F-D, F-E, F-F, F-H): fail-closed empty binding, audit fail-fast 409 (0 Jup calls), bounded concurrency, and clean upstream 429 headers", async () => {
    quoteCurveRateLimiter.reset();
    // F-H: verifyOrderTransactionBinding fails closed when both hashes are missing
    const unsignedB64 = buildWireTransaction(0, TAKER, [makeJupiterSwapIx(TAKER)]);
    const missingBinding = verifyOrderTransactionBinding(unsignedB64, {
      gasless: false,
      messageHash: null,
      coreIxHash: null,
    });
    expect(missingBinding.ok).toBe(false);

    // F-A + F-D: active mintAuthority with positive medianReturn & NO cached quote fails fast 409 with 0 Jupiter calls
    const MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
    const posBuckets = [0, 5, 15, 60, 300].map((delaySec) => ({
      delaySec: delaySec as 0 | 5 | 15 | 60 | 300,
      medianReturn: 0.05,
      winRate: 0.9,
      sampleSize: 6,
      lowSample: false,
      tickFillCount: 6,
      fallbackFillCount: 0,
      openEventCount: 0,
    }));
    const mkCurve = (horizon: "15m" | "1h" | "4h") => ({
      horizon,
      buckets: posBuckets,
      events: [],
      totalQualifyingEvents: 6,
      realizedEventCount: 6,
      openEventCount: 0,
      fallbackFillCount: 0,
      lowSample: false,
    });
    const curves = {
      "15m": mkCurve("15m"),
      "1h": mkCurve("1h"),
      "4h": mkCurve("4h"),
    } as const;
    auditResponseCache.set(
      `audit:${MINT}`,
      {
        mint: MINT,
        horizon: "1h",
        token: {
          address: MINT,
          name: "MintActiveToken",
          symbol: "MAT",
          decimals: 6,
          imageUrl: null,
          gtScore: 70,
          gtScoreDetails: null,
          mintAuthorityActive: true,
          freezeAuthorityActive: false,
          mintAuthorityRaw: "yes",
          freezeAuthorityRaw: "no",
          holderCount: 1000,
        },
        primaryPool: null,
        ohlcvBackdrop: [],
        anchorMode: "pool_whale_flow_24h",
        anchorModeNote: null,
        traderAudit: {
          totalTopTradersScanned: 10,
          excludedBotCount: 0,
          inactiveTraderCount: 0,
          excludedAnomalousCount: 0,
          excludedBots: [],
          evaluatedTraders: [],
        },
        risk: {
          mintAuthorityActive: true,
          freezeAuthorityActive: false,
          recentLpDrainDetected: false,
          lpDrainPct: null,
          top10HolderPct: 20,
          gtScore: 70,
        },
        liquidityEvents: { supported: false, events: [], totalRemovedUsd: 0, note: null },
        topHolders: { holders: [], top10Percentage: 20, lastUpdatedAt: null },
        activeCurve: curves["1h"],
        curvesByHorizon: curves,
        attribution: {
          text: "Data by Coingecko API",
          url: "https://www.coingecko.com/en/api",
          disclaimer: HALVERA_DISCLAIMER,
        },
        meta: {
          coingeckoCalls: 0,
          cached: true,
          coalesced: false,
          durationMs: 1,
          generatedAt: new Date().toISOString(),
        },
      },
      60_000,
      60_000
    );

    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const failFastRes = await postSwapOrder(
      new NextRequest("http://localhost:3000/api/swap/order", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "198.51.100.96" },
        body: JSON.stringify({
          mint: MINT,
          taker: TAKER,
          sizeUsd: 100,
          delaySec: 15,
          horizon: "1h",
          slippageBps: 50,
        }),
      })
    );
    expect(failFastRes.status).toBe(409);
    const failFastBody = (await failFastRes.json()) as {
      code: string;
      edgeGate: { state: string; flags: string[] };
    };
    expect(failFastBody.code).toBe("EDGE_GATE_BLOCKED");
    expect(failFastBody.edgeGate.state).toBe("BLOCKED");
    expect(failFastBody.edgeGate.flags).toContain("MINT_AUTHORITY_ACTIVE");
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // F-E: bounded concurrency <= 2 on JupiterClient.fetchRoundTripLadder
    let inFlight = 0;
    let peakInFlight = 0;
    const pacedClient = new JupiterClient({
      apiKey: "test-key",
      fetchImpl: (async (input) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 25));
        inFlight -= 1;
        const u = new URL(String(input));
        const amt = BigInt(u.searchParams.get("amount") ?? "1000000");
        return new Response(
          JSON.stringify({
            inputMint: u.searchParams.get("inputMint"),
            outputMint: u.searchParams.get("outputMint"),
            inAmount: amt.toString(),
            outAmount: ((amt * 995n) / 1000n).toString(),
            slippageBps: 50,
            priceImpactPct: "-0.002",
            routePlan: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }) as typeof fetch,
    });
    const pacedRes = await pacedClient.fetchRoundTripLadder({
      mint: MINT,
      userSizeUsd: 1000,
      slippageBps: 50,
    });
    expect(pacedRes.ladder.length).toBe(5);
    expect(peakInFlight).toBeLessThanOrEqual(2);

    // F-F: upstream Jupiter 429 on /api/quote-curve omits misleading Halvera X-RateLimit-Remaining
    process.env.JUPITER_API_KEY = process.env.JUPITER_API_KEY || "test-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: "Too Many Requests" }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "0" },
        })
      )
    );
    const upstream429Res = await getQuoteCurve(
      new NextRequest(
        `http://localhost:3000/api/quote-curve?mint=${MINT}&userSizeUsd=1000&slippageBps=50`,
        { headers: { "x-real-ip": "198.51.100.97" } }
      )
    );
    expect(upstream429Res.status).toBe(429);
    expect(upstream429Res.headers.get("X-RateLimit-Remaining")).toBeNull();
    expect(upstream429Res.headers.get("Retry-After")).toBeTruthy();
  }, 15_000);
});
