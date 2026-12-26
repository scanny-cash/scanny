import { marketFixture } from "./marketFixture";
import { describe, expect, it, vi } from "vitest";
import { sendManualPayoutCard } from "../services/manualPayoutCardNotifications";
import {
  callerGroupProfilesTable,
  callersTable,
  treasuryPaymentNotificationsTable,
  treasuryPaymentWatcherStateTable,
} from "@workspace/db/schema";
import {
  parseTreasuryTransfers,
  pollTreasuryPaymentsOnce,
  rewardRecipient,
  uniqueRecipient,
} from "../services/treasuryPaymentWatcher";
import { TREASURY_WALLET_ADDRESS } from "../services/treasuryConstants";

const PAYOUT_WALLET = "3eSdHG44thnPEP7QETrxKDLpMbecvTA2HVeXFJJiAd2Q";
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

const mockDb = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@workspace/db", () => ({ db: mockDb }));
vi.mock("../services/manualPayoutCardNotifications", () => ({
  sendManualPayoutCard: vi.fn(),
}));

describe("private rewards", () => {
  const payer = "11111111111111111111111111111111";
  const recipient = {
    caller: { callerId: 9, certificationStatus: "certified" as const },
  };
  it("resolves only a single currently certified caller and wallet", () => {
    expect(uniqueRecipient(new Map([[payer, [recipient]]]), 9)).toBe(payer);
    expect(uniqueRecipient(new Map([[payer, [recipient]]]), 10)).toBeNull();
    expect(
      uniqueRecipient(new Map([[payer, [recipient, recipient]]]), 9),
    ).toBeNull();
    expect(
      uniqueRecipient(
        new Map([
          [payer, [recipient]],
          [TREASURY_WALLET_ADDRESS, [recipient]],
        ]),
        9,
      ),
    ).toBeNull();
    expect(
      uniqueRecipient(
        new Map([
          [
            payer,
            [{ caller: { callerId: 9, certificationStatus: "revoked" } }],
          ],
        ]),
        9,
      ),
    ).toBeNull();
  });
  it("matches transfers only against the monitored source", () => {
    const tx = {
      transaction: {
        message: {
          accountKeys: [payer, PAYOUT_WALLET],
          instructions: [
            {
              program: "system",
              parsed: {
                type: "transfer",
                info: {
                  source: payer,
                  destination: PAYOUT_WALLET,
                  lamports: 250000000,
                },
              },
            },
          ],
        },
      },
      meta: { err: null },
    };
    expect(parseTreasuryTransfers(tx)).toEqual([]);
    expect(parseTreasuryTransfers(tx, payer)).toEqual([
      { wallet: PAYOUT_WALLET, sol: 0.25, stableUsd: 0 },
    ]);
  });
});

it("delivers a finalized payout from the dedicated payer privately and advances separate cursors", async () => {
  const payer = "11111111111111111111111111111111";
  const caller = {
    id: 8,
    guildId: "home",
    certificationStatus: "certified",
    payoutWallet: PAYOUT_WALLET,
  };
  const queued: Record<string, unknown>[] = [];
  const cursors: Record<string, unknown>[] = [];
  mockDb.select.mockImplementation(() => ({
    from(table: unknown) {
      if (table === treasuryPaymentWatcherStateTable)
        return {
          where: () => ({ limit: () => [{ lastSignature: "initial" }] }),
        };
      if (table === callerGroupProfilesTable)
        return { innerJoin: () => ({ where: () => [] }) };
      if (table === callersTable)
        return {
          where: () => [caller],
          leftJoin: () => ({
            where: () => ({ limit: () => [{ caller, profile: null }] }),
          }),
        };
      if (table === treasuryPaymentNotificationsTable)
        return { where: () => ({ orderBy: () => ({ limit: () => queued }) }) };
      throw new Error("Unexpected table");
    },
  }));
  mockDb.insert.mockImplementation((table) => ({
    values: (row: Record<string, unknown>) => ({
      onConflictDoNothing: () => {
        expect(table).toBe(treasuryPaymentNotificationsTable);
        queued.push({ id: 1, attempts: 0, ...row });
      },
      onConflictDoUpdate: () => {
        expect(table).toBe(treasuryPaymentWatcherStateTable);
        cursors.push(row);
      },
    }),
  }));
  const updated = vi.fn(() => ({ where: vi.fn() }));
  mockDb.update.mockReturnValue({ set: updated });
  vi.mocked(sendManualPayoutCard).mockResolvedValue({
    privateSent: true,
  } as Awaited<ReturnType<typeof sendManualPayoutCard>>);
  vi.stubEnv("REWARD_PAYOUT_WALLET_ADDRESS", payer);
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    if (url.startsWith("https://api.geckoterminal.com/"))
      return Response.json(marketFixture("So11111111111111111111111111111111111111112", 100, 10000));
    const { method, params } = JSON.parse(String(options.body));
    expect(params[1].commitment).toBe("finalized");
    if (method === "getSignaturesForAddress")
      return Response.json({
        result:
          params[0] === payer
            ? [{ signature: "reward", err: null }]
            : [{ signature: "manual", err: true }],
      });
    expect(params[0]).toBe("reward");
    return Response.json({
      result: {
        meta: { err: null },
        transaction: {
          message: {
            accountKeys: [payer, PAYOUT_WALLET],
            instructions: [
              {
                program: "system",
                parsed: {
                  type: "transfer",
                  info: {
                    source: payer,
                    destination: PAYOUT_WALLET,
                    lamports: 250000000,
                  },
                },
              },
            ],
          },
        },
      },
    });
  });
  try {
    expect(await rewardRecipient(8)).toEqual({
      callerId: 8,
      wallet: PAYOUT_WALLET,
      payer,
      watcherReady: true,
    });
    await pollTreasuryPaymentsOnce();
    expect(cursors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "mainnet-treasury:" + payer,
          lastSignature: "reward",
        }),
        expect.objectContaining({
          id: "mainnet-treasury:" + TREASURY_WALLET_ADDRESS,
          lastSignature: "manual",
        }),
      ]),
    );
    expect(queued).toHaveLength(1);
    expect(sendManualPayoutCard).toHaveBeenCalledWith(
      expect.objectContaining({
        caller: expect.objectContaining({ callerId: 8 }),
        amountUsd: 25,
        sendPrivate: true,
        sendServer: false,
      }),
    );
    expect(updated).toHaveBeenCalledWith(
      expect.objectContaining({ status: "sent" }),
    );
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
