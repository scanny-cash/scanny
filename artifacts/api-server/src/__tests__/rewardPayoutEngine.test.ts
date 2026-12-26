import { describe, expect, it } from "vitest";
import {
  EXPIRY_MARGIN_BLOCKS,
  MAX_SEND_ATTEMPTS,
  runPayoutCycle,
  type ChainClient,
  type PayoutCycleDeps,
  type PayoutRecord,
  type PayoutStore,
  type SignatureStatus,
} from "../services/rewardPayoutEngine";
import type {
  RewardHoldReason,
  RewardPayoutConfig,
  RewardPayoutStatus,
} from "../services/rewardPayoutPolicy";
import {
  decodeTransferTransaction,
  encodeBase58,
  loadPayoutSigner,
  RENT_EXEMPT_MINIMUM_LAMPORTS,
} from "../services/solanaTransfer";

// Throwaway fixture key (seed bytes 1..32); never funded.
const signer = loadPayoutSigner(
  JSON.stringify([
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21,
    22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 121, 181, 86, 46, 143, 230, 84,
    249, 64, 120, 177, 18, 232, 169, 139, 167, 144, 31, 133, 58, 230, 149, 190,
    215, 224, 227, 145, 11, 173, 4, 150, 100,
  ]),
);
const CALLER_WALLET = "3eSdHG44thnPEP7QETrxKDLpMbecvTA2HVeXFJJiAd2Q";
const OTHER_WALLET = "Cs8KY3PiWrCMAytMsBRQo8EdGbticVtdvufLnb2UhXh";
const SOL = 1_000_000_000;
const NOW = new Date("2026-12-27T00:00:00Z");

function config(overrides: Partial<RewardPayoutConfig> = {}): RewardPayoutConfig {
  return {
    mode: "live",
    startAt: new Date("2026-12-26T00:00:00Z"),
    shareBps: 5_000,
    minLamports: 0.01 * SOL,
    autoMaxLamports: 1 * SOL,
    hardMaxLamports: 10 * SOL,
    dailyMaxLamports: 5 * SOL,
    reserveLamports: 0.05 * SOL,
    settleMs: 15 * 60_000,
    expectedPayerAddress: signer.address,
    problems: [],
    ...overrides,
  };
}

type Row = PayoutRecord & { lastError: string | null; sentAt: Date | null; confirmedAt: Date | null };

class MemoryStore implements PayoutStore {
  rows: Row[] = [];
  paused = false;
  wallets = new Map<number, string | null>();
  claimsAllowed = true;
  private nextId = 1;

  add(overrides: Partial<Row> = {}): Row {
    const row: Row = {
      id: this.nextId++,
      callerId: 10,
      guildId: "guild-a",
      amountLamports: 0.5 * SOL,
      status: "pending",
      holdReason: null,
      payoutWallet: null,
      transactionSignature: null,
      lastValidBlockHeight: null,
      attempts: 0,
      approvedByAdmin: false,
      lastError: null,
      sentAt: null,
      confirmedAt: null,
      ...overrides,
    };
    this.rows.push(row);
    return row;
  }
  get(id: number): Row {
    return this.rows.find((row) => row.id === id)!;
  }

  async isPaused() {
    return this.paused;
  }
  async listByStatus(status: RewardPayoutStatus, limit: number) {
    return this.rows.filter((row) => row.status === status).slice(0, limit).map((row) => ({ ...row }));
  }
  async listHeldFor(reason: RewardHoldReason, limit: number) {
    return this.rows
      .filter((row) => row.status === "held" && row.holdReason === reason)
      .slice(0, limit)
      .map((row) => ({ ...row }));
  }
  async resolvePayoutWallet(callerId: number) {
    return this.wallets.has(callerId) ? this.wallets.get(callerId)! : CALLER_WALLET;
  }
  async outflowLamportsSince(since: Date) {
    return this.rows
      .filter(
        (row) =>
          (row.status === "sending" || row.status === "confirmed") &&
          row.sentAt !== null &&
          row.sentAt >= since,
      )
      .reduce((sum, row) => sum + row.amountLamports, 0);
  }
  async findConfirmedSignatureBefore(before: Date) {
    const found = this.rows.find(
      (row) => row.status === "confirmed" && row.confirmedAt !== null && row.confirmedAt <= before,
    );
    return found?.transactionSignature ?? null;
  }
  async claimForSending(
    id: number,
    input: { signature: string; lastValidBlockHeight: number; payoutWallet: string; sentAt: Date },
  ) {
    const row = this.get(id);
    if (!this.claimsAllowed || row.status !== "pending") return false;
    Object.assign(row, {
      status: "sending",
      holdReason: null,
      transactionSignature: input.signature,
      lastValidBlockHeight: input.lastValidBlockHeight,
      payoutWallet: input.payoutWallet,
      attempts: row.attempts + 1,
      sentAt: input.sentAt,
    });
    return true;
  }
  async markConfirmed(id: number, confirmedAt: Date) {
    const row = this.get(id);
    if (row.status === "sending") Object.assign(row, { status: "confirmed", confirmedAt });
  }
  async markFailed(id: number, error: string) {
    const row = this.get(id);
    if (row.status === "sending") Object.assign(row, { status: "failed", lastError: error });
  }
  async returnToPending(id: number, error: string) {
    const row = this.get(id);
    if (row.status === "sending") Object.assign(row, { status: "pending", lastError: error });
  }
  async hold(id: number, reason: RewardHoldReason) {
    const row = this.get(id);
    if (row.status === "pending") Object.assign(row, { status: "held", holdReason: reason });
  }
  async release(id: number) {
    const row = this.get(id);
    if (row.status === "held" && row.holdReason === "no_payout_wallet") {
      Object.assign(row, { status: "pending", holdReason: null });
    }
  }
}

class FakeChain implements ChainClient {
  balances = new Map<string, number>([
    [signer.address, 20 * SOL],
    [CALLER_WALLET, 1 * SOL],
  ]);
  blockHeight = 1_000;
  finalizedHeight = 1_000;
  statuses = new Map<string, SignatureStatus>();
  sent: string[] = [];
  sendError: Error | null = null;
  /** Statuses the node should report for landed transactions on arrival. */
  landOnSend: SignatureStatus | null = null;

  async getBalance(address: string) {
    return this.balances.get(address) ?? 0;
  }
  async getLatestBlockhash() {
    // A real node returns a different blockhash as the chain advances.
    const blockhash = Buffer.alloc(32, 7);
    blockhash.writeUInt32LE(this.blockHeight, 0);
    return { blockhash: encodeBase58(blockhash), lastValidBlockHeight: this.blockHeight + 150 };
  }
  async getFinalizedBlockHeight() {
    return this.finalizedHeight;
  }
  async getSignatureStatus(signature: string) {
    return this.statuses.get(signature) ?? null;
  }
  async sendTransaction(base64: string) {
    if (this.sendError) throw this.sendError;
    this.sent.push(base64);
    if (this.landOnSend) {
      this.statuses.set(decodeTransferTransaction(base64).signature, this.landOnSend);
    }
  }
}

function setup(overrides: Partial<RewardPayoutConfig> = {}) {
  const store = new MemoryStore();
  const chain = new FakeChain();
  const deps: PayoutCycleDeps = {
    config: config(overrides),
    store,
    chain,
    signer,
    now: () => NOW,
  };
  return { store, chain, deps };
}

const FINALIZED_OK: SignatureStatus = { confirmationStatus: "finalized", err: null };

describe("sending rewards", () => {
  it("records the signature, then broadcasts exactly the reward amount to the caller", async () => {
    const { store, chain, deps } = setup();
    const row = store.add({ amountLamports: 0.5 * SOL });

    const result = await runPayoutCycle(deps);

    expect(result).toMatchObject({ sent: 1, sentLamports: 0.5 * SOL, blocker: null });
    expect(chain.sent).toHaveLength(1);
    const decoded = decodeTransferTransaction(chain.sent[0]!);
    expect(decoded).toMatchObject({
      payer: signer.address,
      recipient: CALLER_WALLET,
      lamports: 0.5 * SOL,
    });
    expect(store.get(row.id)).toMatchObject({
      status: "sending",
      transactionSignature: decoded.signature,
      lastValidBlockHeight: 1_150,
      payoutWallet: CALLER_WALLET,
      attempts: 1,
    });
  });

  it("never sends the same reward twice while it is in flight", async () => {
    const { store, chain, deps } = setup();
    store.add();
    await runPayoutCycle(deps);
    await runPayoutCycle(deps);
    await runPayoutCycle(deps);
    expect(chain.sent).toHaveLength(1);
  });

  it("does not broadcast when the row could not be claimed", async () => {
    const { store, chain, deps } = setup();
    store.add();
    store.claimsAllowed = false;
    const result = await runPayoutCycle(deps);
    expect(result.sent).toBe(0);
    expect(chain.sent).toHaveLength(0);
  });

  it("keeps a reward in flight when the broadcast is not acknowledged", async () => {
    const { store, chain, deps } = setup();
    const row = store.add();
    chain.sendError = new Error("timeout");
    await runPayoutCycle(deps);
    expect(store.get(row.id).status).toBe("sending");
    // Still within its validity window: nothing is re-sent.
    chain.sendError = null;
    await runPayoutCycle(deps);
    expect(chain.sent).toHaveLength(0);
    expect(store.get(row.id).status).toBe("sending");
  });

  it("sends nothing in dry-run mode but reports what it would send", async () => {
    const { store, chain, deps } = setup({ mode: "dry_run" });
    const row = store.add({ amountLamports: 0.25 * SOL });
    const result = await runPayoutCycle({ ...deps, signer: null });
    expect(chain.sent).toHaveLength(0);
    expect(store.get(row.id).status).toBe("pending");
    expect(result.blocker).toBe("mode_not_live");
    expect(result.dryRun).toEqual([
      { id: row.id, lamports: 0.25 * SOL, payoutWallet: CALLER_WALLET },
    ]);
  });

  it("does nothing with pending rewards when off", async () => {
    const { store, chain, deps } = setup({ mode: "off" });
    const row = store.add();
    const result = await runPayoutCycle(deps);
    expect(chain.sent).toHaveLength(0);
    expect(store.get(row.id).status).toBe("pending");
    expect(result.blocker).toBe("mode_not_live");
  });
});

describe("send blockers", () => {
  it.each([
    ["paused", (s: ReturnType<typeof setup>) => { s.store.paused = true; }],
    ["signer_unavailable", (s: ReturnType<typeof setup>) => { s.deps.signer = null; }],
    ["signer_mismatch", (s: ReturnType<typeof setup>) => { s.deps.config.expectedPayerAddress = OTHER_WALLET; }],
    ["config_invalid", (s: ReturnType<typeof setup>) => { s.deps.config.problems = ["bad"]; }],
  ] as const)("sends nothing when %s", async (blocker, arrange) => {
    const context = setup();
    const row = context.store.add();
    arrange(context);
    const result = await runPayoutCycle(context.deps);
    expect(result.blocker).toBe(blocker);
    expect(context.chain.sent).toHaveLength(0);
    expect(context.store.get(row.id).status).toBe("pending");
  });

  it("stops at the rolling daily cap, counting in-flight and confirmed sends", async () => {
    const { store, chain, deps } = setup({ dailyMaxLamports: 1 * SOL });
    store.add({ status: "confirmed", amountLamports: 0.4 * SOL, sentAt: new Date(NOW.getTime() - 3_600_000), confirmedAt: NOW, transactionSignature: "old" });
    const first = store.add({ amountLamports: 0.5 * SOL });
    const second = store.add({ amountLamports: 0.2 * SOL });

    const result = await runPayoutCycle(deps);

    expect(chain.sent).toHaveLength(1);
    expect(store.get(first.id).status).toBe("sending");
    expect(store.get(second.id).status).toBe("pending");
    expect(result.blocker).toBe("daily_cap");
  });

  it("ignores sends older than 24 hours when applying the daily cap", async () => {
    const { store, chain, deps } = setup({ dailyMaxLamports: 1 * SOL });
    store.add({ status: "confirmed", amountLamports: 0.9 * SOL, sentAt: new Date(NOW.getTime() - 25 * 3_600_000), confirmedAt: NOW, transactionSignature: "old" });
    store.add({ amountLamports: 0.5 * SOL });
    await runPayoutCycle(deps);
    expect(chain.sent).toHaveLength(1);
  });

  it("keeps the configured reserve in the payout wallet", async () => {
    const { store, chain, deps } = setup({ reserveLamports: 0.05 * SOL });
    chain.balances.set(signer.address, 0.5 * SOL + 0.05 * SOL); // fee would dip into reserve
    const row = store.add({ amountLamports: 0.5 * SOL });
    const result = await runPayoutCycle(deps);
    expect(result.blocker).toBe("insufficient_balance");
    expect(chain.sent).toHaveLength(0);
    expect(store.get(row.id).status).toBe("pending");
  });
});

describe("holds", () => {
  it("holds a reward above the automatic limit unless an admin approved it", async () => {
    const { store, chain, deps } = setup({ autoMaxLamports: 1 * SOL });
    const unapproved = store.add({ amountLamports: 2 * SOL });
    const approved = store.add({ amountLamports: 2 * SOL, approvedByAdmin: true });
    await runPayoutCycle(deps);
    expect(store.get(unapproved.id)).toMatchObject({ status: "held", holdReason: "above_auto_limit" });
    expect(store.get(approved.id).status).toBe("sending");
    expect(chain.sent).toHaveLength(1);
  });

  it("never sends above the hard limit, even when approved", async () => {
    const { store, chain, deps } = setup({ hardMaxLamports: 3 * SOL });
    const row = store.add({ amountLamports: 4 * SOL, approvedByAdmin: true });
    await runPayoutCycle(deps);
    expect(store.get(row.id)).toMatchObject({ status: "held", holdReason: "above_hard_limit" });
    expect(chain.sent).toHaveLength(0);
  });

  it("waits for a payout wallet and releases the reward once one is saved", async () => {
    const { store, chain, deps } = setup();
    const row = store.add();
    store.wallets.set(10, null);
    await runPayoutCycle(deps);
    expect(store.get(row.id)).toMatchObject({ status: "held", holdReason: "no_payout_wallet" });

    store.wallets.set(10, CALLER_WALLET);
    const result = await runPayoutCycle(deps);
    expect(result.released).toBe(1);
    expect(store.get(row.id).status).toBe("sending");
    expect(chain.sent).toHaveLength(1);
  });

  it("refuses a malformed wallet or the payout wallet itself", async () => {
    const { store, chain, deps } = setup();
    const malformed = store.add({ callerId: 20 });
    const self = store.add({ callerId: 21 });
    store.wallets.set(20, "not-a-wallet");
    store.wallets.set(21, signer.address);
    await runPayoutCycle(deps);
    expect(store.get(malformed.id)).toMatchObject({ status: "held", holdReason: "invalid_payout_wallet" });
    expect(store.get(self.id)).toMatchObject({ status: "held", holdReason: "invalid_payout_wallet" });
    expect(chain.sent).toHaveLength(0);
  });

  it("holds a transfer that would leave a new account below rent", async () => {
    const { store, chain, deps } = setup({ minLamports: 0 });
    chain.balances.set(CALLER_WALLET, 0);
    const tooSmall = store.add({ amountLamports: RENT_EXEMPT_MINIMUM_LAMPORTS - 1 });
    const enough = store.add({ amountLamports: RENT_EXEMPT_MINIMUM_LAMPORTS });
    await runPayoutCycle(deps);
    expect(store.get(tooSmall.id)).toMatchObject({ status: "held", holdReason: "below_rent_minimum" });
    expect(store.get(enough.id).status).toBe("sending");
  });
});

describe("reconciling in-flight rewards", () => {
  async function sendOne(context: ReturnType<typeof setup>): Promise<Row> {
    const row = context.store.add();
    await runPayoutCycle(context.deps);
    return context.store.get(row.id);
  }

  it("confirms only once the transfer is finalized", async () => {
    const context = setup();
    const row = await sendOne(context);
    context.chain.statuses.set(row.transactionSignature!, { confirmationStatus: "confirmed", err: null });
    let result = await runPayoutCycle(context.deps);
    expect(result.inFlight).toBe(1);
    expect(context.store.get(row.id).status).toBe("sending");

    context.chain.statuses.set(row.transactionSignature!, FINALIZED_OK);
    result = await runPayoutCycle(context.deps);
    expect(result.confirmed).toBe(1);
    expect(context.store.get(row.id)).toMatchObject({ status: "confirmed", confirmedAt: NOW });
    expect(context.chain.sent).toHaveLength(1);
  });

  it("settles in-flight rewards even when payouts are switched off", async () => {
    const context = setup();
    const row = await sendOne(context);
    context.chain.statuses.set(row.transactionSignature!, FINALIZED_OK);
    context.deps.config = config({ mode: "off" });
    await runPayoutCycle(context.deps);
    expect(context.store.get(row.id).status).toBe("confirmed");
  });

  it("marks a finalized on-chain rejection as failed and does not resend", async () => {
    const context = setup();
    const row = await sendOne(context);
    context.chain.statuses.set(row.transactionSignature!, { confirmationStatus: "finalized", err: { InstructionError: [0, "Custom"] } });
    const result = await runPayoutCycle(context.deps);
    expect(result.failed).toBe(1);
    expect(context.store.get(row.id).status).toBe("failed");
    await runPayoutCycle(context.deps);
    expect(context.chain.sent).toHaveLength(1);
  });

  it("does not act on an error that is not finalized yet", async () => {
    const context = setup();
    const row = await sendOne(context);
    context.chain.statuses.set(row.transactionSignature!, { confirmationStatus: "processed", err: { InstructionError: [0, "Custom"] } });
    await runPayoutCycle(context.deps);
    expect(context.store.get(row.id).status).toBe("sending");
  });

  it("waits out the full expiry margin before judging a missing transaction", async () => {
    const context = setup();
    const row = await sendOne(context);
    context.chain.finalizedHeight = row.lastValidBlockHeight! + EXPIRY_MARGIN_BLOCKS;
    const result = await runPayoutCycle(context.deps);
    expect(result.inFlight).toBe(1);
    expect(context.store.get(row.id).status).toBe("sending");
  });

  it("re-queues an expired transfer only when the RPC proves it keeps history", async () => {
    const context = setup();
    // A reward this ledger saw finalized long ago, which the node still knows.
    context.store.add({
      status: "confirmed",
      transactionSignature: "known-old-signature",
      sentAt: new Date(NOW.getTime() - 48 * 3_600_000),
      confirmedAt: new Date(NOW.getTime() - 48 * 3_600_000),
    });
    context.chain.statuses.set("known-old-signature", FINALIZED_OK);
    const row = await sendOne(context);
    const firstSignature = row.transactionSignature;

    context.chain.finalizedHeight = row.lastValidBlockHeight! + EXPIRY_MARGIN_BLOCKS + 1;
    context.chain.blockHeight = context.chain.finalizedHeight;
    const result = await runPayoutCycle(context.deps);

    expect(result.expired).toBe(1);
    // Re-signed with a fresh blockhash in the same cycle.
    expect(context.chain.sent).toHaveLength(2);
    const resent = context.store.get(row.id);
    expect(resent.status).toBe("sending");
    expect(resent.attempts).toBe(2);
    expect(resent.transactionSignature).not.toBe(firstSignature);
  });

  it("stops for a person when expiry cannot be proven", async () => {
    const context = setup();
    const row = await sendOne(context);
    context.chain.finalizedHeight = row.lastValidBlockHeight! + EXPIRY_MARGIN_BLOCKS + 1;
    // No earlier confirmed reward exists to prove the node keeps history.
    const result = await runPayoutCycle(context.deps);
    expect(result.failed).toBe(1);
    expect(context.store.get(row.id).status).toBe("failed");
    expect(context.store.get(row.id).lastError).toMatch(/explorer/);
    expect(context.chain.sent).toHaveLength(1);
  });

  it("stops for a person when the node has lost a signature it should know", async () => {
    const context = setup();
    context.store.add({
      status: "confirmed",
      transactionSignature: "known-old-signature",
      sentAt: new Date(NOW.getTime() - 48 * 3_600_000),
      confirmedAt: new Date(NOW.getTime() - 48 * 3_600_000),
    });
    // The node returns nothing for the known signature: it has no history.
    const row = await sendOne(context);
    context.chain.finalizedHeight = row.lastValidBlockHeight! + EXPIRY_MARGIN_BLOCKS + 1;
    await runPayoutCycle(context.deps);
    expect(context.store.get(row.id).status).toBe("failed");
    expect(context.chain.sent).toHaveLength(1);
  });

  it("gives up after the maximum number of expired attempts", async () => {
    const context = setup();
    context.store.add({
      status: "confirmed",
      transactionSignature: "known-old-signature",
      sentAt: new Date(NOW.getTime() - 48 * 3_600_000),
      confirmedAt: new Date(NOW.getTime() - 48 * 3_600_000),
    });
    context.chain.statuses.set("known-old-signature", FINALIZED_OK);
    const row = await sendOne(context);
    for (let attempt = 1; attempt < MAX_SEND_ATTEMPTS + 2; attempt += 1) {
      const current = context.store.get(row.id);
      if (current.status !== "sending") break;
      context.chain.finalizedHeight = current.lastValidBlockHeight! + EXPIRY_MARGIN_BLOCKS + 1;
      context.chain.blockHeight = context.chain.finalizedHeight;
      await runPayoutCycle(context.deps);
    }
    expect(context.store.get(row.id).status).toBe("failed");
    expect(context.store.get(row.id).attempts).toBe(MAX_SEND_ATTEMPTS);
    expect(context.chain.sent).toHaveLength(MAX_SEND_ATTEMPTS);
  });

  it("fails a send record that has no signature instead of guessing", async () => {
    const context = setup();
    const row = context.store.add({ status: "sending", transactionSignature: null, lastValidBlockHeight: null });
    await runPayoutCycle(context.deps);
    expect(context.store.get(row.id).status).toBe("failed");
    expect(context.chain.sent).toHaveLength(0);
  });
});
