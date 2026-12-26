import { describe, expect, it } from "vitest";
import {
  buildTransferTransaction,
  decodeAddress,
  decodeBase58,
  decodeTransferTransaction,
  encodeBase58,
  loadPayoutSigner,
} from "../services/solanaTransfer";

// Throwaway fixture key built from the seed bytes 1..32. It is public by
// construction and must never hold funds.
const SECRET_KEY_BYTES = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
  23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 121, 181, 86, 46, 143, 230, 84, 249,
  64, 120, 177, 18, 232, 169, 139, 167, 144, 31, 133, 58, 230, 149, 190, 215,
  224, 227, 145, 11, 173, 4, 150, 100,
];
const PAYER = "9C6hybhQ6Aycep9jaUnP6uL9ZYvDjUp1aSkFWPUFJtpj";
const RECIPIENT = "3eSdHG44thnPEP7QETrxKDLpMbecvTA2HVeXFJJiAd2Q";
const BLOCKHASH = "Cs8KY3PiWrCMAytMsBRQo8EdGbticVtdvufLnb2UhXh";

// Produced by @solana/web3.js (Transaction + SystemProgram.transfer) for the
// same key, recipient, and blockhash. Ed25519 signing is deterministic, so
// this module must reproduce every byte.
const REFERENCE_VECTORS = [
  {
    lamports: 1,
    base64:
      "ATAJN9WsPsh8i9qTxUHRd4UyDL69JrlBCvAV3xxsL2fhgdqYvCEr2LEVgPJzC4hRREzlQEzQFKy/5b78nG0IhgYBAAEDebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQnTtayaAXS/o0GBSnumi8odjtpdtnF/R3uOP82s7dpOQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dwBAgIAAQwCAAAAAQAAAAAAAAA=",
    signature:
      "xhmL2j9rbMcFEsQv4MzeMRzmgdPWnFGRHHa4UH86zuopwp2gTZ7JoPpEJJnzRhNZXxEidgZ8Nt8aW1KS6ZEQMJu",
  },
  {
    lamports: 890_880,
    base64:
      "AYU7ISRKP96i8bJh3ET3ry27Mb4e+YGLiBFrtzMtUgECJZU8HYNSMtTEfTIt1Rlmvpv+ku+VVYW2fxLv8Gn3eAYBAAEDebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQnTtayaAXS/o0GBSnumi8odjtpdtnF/R3uOP82s7dpOQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dwBAgIAAQwCAAAAAJgNAAAAAAA=",
    signature:
      "3fVjYqSq698mvSCwQ5ZQSUnWcWLivBBQJtTrfJMqESDPnkV6GbfmaDDBWQV7iGnUsHGUz9qVCNMFpU12BjzNYaK7",
  },
  {
    lamports: 123_456_789,
    base64:
      "AaswJ/mEiw+GGTDtRBhxWvpBiZGZN9DPAs9ZbCczBL+/x8F7Xj1ThPZCxlvQ4sZVsNoKXPWBsLA/GTo4L0ZYSQABAAEDebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQnTtayaAXS/o0GBSnumi8odjtpdtnF/R3uOP82s7dpOQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dwBAgIAAQwCAAAAFc1bBwAAAAA=",
    signature:
      "4RWd4fbLLQ1pycdZ7YCdgJBs27WBoabADU14y3AEfWDocyB2jmYFhvoeMFJLH39cNggtaan5XjbGLHXzseuT2KgT",
  },
  {
    lamports: 5_000_000_000,
    base64:
      "AS4bUC+O6CcRL0bmtrpskj395+FFjKjVR7PBcbm/i/2HHL3tO1REmY2L5SUffbHNiSeQw3YQKZL3Xpl0swREJQMBAAEDebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQnTtayaAXS/o0GBSnumi8odjtpdtnF/R3uOP82s7dpOQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dwBAgIAAQwCAAAAAPIFKgEAAAA=",
    signature:
      "vU1EWa5QSDFehfXUDxLjvEgvirPjuC8bT8sYdgQ91G4bGU5kwxtCaD71HjqDJXt3BEa8uhFbhfmoWdJoVnQu9F8",
  },
  {
    lamports: Number.MAX_SAFE_INTEGER,
    base64:
      "AYvjsNecgTVS21y2rcmjgEjE1pyelpRVHhVvbsoUpNFErjJC4rBcO/J+/18g673DqNYPEVVCagls64kz4e+G6g8BAAEDebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQnTtayaAXS/o0GBSnumi8odjtpdtnF/R3uOP82s7dpOQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dwBAgIAAQwCAAAA////////HwA=",
    signature:
      "3oDZZUnMGikci72GSWW9K2vsoPHzW35Qqn11CbuXB9TSisfaZ9cDDTihfEyZCqvh7qsNqv8gafzpKrWhzXTE6YJ2",
  },
];

const signer = loadPayoutSigner(JSON.stringify(SECRET_KEY_BYTES));

describe("base58", () => {
  it("round-trips addresses, including leading zero bytes", () => {
    for (const address of [PAYER, RECIPIENT, BLOCKHASH, "11111111111111111111111111111111"]) {
      const decoded = decodeAddress(address);
      expect(decoded).not.toBeNull();
      expect(encodeBase58(decoded!)).toBe(address);
    }
    expect(decodeAddress("11111111111111111111111111111111")!.equals(Buffer.alloc(32))).toBe(true);
  });

  it("rejects characters outside the alphabet and wrong lengths", () => {
    expect(decodeBase58("0OIl")).toBeNull();
    expect(decodeBase58("")).toBeNull();
    expect(decodeAddress("abc")).toBeNull();
    expect(decodeAddress(`${PAYER}9`)).toBeNull();
  });
});

describe("payout signer", () => {
  it("derives the same address from a JSON byte array and from base58", () => {
    expect(signer.address).toBe(PAYER);
    const fromBase58 = loadPayoutSigner(encodeBase58(Buffer.from(SECRET_KEY_BYTES)));
    expect(fromBase58.address).toBe(PAYER);
  });

  it("rejects a key whose public half does not match its seed", () => {
    const tampered = [...SECRET_KEY_BYTES];
    tampered[40] = (tampered[40]! + 1) % 256;
    expect(() => loadPayoutSigner(JSON.stringify(tampered))).toThrow(/inconsistent/);
  });

  it("rejects malformed keys without echoing them", () => {
    for (const bad of ["", "   ", "[1,2,3]", "not-a-key", JSON.stringify(SECRET_KEY_BYTES.slice(0, 32)), "[1,2,\"x\"]"]) {
      let message = "";
      try {
        loadPayoutSigner(bad);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/secret key/);
      if (bad.trim()) expect(message).not.toContain(bad.trim());
    }
  });
});

describe("transfer transaction", () => {
  it("matches the reference Solana library byte for byte", () => {
    for (const vector of REFERENCE_VECTORS) {
      const built = buildTransferTransaction({
        signer,
        recipient: RECIPIENT,
        lamports: vector.lamports,
        recentBlockhash: BLOCKHASH,
      });
      expect(built.base64).toBe(vector.base64);
      expect(built.signature).toBe(vector.signature);
    }
  });

  it("decodes back to exactly the payer, recipient, amount, and blockhash", () => {
    for (const vector of REFERENCE_VECTORS) {
      expect(decodeTransferTransaction(vector.base64)).toEqual({
        payer: PAYER,
        recipient: RECIPIENT,
        lamports: vector.lamports,
        recentBlockhash: BLOCKHASH,
        signature: vector.signature,
      });
    }
  });

  it("refuses amounts that are not positive whole lamports", () => {
    for (const lamports of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      expect(() =>
        buildTransferTransaction({ signer, recipient: RECIPIENT, lamports, recentBlockhash: BLOCKHASH }),
      ).toThrow(/positive whole number/);
    }
  });

  it("refuses to pay itself, the System Program, or a malformed address", () => {
    const build = (recipient: string) =>
      buildTransferTransaction({ signer, recipient, lamports: 1_000, recentBlockhash: BLOCKHASH });
    expect(() => build(PAYER)).toThrow(/differ/);
    expect(() => build("11111111111111111111111111111111")).toThrow(/System Program/);
    expect(() => build("not-an-address")).toThrow(/Recipient address/);
    expect(() =>
      buildTransferTransaction({ signer, recipient: RECIPIENT, lamports: 1_000, recentBlockhash: "bad" }),
    ).toThrow(/blockhash/);
  });

  it("rejects a transaction whose bytes were altered after signing", () => {
    const wire = Buffer.from(REFERENCE_VECTORS[2]!.base64, "base64");
    // Flip a bit inside the lamports field (last 8 bytes of the wire format).
    wire[wire.length - 8] = wire[wire.length - 8]! ^ 0x01;
    expect(() => decodeTransferTransaction(wire.toString("base64"))).toThrow(/signature does not verify/);
  });

  it("rejects anything that is not a single System transfer", () => {
    const wire = Buffer.from(REFERENCE_VECTORS[0]!.base64, "base64");
    const truncated = wire.subarray(0, wire.length - 1).toString("base64");
    expect(() => decodeTransferTransaction(truncated)).toThrow();
    const extended = Buffer.concat([wire, Buffer.from([0])]).toString("base64");
    expect(() => decodeTransferTransaction(extended)).toThrow();
    const wrongInstruction = Buffer.from(wire);
    // Instruction discriminant is the 4 bytes before the 8-byte amount.
    wrongInstruction[wrongInstruction.length - 12] = 3;
    expect(() => decodeTransferTransaction(wrongInstruction.toString("base64"))).toThrow();
  });
});
