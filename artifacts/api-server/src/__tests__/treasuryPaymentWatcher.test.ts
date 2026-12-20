import { describe, expect, it } from "vitest";
import { parseTreasuryTransfers } from "../services/treasuryPaymentWatcher";
import { TREASURY_WALLET_ADDRESS } from "../services/treasuryConstants";

const PAYOUT_WALLET = "CallerPayoutWallet1111111111111111111111111111";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

describe("treasury payment transfer parsing", () => {
  it("recognizes finalized native SOL transfers leaving the treasury", () => {
    const transfers = parseTreasuryTransfers({
      transaction: {
        message: {
          accountKeys: [TREASURY_WALLET_ADDRESS, PAYOUT_WALLET],
          instructions: [
            {
              program: "system",
              parsed: {
                type: "transfer",
                info: {
                  source: TREASURY_WALLET_ADDRESS,
                  destination: PAYOUT_WALLET,
                  lamports: 1_500_000_000,
                },
              },
            },
          ],
        },
      },
      meta: { err: null },
    });

    expect(transfers).toEqual([
      { wallet: PAYOUT_WALLET, sol: 1.5, stableUsd: 0 },
    ]);
  });

  it("recognizes USDC transfers from treasury-owned token accounts", () => {
    const transfers = parseTreasuryTransfers({
      transaction: {
        message: {
          accountKeys: [
            TREASURY_WALLET_ADDRESS,
            "TreasuryUsdcAccount111111111111111111111111",
            "CallerUsdcAccount11111111111111111111111111",
            PAYOUT_WALLET,
          ],
          instructions: [
            {
              program: "spl-token",
              parsed: {
                type: "transferChecked",
                info: {
                  source: "TreasuryUsdcAccount111111111111111111111111",
                  destination: "CallerUsdcAccount11111111111111111111111111",
                  authority: TREASURY_WALLET_ADDRESS,
                  mint: USDC_MINT,
                  tokenAmount: {
                    amount: "12500000",
                    decimals: 6,
                    uiAmountString: "12.5",
                  },
                },
              },
            },
          ],
        },
      },
      meta: {
        err: null,
        preTokenBalances: [
          {
            accountIndex: 1,
            mint: USDC_MINT,
            owner: TREASURY_WALLET_ADDRESS,
            uiTokenAmount: { amount: "50000000", decimals: 6 },
          },
        ],
        postTokenBalances: [
          {
            accountIndex: 2,
            mint: USDC_MINT,
            owner: PAYOUT_WALLET,
            uiTokenAmount: { amount: "12500000", decimals: 6 },
          },
        ],
      },
    });

    expect(transfers).toEqual([
      { wallet: PAYOUT_WALLET, sol: 0, stableUsd: 12.5 },
    ]);
  });

  it("ignores failed transfers, incoming funds, and unsupported token mints", () => {
    const failed = parseTreasuryTransfers({
      transaction: {
        message: {
          accountKeys: [TREASURY_WALLET_ADDRESS, PAYOUT_WALLET],
          instructions: [
            {
              program: "system",
              parsed: {
                type: "transfer",
                info: {
                  source: TREASURY_WALLET_ADDRESS,
                  destination: PAYOUT_WALLET,
                  lamports: 1_000_000_000,
                },
              },
            },
          ],
        },
      },
      meta: { err: { InstructionError: [0, "InsufficientFunds"] } },
    });
    const incoming = parseTreasuryTransfers({
      transaction: {
        message: {
          accountKeys: [PAYOUT_WALLET, TREASURY_WALLET_ADDRESS],
          instructions: [
            {
              program: "system",
              parsed: {
                type: "transfer",
                info: {
                  source: PAYOUT_WALLET,
                  destination: TREASURY_WALLET_ADDRESS,
                  lamports: 1_000_000_000,
                },
              },
            },
          ],
        },
      },
      meta: { err: null },
    });
    const unsupported = parseTreasuryTransfers({
      transaction: {
        message: {
          accountKeys: [
            TREASURY_WALLET_ADDRESS,
            "TreasuryTokenAccount111111111111111111111111",
            "CallerTokenAccount1111111111111111111111111",
          ],
          instructions: [
            {
              program: "spl-token",
              parsed: {
                type: "transferChecked",
                info: {
                  source: "TreasuryTokenAccount111111111111111111111111",
                  destination: "CallerTokenAccount1111111111111111111111111",
                  authority: TREASURY_WALLET_ADDRESS,
                  mint: "UnrecognizedTokenMint11111111111111111111111",
                  tokenAmount: {
                    amount: "1000000",
                    decimals: 6,
                    uiAmountString: "1",
                  },
                },
              },
            },
          ],
        },
      },
      meta: {
        err: null,
        preTokenBalances: [
          {
            accountIndex: 1,
            mint: "UnrecognizedTokenMint11111111111111111111111",
            owner: TREASURY_WALLET_ADDRESS,
            uiTokenAmount: { amount: "1000000", decimals: 6 },
          },
        ],
        postTokenBalances: [
          {
            accountIndex: 2,
            mint: "UnrecognizedTokenMint11111111111111111111111",
            owner: PAYOUT_WALLET,
            uiTokenAmount: { amount: "1000000", decimals: 6 },
          },
        ],
      },
    });

    expect(failed).toEqual([]);
    expect(incoming).toEqual([]);
    expect(unsupported).toEqual([]);
  });
});
