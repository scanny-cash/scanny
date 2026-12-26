import { and, asc, eq, isNotNull, lte } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  callerGroupProfilesTable,
  callersTable,
  treasuryPaymentNotificationsTable,
  treasuryPaymentWatcherStateTable,
} from "@workspace/db/schema";
import { logger } from "../lib/logger";
import { recordOperationSignal } from "./operationsHealth";
import type { GroupCaller } from "./callerGroupService";
import { sendManualPayoutCard } from "./manualPayoutCardNotifications";
import { TREASURY_WALLET_ADDRESS } from "./treasuryConstants";
import { isValidSolanaPublicKey } from "./adminWalletAuth";

function rewardPayer(): string | null {
  const address = process.env["REWARD_PAYOUT_WALLET_ADDRESS"]?.trim();
  return address && address !== TREASURY_WALLET_ADDRESS && isValidSolanaPublicKey(address)
    ? address : null;
}

const watcherId = (address: string) => `mainnet-treasury:${address}`;
const POLL_INTERVAL_MS = 30_000;
const SOL_LAMPORTS = 1_000_000_000;
const SOL_USD_PAIR_TOKEN = "So11111111111111111111111111111111111111112";
const STABLECOIN_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);
const MAX_SIGNATURE_PAGES = 1000;
const MAX_PENDING_DELIVERIES_PER_POLL = 25;
const MAX_RETRY_DELAY_MS = 6 * 60 * 60 * 1000;

type RpcSignature = {
  signature: string;
  err: unknown;
};

type RpcTransaction = {
  transaction?: {
    message?: {
      accountKeys?: Array<string | { pubkey?: string }>;
      instructions?: unknown[];
    };
  };
  meta?: {
    err?: unknown;
    preTokenBalances?: TokenBalance[];
    postTokenBalances?: TokenBalance[];
    innerInstructions?: Array<{ instructions?: unknown[] }>;
  } | null;
  blockTime?: number | null;
};

type TokenBalance = {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount?: {
    amount?: string;
    decimals?: number;
    uiAmountString?: string;
  };
};

type ParsedInstruction = {
  program?: string;
  parsed?: {
    type?: string;
    info?: Record<string, unknown>;
  };
};

type TreasuryTransfer = {
  wallet: string;
  sol: number;
  stableUsd: number;
};

type PayoutRecipient = {
  caller: GroupCaller;
  wallet: string;
  isHomeGroup: boolean;
};

type RpcEnvelope<T> = {
  result?: T;
  error?: { message?: string };
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

function getRpcUrl(): string {
  return process.env["SOLANA_RPC_URL"] || "https://api.mainnet-beta.solana.com";
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const response = await fetch(getRpcUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Solana RPC returned HTTP ${response.status}`);
  }
  const payload = (await response.json()) as RpcEnvelope<T>;
  if (payload.error) {
    throw new Error(payload.error.message || `Solana RPC ${method} failed`);
  }
  if (payload.result === undefined) {
    throw new Error(`Solana RPC ${method} returned no result`);
  }
  return payload.result;
}

function instructionInfo(instruction: unknown): ParsedInstruction | null {
  const parsedInstruction = record(instruction);
  const parsed = record(parsedInstruction?.["parsed"]);
  const info = record(parsed?.["info"]);
  if (!parsed || !info) return null;
  return {
    program:
      typeof parsedInstruction?.["program"] === "string"
        ? parsedInstruction["program"]
        : undefined,
    parsed: {
      type: typeof parsed["type"] === "string" ? parsed["type"] : undefined,
      info,
    },
  };
}

function keyString(value: unknown): string | null {
  if (typeof value === "string") return value;
  const valueRecord = record(value);
  return typeof valueRecord?.["pubkey"] === "string"
    ? valueRecord["pubkey"]
    : null;
}

function parseTokenAmount(
  info: Record<string, unknown>,
  mint: string,
  sourceIndex: number | undefined,
  destinationIndex: number | undefined,
  balances: TokenBalance[],
): number | null {
  const tokenAmount = record(info["tokenAmount"]);
  const amountValue =
    typeof tokenAmount?.["uiAmountString"] === "string"
      ? tokenAmount["uiAmountString"]
      : typeof tokenAmount?.["amount"] === "string" ||
          typeof tokenAmount?.["amount"] === "number"
        ? tokenAmount["amount"]
        : typeof info["amount"] === "string" ||
            typeof info["amount"] === "number"
          ? info["amount"]
          : null;
  if (amountValue === null) return null;
  const amount = Number(amountValue);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (typeof tokenAmount?.["uiAmountString"] === "string") return amount;

  const decimals =
    (typeof tokenAmount?.["decimals"] === "number"
      ? tokenAmount["decimals"]
      : undefined) ??
    balances.find(
      (balance) =>
        balance.mint === mint &&
        (balance.accountIndex === sourceIndex ||
          balance.accountIndex === destinationIndex),
    )?.uiTokenAmount?.decimals;
  if (decimals === undefined || !Number.isInteger(decimals) || decimals < 0) {
    return null;
  }
  return amount / 10 ** decimals;
}

export function parseTreasuryTransfers(
  transaction: RpcTransaction,
  treasuryWallet = TREASURY_WALLET_ADDRESS,
): TreasuryTransfer[] {
  const message = transaction.transaction?.message;
  const meta = transaction.meta;
  if (!message || !meta || meta.err) return [];

  const accountKeys = message.accountKeys ?? [];
  const accountIndexByKey = new Map<string, number>();
  accountKeys.forEach((key, index) => {
    const address = keyString(key);
    if (address) accountIndexByKey.set(address, index);
  });
  const tokenBalances = [
    ...(meta.preTokenBalances ?? []),
    ...(meta.postTokenBalances ?? []),
  ];
  const accountOwner = new Map<number, string>();
  const tokenMintByAccount = new Map<number, string>();
  for (const balance of tokenBalances) {
    if (balance.owner) accountOwner.set(balance.accountIndex, balance.owner);
    tokenMintByAccount.set(balance.accountIndex, balance.mint);
  }

  const instructions = [
    ...(message.instructions ?? []),
    ...(meta.innerInstructions ?? []).flatMap(
      (group) => group.instructions ?? [],
    ),
  ];
  const transfers = new Map<string, TreasuryTransfer>();
  const addTransfer = (
    wallet: string,
    amount: number,
    asset: "sol" | "stable",
  ) => {
    if (!wallet || !Number.isFinite(amount) || amount <= 0) return;
    const existing = transfers.get(wallet) ?? {
      wallet,
      sol: 0,
      stableUsd: 0,
    };
    if (asset === "sol") existing.sol += amount;
    else existing.stableUsd += amount;
    transfers.set(wallet, existing);
  };

  for (const rawInstruction of instructions) {
    const instruction = instructionInfo(rawInstruction);
    const parsed = instruction?.parsed;
    const info = parsed?.info;
    if (!parsed || !info) continue;
    const source = typeof info["source"] === "string" ? info["source"] : null;
    const destination =
      typeof info["destination"] === "string" ? info["destination"] : null;
    if (!source || !destination) continue;

    if (parsed.type === "transfer" && instruction.program === "system") {
      if (source !== treasuryWallet) continue;
      const lamports = Number(info["lamports"]);
      if (Number.isFinite(lamports) && lamports > 0) {
        addTransfer(destination, lamports / SOL_LAMPORTS, "sol");
      }
      continue;
    }

    if (parsed.type !== "transfer" && parsed.type !== "transferChecked") {
      continue;
    }
    if (
      instruction.program !== "spl-token" &&
      instruction.program !== "spl-token-2022"
    ) {
      continue;
    }

    const sourceIndex = accountIndexByKey.get(source);
    const destinationIndex = accountIndexByKey.get(destination);
    const sourceOwner =
      (sourceIndex === undefined ? undefined : accountOwner.get(sourceIndex)) ??
      (typeof info["authority"] === "string" ? info["authority"] : undefined);
    if (sourceOwner !== treasuryWallet) continue;
    const destinationOwner =
      (destinationIndex === undefined
        ? undefined
        : accountOwner.get(destinationIndex)) ??
      (typeof info["owner"] === "string" ? info["owner"] : undefined);
    if (!destinationOwner) continue;

    const mint =
      (typeof info["mint"] === "string" ? info["mint"] : undefined) ??
      (sourceIndex === undefined
        ? undefined
        : tokenMintByAccount.get(sourceIndex)) ??
      (destinationIndex === undefined
        ? undefined
        : tokenMintByAccount.get(destinationIndex));
    if (!mint || !STABLECOIN_MINTS.has(mint)) continue;

    const amount = parseTokenAmount(
      info,
      mint,
      sourceIndex,
      destinationIndex,
      tokenBalances,
    );
    if (amount !== null) addTransfer(destinationOwner, amount, "stable");
  }
  return [...transfers.values()];
}

export async function getSolPriceUsd(): Promise<number> {
  const response = await fetch(
    `https://api.dexscreener.com/latest/dex/tokens/${SOL_USD_PAIR_TOKEN}`,
    { signal: AbortSignal.timeout(10_000) },
  );
  if (!response.ok) {
    throw new Error(`SOL price source returned HTTP ${response.status}`);
  }
  const payload = record(await response.json());
  const pairs = Array.isArray(payload?.["pairs"]) ? payload["pairs"] : [];
  const validPairs = pairs
    .map((pair) => record(pair))
    .filter(
      (pair) =>
        pair?.["chainId"] === "solana" &&
        Number.isFinite(Number(pair["priceUsd"])) &&
        Number(record(pair["liquidity"])?.["usd"] ?? 0) > 0,
    )
    .sort(
      (a, b) =>
        Number(record(b?.["liquidity"])?.["usd"] ?? 0) -
        Number(record(a?.["liquidity"])?.["usd"] ?? 0),
    );
  const price = Number(validPairs[0]?.["priceUsd"]);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error("SOL price source returned no usable price");
  }
  return price;
}

function buildGroupCaller(
  caller: typeof callersTable.$inferSelect,
  guildId: string,
  payoutWallet: string,
  profile?: typeof callerGroupProfilesTable.$inferSelect,
): GroupCaller {
  return {
    id: profile?.id ?? caller.id,
    callerId: caller.id,
    discordUserId: caller.discordUserId,
    username: caller.username,
    displayName: caller.displayName,
    avatarUrl: caller.avatarUrl,
    guildId,
    payoutWallet,
    certificationStatus:
      profile?.certificationStatus ?? caller.certificationStatus,
    certifiedAt: profile?.certifiedAt ?? caller.certifiedAt,
    certifiedBy: profile?.certifiedBy ?? caller.certifiedBy,
    certificationNotes:
      profile?.certificationNotes ?? caller.certificationNotes,
    createdAt: profile?.createdAt ?? caller.createdAt,
    updatedAt: profile?.updatedAt ?? caller.updatedAt,
  };
}

async function loadPayoutRecipients(): Promise<Map<string, PayoutRecipient[]>> {
  const profileRows = await db
    .select({ caller: callersTable, profile: callerGroupProfilesTable })
    .from(callerGroupProfilesTable)
    .innerJoin(
      callersTable,
      eq(callerGroupProfilesTable.callerId, callersTable.id),
    )
    .where(isNotNull(callerGroupProfilesTable.payoutWallet));
  const rootCallers = await db
    .select()
    .from(callersTable)
    .where(isNotNull(callersTable.payoutWallet));

  const byWallet = new Map<string, Map<number, PayoutRecipient>>();
  const addRecipient = (recipient: PayoutRecipient) => {
    const existingByCaller =
      byWallet.get(recipient.wallet) ?? new Map<number, PayoutRecipient>();
    const existing = existingByCaller.get(recipient.caller.callerId);
    if (!existing || (recipient.isHomeGroup && !existing.isHomeGroup)) {
      existingByCaller.set(recipient.caller.callerId, recipient);
    }
    byWallet.set(recipient.wallet, existingByCaller);
  };

  for (const { caller, profile } of profileRows) {
    if (!profile.payoutWallet) continue;
    addRecipient({
      caller: buildGroupCaller(
        caller,
        profile.guildId,
        profile.payoutWallet,
        profile,
      ),
      wallet: profile.payoutWallet,
      isHomeGroup: caller.guildId === profile.guildId,
    });
  }

  const homeProfiles = new Set(
    profileRows
      .filter(
        ({ caller, profile }) =>
          caller.guildId === profile.guildId && profile.payoutWallet,
      )
      .map(({ caller }) => caller.id),
  );
  for (const caller of rootCallers) {
    if (!caller.payoutWallet || homeProfiles.has(caller.id)) continue;
    addRecipient({
      caller: buildGroupCaller(caller, caller.guildId, caller.payoutWallet),
      wallet: caller.payoutWallet,
      isHomeGroup: true,
    });
  }

  return new Map(
    [...byWallet.entries()].map(([wallet, recipients]) => [
      wallet,
      [...recipients.values()],
    ]),
  );
}

// One account may span groups. Never guess between different saved wallets
// or notify multiple callers for one private reward transfer.
export function uniqueRecipient(
  recipients: ReadonlyMap<string, { caller: Pick<GroupCaller, 'callerId' | 'certificationStatus'> }[]>,
  callerId: number,
): string | null {
  const matches = [...recipients].filter(([, group]) =>
    group.some(r => r.caller.callerId === callerId));
  if (matches.length !== 1) return null;
  const [wallet, group] = matches[0]!;
  if (group.length !== 1 || group[0]?.caller.certificationStatus !== "certified") return null;
  return isValidSolanaPublicKey(wallet) ? wallet : null;
}

export async function rewardRecipient(callerId: number) {
  const payer = rewardPayer();
  const [state] = payer ? await db.select({ id: treasuryPaymentWatcherStateTable.id })
    .from(treasuryPaymentWatcherStateTable)
    .where(eq(treasuryPaymentWatcherStateTable.id, watcherId(payer))).limit(1) : [];
  const wallet = uniqueRecipient(await loadPayoutRecipients(), callerId);
  return { callerId, wallet, payer, watcherReady: !!state };
}

async function processTreasuryTransaction(
  signature: string,
  transaction: RpcTransaction,
  recipientsByWallet: Map<string, PayoutRecipient[]>,
  payer: string,
): Promise<void> {
  const transfers = parseTreasuryTransfers(transaction, payer);
  if (!transfers.length) return;

  const matched = transfers.flatMap((transfer) => {
    const recipients = recipientsByWallet.get(transfer.wallet) ?? [];
    if (payer !== TREASURY_WALLET_ADDRESS && recipients.length !== 1) return [];
    return recipients.map((recipient) => ({
      ...recipient,
      sol: transfer.sol,
      stableUsd: transfer.stableUsd,
    }));
  });
  if (!matched.length) return;

  const solPrice = matched.some((transfer) => transfer.sol > 0)
    ? await getSolPriceUsd()
    : 0;
  const totalsByCaller = new Map<
    number,
    { caller: GroupCaller; wallet: string; amountUsd: number }
  >();
  for (const match of matched) {
    const amountUsd = match.stableUsd + match.sol * solPrice;
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) continue;
    const existing = totalsByCaller.get(match.caller.callerId);
    if (existing) {
      existing.amountUsd += amountUsd;
    } else {
      totalsByCaller.set(match.caller.callerId, {
        caller: match.caller,
        wallet: match.wallet,
        amountUsd,
      });
    }
  }

  for (const [callerId, payment] of totalsByCaller) {
    await db
      .insert(treasuryPaymentNotificationsTable)
      .values({
        transactionSignature: signature,
        callerId,
        guildId: payment.caller.guildId,
        payoutWallet: payment.wallet,
        amountUsd: payment.amountUsd,
      })
      .onConflictDoNothing({
        target: [
          treasuryPaymentNotificationsTable.transactionSignature,
          treasuryPaymentNotificationsTable.callerId,
        ],
      });
  }
}

async function getCallerForNotification(input: {
  callerId: number;
  guildId: string;
  payoutWallet: string;
}): Promise<GroupCaller | null> {
  const [row] = await db
    .select({ caller: callersTable, profile: callerGroupProfilesTable })
    .from(callersTable)
    .leftJoin(
      callerGroupProfilesTable,
      and(
        eq(callerGroupProfilesTable.callerId, callersTable.id),
        eq(callerGroupProfilesTable.guildId, input.guildId),
      ),
    )
    .where(eq(callersTable.id, input.callerId))
    .limit(1);
  if (!row) return null;
  return buildGroupCaller(
    row.caller,
    input.guildId,
    input.payoutWallet,
    row.profile ?? undefined,
  );
}

async function sendPendingEarningsCards(): Promise<void> {
  const pending = await db
    .select()
    .from(treasuryPaymentNotificationsTable)
    .where(
      and(
        eq(treasuryPaymentNotificationsTable.status, "pending"),
        lte(treasuryPaymentNotificationsTable.nextAttemptAt, new Date()),
      ),
    )
    .orderBy(asc(treasuryPaymentNotificationsTable.createdAt))
    .limit(MAX_PENDING_DELIVERIES_PER_POLL);

  for (const payment of pending) {
    const caller = await getCallerForNotification(payment);
    if (!caller) {
      await db
        .update(treasuryPaymentNotificationsTable)
        .set({
          attempts: payment.attempts + 1,
          lastError: "Caller account is no longer available.",
          nextAttemptAt: new Date(
            Date.now() +
              Math.min(
                30_000 * 2 ** Math.min(payment.attempts, 10),
                MAX_RETRY_DELAY_MS,
              ),
          ),
        })
        .where(eq(treasuryPaymentNotificationsTable.id, payment.id));
      continue;
    }

    try {
      const result = await sendManualPayoutCard({
        caller,
        amountUsd: payment.amountUsd,
        sendPrivate: true,
        sendServer: false,
      });
      const nextAttempts = payment.attempts + 1;
      if (result.privateSent) {
        await db
          .update(treasuryPaymentNotificationsTable)
          .set({
            status: "sent",
            attempts: nextAttempts,
            lastError: null,
            sentAt: new Date(),
          })
          .where(eq(treasuryPaymentNotificationsTable.id, payment.id));
      } else {
        await db
          .update(treasuryPaymentNotificationsTable)
          .set({
            attempts: nextAttempts,
            lastError: "Private earnings-card delivery was not confirmed.",
            nextAttemptAt: new Date(
              Date.now() +
                Math.min(
                  30_000 * 2 ** Math.min(payment.attempts, 10),
                  MAX_RETRY_DELAY_MS,
                ),
            ),
          })
          .where(eq(treasuryPaymentNotificationsTable.id, payment.id));
      }
    } catch (error) {
      logger.warn(
        {
          notificationId: payment.id,
          error:
            error instanceof Error ? error.message : "Unknown delivery error",
        },
        "Treasury earnings card delivery failed",
      );
      await db
        .update(treasuryPaymentNotificationsTable)
        .set({
          attempts: payment.attempts + 1,
          lastError: "Private earnings-card delivery failed.",
          nextAttemptAt: new Date(
            Date.now() +
              Math.min(
                30_000 * 2 ** Math.min(payment.attempts, 10),
                MAX_RETRY_DELAY_MS,
              ),
          ),
        })
        .where(eq(treasuryPaymentNotificationsTable.id, payment.id));
    }
  }
}

async function getLatestSignature(payer: string): Promise<string | null> {
  const signatures = await rpc<RpcSignature[]>("getSignaturesForAddress", [
    payer,
    { commitment: "finalized", limit: 1 },
  ]);
  return signatures[0]?.signature ?? null;
}

async function getSignaturesSince(
  payer: string, lastSignature: string,
): Promise<RpcSignature[]> {
  const results: RpcSignature[] = [];
  let before: string | undefined;
  for (let page = 0; page < MAX_SIGNATURE_PAGES; page += 1) {
    const options: Record<string, unknown> = {
      commitment: "finalized",
      limit: 1000,
      until: lastSignature,
    };
    if (before) options["before"] = before;
    const signatures = await rpc<RpcSignature[]>("getSignaturesForAddress", [
      payer,
      options,
    ]);
    if (!signatures.length) break;
    const reachedCursor = signatures.some(
      (entry) => entry.signature === lastSignature,
    );
    results.push(
      ...signatures.filter((entry) => entry.signature !== lastSignature),
    );
    if (reachedCursor || signatures.length < 1000) break;
    before = signatures[signatures.length - 1]?.signature;
    if (!before) break;
  }
  return results.reverse();
}

async function updateWatcherCursor(payer: string, signature: string | null): Promise<void> {
  await db
    .insert(treasuryPaymentWatcherStateTable)
    .values({
      id: watcherId(payer),
      lastSignature: signature,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: treasuryPaymentWatcherStateTable.id,
      set: { lastSignature: signature, updatedAt: new Date() },
    });
}

async function pollWallet(payer: string): Promise<void> {
  const [state] = await db
    .select()
    .from(treasuryPaymentWatcherStateTable)
    .where(eq(treasuryPaymentWatcherStateTable.id, watcherId(payer)))
    .limit(1);
  if (!state) {
    const latestSignature = await getLatestSignature(payer);
    await updateWatcherCursor(payer, latestSignature);
    logger.info(
      { wallet: payer },
      "Treasury payout watcher initialized at the current chain position",
    );
    return;
  }

  const recipientsByWallet = await loadPayoutRecipients();
  const newSignatures = state.lastSignature
    ? await getSignaturesSince(payer, state.lastSignature)
    : (
        await rpc<RpcSignature[]>("getSignaturesForAddress", [
          payer,
          { commitment: "finalized", limit: 1000 },
        ])
      ).reverse();

  for (const entry of newSignatures) {
    if (!entry.err) {
      const transaction = await rpc<RpcTransaction | null>("getTransaction", [
        entry.signature,
        {
          commitment: "finalized",
          encoding: "jsonParsed",
          maxSupportedTransactionVersion: 1,
        },
      ]);
      if (!transaction) {
        logger.warn(
          { signature: entry.signature },
          "Finalized treasury transaction is not available yet",
        );
        return;
      }
      await processTreasuryTransaction(
        entry.signature,
        transaction,
        recipientsByWallet,
        payer,
      );
    }
    await updateWatcherCursor(payer, entry.signature);
  }
}

let polling = false;
let watcherTimer: NodeJS.Timeout | undefined;

export async function pollTreasuryPaymentsOnce(): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    const payer = rewardPayer();
    const results = await Promise.allSettled(
      (payer ? [TREASURY_WALLET_ADDRESS, payer] : [TREASURY_WALLET_ADDRESS]).map(pollWallet),
    );
    await sendPendingEarningsCards();
    for (const result of results) if (result.status === "rejected") throw result.reason;
    recordOperationSignal("treasuryWatcher", true);
  } catch (error) {
    recordOperationSignal(
      "treasuryWatcher",
      false,
      "Treasury watcher polling failed.",
    );
    throw error;
  } finally {
    polling = false;
  }
}

export function startTreasuryPaymentWatcher(): void {
  if (watcherTimer) return;
  void pollTreasuryPaymentsOnce().catch((error) => {
    logger.error({ err: error }, "Treasury payout watcher failed");
  });
  watcherTimer = setInterval(() => {
    void pollTreasuryPaymentsOnce().catch((error) => {
      logger.error({ err: error }, "Treasury payout watcher failed");
    });
  }, POLL_INTERVAL_MS);
  watcherTimer.unref();
}
