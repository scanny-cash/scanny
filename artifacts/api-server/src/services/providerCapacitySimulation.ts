import { scanSolanaTokenLive } from "./solanaScanner";

export type CapacityProvider =
  | "dexScreener"
  | "rugCheck"
  | "solanaRpc"
  | "solanaTracker";

export type SimulationPlatform = "telegram" | "discord" | "mixed";

export interface ProviderCapacitySimulationConfig {
  scansPerMinute: number;
  durationSeconds: number;
  concurrency: number;
  syntheticGroupCount: number;
  platform: SimulationPlatform;
  mockProviderLatencyMs: number;
  includeSolanaTracker: boolean;
  providerLimitsRps?: Partial<Record<CapacityProvider, number>>;
  providerFailEvery?: Partial<Record<CapacityProvider, number>>;
  telegramMessagesPerGroupPerMinute?: number;
  telegramGlobalMessagesPerSecond?: number;
  discordGlobalMessagesPerSecond?: number;
}

export interface ProviderCapacitySimulationReport {
  mode: "mock";
  liveProvidersTouched: false;
  scope: string;
  profile: ProviderCapacitySimulationConfig;
  scheduledScans: number;
  completedScans: number;
  failedScans: number;
  completedDuringLoad: number;
  completedDuringDrain: number;
  elapsedMs: number;
  drainMs: number;
  scansPerSecond: number;
  scanLatencyMs: { p50: number; p95: number; p99: number };
  queue: {
    peakDepth: number;
    depthAtLoadEnd: number;
    remainingAfterDrain: number;
  };
  providerRequests: Record<CapacityProvider, number>;
  providerFailures: Record<CapacityProvider, number>;
  providerRateLimits: Record<CapacityProvider, number>;
  providerLatencyMs: Record<CapacityProvider, { p50: number; p95: number; p99: number }>;
  outbound: {
    attempted: number;
    delivered: number;
    simulatedRateLimits: number;
  };
  retries: 0;
}

const providerIds: CapacityProvider[] = [
  "dexScreener",
  "rugCheck",
  "solanaRpc",
  "solanaTracker",
];
const mockRpcUrl = "https://solana-rpc.provider-simulation.invalid";
const mockTrackerApiKey = "provider-simulation-only";
const base58Alphabet =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

type ScanEvent = {
  index: number;
  groupId: string;
  platform: Exclude<SimulationPlatform, "mixed">;
  mint: string;
  arrivedAt: number;
};

type ProviderCounters = {
  requests: number;
  failures: number;
  rateLimits: number;
  recentRequests: number[];
};

function createCounters(): Record<CapacityProvider, ProviderCounters> {
  const empty = (): ProviderCounters => ({
    requests: 0,
    failures: 0,
    rateLimits: 0,
    recentRequests: [],
  });
  return {
    dexScreener: empty(),
    rugCheck: empty(),
    solanaRpc: empty(),
    solanaTracker: empty(),
  };
}

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)]!;
}

function latencySummary(values: number[]): { p50: number; p95: number; p99: number } {
  return {
    p50: Number(percentile(values, 0.5).toFixed(1)),
    p95: Number(percentile(values, 0.95).toFixed(1)),
    p99: Number(percentile(values, 0.99).toFixed(1)),
  };
}

function delay(milliseconds: number): Promise<void> {
  return milliseconds <= 0
    ? Promise.resolve()
    : new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function asProvider(url: URL): CapacityProvider | null {
  if (url.hostname === "api.dexscreener.com") return "dexScreener";
  if (url.hostname === "api.rugcheck.xyz") return "rugCheck";
  if (url.hostname === "solana-rpc.provider-simulation.invalid") return "solanaRpc";
  if (url.hostname === "data.solanatracker.io") return "solanaTracker";
  return null;
}

function syntheticMint(index: number): string {
  let value = BigInt(index + 1);
  let suffix = "";
  while (value > 0n) {
    suffix = base58Alphabet[Number(value % 58n)]! + suffix;
    value /= 58n;
  }
  return `${"1".repeat(Math.max(0, 32 - suffix.length))}${suffix}`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockProviderPayload(provider: CapacityProvider, url: URL, init?: RequestInit): unknown {
  if (provider === "dexScreener") {
    const mint = url.pathname.split("/").at(-1) || syntheticMint(0);
    return {
      pairs: [
        {
          chainId: "solana",
          dexId: "raydium",
          url: `https://dexscreener.com/solana/${mint}`,
          pairAddress: syntheticMint(9000),
          baseToken: { address: mint, name: "Simulation Token", symbol: "SIM" },
          priceUsd: "0.001",
          marketCap: 1_000_000,
          fdv: 1_200_000,
          liquidity: { usd: 100_000 },
          volume: { m5: 1_000, h1: 10_000, h6: 50_000, h24: 100_000 },
          priceChange: { m5: 1, h1: 2, h6: 4, h24: 8 },
          txns: { m5: { buys: 12, sells: 5 }, h24: { buys: 300, sells: 170 } },
          pairCreatedAt: Date.now() - 3_600_000,
          info: { imageUrl: "https://images.example.invalid/sim.png" },
        },
      ],
    };
  }

  if (provider === "rugCheck") {
    return { score: 100, score_normalised: 10, risks: [], lpLockedPct: 100 };
  }

  if (provider === "solanaRpc") {
    let method: string | undefined;
    try {
      method = JSON.parse(String(init?.body ?? "{}")).method as string | undefined;
    } catch {
      method = undefined;
    }
    return method === "getTokenLargestAccounts"
      ? {
          jsonrpc: "2.0",
          id: 2,
          result: { value: Array.from({ length: 10 }, () => ({ uiAmount: 10 })) },
        }
      : { jsonrpc: "2.0", id: 1, result: { value: { uiAmount: 1_000 } } };
  }

  if (provider === "solanaTracker" && url.pathname.endsWith("/holders")) {
    return {
      total: 1_000,
      accounts: [{ percentage: 1.5, age: { unix: Math.floor(Date.now() / 1000) - 604_800 } }],
    };
  }

  if (provider === "solanaTracker") {
    return {
      token: {
        image: "https://images.example.invalid/sim.png",
        creation: { created_time: Math.floor(Date.now() / 1000) - 86_400 },
      },
      holders: 1_000,
      risk: { top10: 25 },
      pools: [],
    };
  }

  return {};
}

function validateSimulationConfig(config: ProviderCapacitySimulationConfig): void {
  const finitePositive = (value: number) => Number.isFinite(value) && value > 0;
  if (!finitePositive(config.scansPerMinute)) {
    throw new Error("scansPerMinute must be a positive number.");
  }
  if (!finitePositive(config.durationSeconds) || config.durationSeconds > 600) {
    throw new Error("durationSeconds must be between 0 and 600.");
  }
  if (!Number.isInteger(config.concurrency) || config.concurrency < 1 || config.concurrency > 512) {
    throw new Error("concurrency must be an integer between 1 and 512.");
  }
  if (!Number.isInteger(config.syntheticGroupCount) || config.syntheticGroupCount < 1) {
    throw new Error("syntheticGroupCount must be a positive integer.");
  }
  for (const [name, limit] of [
    ["telegramMessagesPerGroupPerMinute", config.telegramMessagesPerGroupPerMinute],
    ["telegramGlobalMessagesPerSecond", config.telegramGlobalMessagesPerSecond],
    ["discordGlobalMessagesPerSecond", config.discordGlobalMessagesPerSecond],
  ] as const) {
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new Error(`${name} must be a positive integer when provided.`);
    }
  }
  if (!Number.isFinite(config.mockProviderLatencyMs) || config.mockProviderLatencyMs < 0) {
    throw new Error("mockProviderLatencyMs must be zero or greater.");
  }
  const eventCount = Math.ceil((config.scansPerMinute * config.durationSeconds) / 60);
  if (eventCount > 100_000) {
    throw new Error("The mock run is capped at 100,000 scheduled scans.");
  }
  for (const [provider, limit] of Object.entries(config.providerLimitsRps ?? {})) {
    if (!providerIds.includes(provider as CapacityProvider) || !Number.isFinite(limit) || limit! <= 0) {
      throw new Error(`Invalid mock rate limit for ${provider}.`);
    }
  }
  for (const [provider, every] of Object.entries(config.providerFailEvery ?? {})) {
    if (!providerIds.includes(provider as CapacityProvider) || !Number.isInteger(every) || every! < 1) {
      throw new Error(`Invalid mock failure interval for ${provider}.`);
    }
  }
}

class FakeOutboundSender {
  private readonly telegramGlobal = new Map<string, number[]>();
  private readonly telegramByGroup = new Map<string, number[]>();
  private readonly discordGlobal: number[] = [];
  attempted = 0;
  delivered = 0;
  simulatedRateLimits = 0;

  constructor(private readonly config: ProviderCapacitySimulationConfig) {}

  send(platform: Exclude<SimulationPlatform, "mixed">, groupId: string): boolean {
    this.attempted += 1;
    const now = performance.now();
    if (platform === "telegram") {
      const globalRecent = (this.telegramGlobal.get("all") ?? []).filter(
        (time) => now - time < 1_000,
      );
      const groupRecent = (this.telegramByGroup.get(groupId) ?? []).filter(
        (time) => now - time < 60_000,
      );
      const globalLimit = this.config.telegramGlobalMessagesPerSecond ?? 30;
      const groupLimit = this.config.telegramMessagesPerGroupPerMinute ?? 20;
      if (globalRecent.length >= globalLimit || groupRecent.length >= groupLimit) {
        this.simulatedRateLimits += 1;
        this.telegramGlobal.set("all", globalRecent);
        this.telegramByGroup.set(groupId, groupRecent);
        return false;
      }
      globalRecent.push(now);
      groupRecent.push(now);
      this.telegramGlobal.set("all", globalRecent);
      this.telegramByGroup.set(groupId, groupRecent);
    } else if (this.config.discordGlobalMessagesPerSecond !== undefined) {
      while (this.discordGlobal[0] !== undefined && now - this.discordGlobal[0] >= 1_000) {
        this.discordGlobal.shift();
      }
      if (this.discordGlobal.length >= this.config.discordGlobalMessagesPerSecond) {
        this.simulatedRateLimits += 1;
        return false;
      }
      this.discordGlobal.push(now);
    }
    this.delivered += 1;
    return true;
  }
}

export async function runProviderCapacitySimulation(
  config: ProviderCapacitySimulationConfig,
): Promise<ProviderCapacitySimulationReport> {
  validateSimulationConfig(config);

  const counters = createCounters();
  const providerLatencySamples = Object.fromEntries(
    providerIds.map((provider) => [provider, [] as number[]]),
  ) as Record<CapacityProvider, number[]>;
  const providerRateLimits = config.providerLimitsRps ?? {};
  const providerFailures = config.providerFailEvery ?? {};
  const deniedExternalRequests = { count: 0 };
  const sender = new FakeOutboundSender(config);

  const mockFetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const startedAt = performance.now();
    let url: URL;
    try {
      url = new URL(input instanceof Request ? input.url : String(input));
    } catch {
      deniedExternalRequests.count += 1;
      throw new Error("Mock mode blocked an unrecognized network request.");
    }
    const provider = asProvider(url);
    if (!provider) {
      deniedExternalRequests.count += 1;
      throw new Error("Mock mode blocked an unregistered external provider.");
    }

    const providerCounters = counters[provider];
    providerCounters.requests += 1;
    const attempt = providerCounters.requests;
    const recent = providerCounters.recentRequests.filter(
      (time) => startedAt - time < 1_000,
    );
    const limit = providerRateLimits[provider];
    if (limit !== undefined && recent.length >= limit) {
      providerCounters.rateLimits += 1;
      providerCounters.failures += 1;
      providerCounters.recentRequests = recent;
      return jsonResponse({ error: "simulated provider rate limit" }, 429);
    }
    recent.push(startedAt);
    providerCounters.recentRequests = recent;

    const failEvery = providerFailures[provider];
    const injectedFailure = failEvery !== undefined && attempt % failEvery === 0;
    await delay(config.mockProviderLatencyMs);
    const response = injectedFailure
      ? jsonResponse({ error: "simulated provider failure" }, 503)
      : jsonResponse(mockProviderPayload(provider, url, init));
    if (response.status >= 400) providerCounters.failures += 1;
    providerLatencySamples[provider].push(performance.now() - startedAt);
    return response;
  };

  const queue: ScanEvent[] = [];
  const waitingConsumers: Array<() => void> = [];
  const scanLatencies: number[] = [];
  let queuePeakDepth = 0;
  let producerFinished = false;
  let completedScans = 0;
  let failedScans = 0;
  let completedDuringLoad = 0;
  let producerFinishedAt = 0;

  const scheduledScans = Math.ceil(
    (config.scansPerMinute * config.durationSeconds) / 60,
  );
  const intervalMs = 60_000 / config.scansPerMinute;
  const startedAt = performance.now();

  const dequeue = async (): Promise<ScanEvent | undefined> => {
    while (queue.length === 0 && !producerFinished) {
      await new Promise<void>((resolve) => waitingConsumers.push(resolve));
    }
    return queue.shift();
  };

  const wakeConsumers = (count = waitingConsumers.length): void => {
    for (let index = 0; index < count; index += 1) {
      waitingConsumers.shift()?.();
    }
  };

  const workers = Array.from({ length: config.concurrency }, async () => {
    while (true) {
      const event = await dequeue();
      if (!event) return;
      try {
        await scanSolanaTokenLive(event.mint, {
          rpcUrl: mockRpcUrl,
          solanaTrackerApiKey: config.includeSolanaTracker ? mockTrackerApiKey : "",
          fetchImpl: mockFetch as typeof fetch,
        });
      } catch {
        failedScans += 1;
      }
      sender.send(event.platform, event.groupId);
      const finishedAt = performance.now();
      scanLatencies.push(finishedAt - event.arrivedAt);
      completedScans += 1;
      if (finishedAt <= producerFinishedAt || !producerFinishedAt) {
        completedDuringLoad += 1;
      }
    }
  });

  for (let index = 0; index < scheduledScans; index += 1) {
    const dueAt = startedAt + index * intervalMs;
    await delay(Math.max(0, dueAt - performance.now()));
    const platform =
      config.platform === "mixed"
        ? index % 2 === 0
          ? "telegram"
          : "discord"
        : config.platform;
    queue.push({
      index,
      platform,
      groupId: `${platform}-synthetic-${index % config.syntheticGroupCount}`,
      mint: syntheticMint(index),
      arrivedAt: performance.now(),
    });
    queuePeakDepth = Math.max(queuePeakDepth, queue.length);
    wakeConsumers(1);
  }

  producerFinishedAt = performance.now();
  producerFinished = true;
  wakeConsumers();
  await Promise.all(workers);

  if (deniedExternalRequests.count > 0) {
    throw new Error("Mock mode attempted an unregistered external network request.");
  }

  const endedAt = performance.now();
  const elapsedMs = endedAt - startedAt;
  const drainMs = Math.max(0, endedAt - producerFinishedAt);
  const totalProviderRequests = Object.fromEntries(
    providerIds.map((provider) => [provider, counters[provider].requests]),
  ) as Record<CapacityProvider, number>;
  const totalProviderFailures = Object.fromEntries(
    providerIds.map((provider) => [provider, counters[provider].failures]),
  ) as Record<CapacityProvider, number>;
  const totalProviderRateLimits = Object.fromEntries(
    providerIds.map((provider) => [provider, counters[provider].rateLimits]),
  ) as Record<CapacityProvider, number>;
  const providerLatencyMs = Object.fromEntries(
    providerIds.map((provider) => [
      provider,
      latencySummary(providerLatencySamples[provider]),
    ]),
  ) as Record<CapacityProvider, { p50: number; p95: number; p99: number }>;

  return {
    mode: "mock",
    liveProvidersTouched: false,
    scope:
      "Runs scanSolanaTokenLive with stubbed provider HTTP responses and a fake outbound sender. It excludes database writes and real bot delivery.",
    profile: config,
    scheduledScans,
    completedScans,
    failedScans,
    completedDuringLoad,
    completedDuringDrain: completedScans - completedDuringLoad,
    elapsedMs: Number(elapsedMs.toFixed(1)),
    drainMs: Number(drainMs.toFixed(1)),
    scansPerSecond: Number((completedScans / Math.max(0.001, elapsedMs / 1_000)).toFixed(2)),
    scanLatencyMs: latencySummary(scanLatencies),
    queue: {
      peakDepth: queuePeakDepth,
      depthAtLoadEnd: Math.max(0, scheduledScans - completedDuringLoad),
      remainingAfterDrain: queue.length,
    },
    providerRequests: totalProviderRequests,
    providerFailures: totalProviderFailures,
    providerRateLimits: totalProviderRateLimits,
    providerLatencyMs,
    outbound: {
      attempted: sender.attempted,
      delivered: sender.delivered,
      simulatedRateLimits: sender.simulatedRateLimits,
    },
    retries: 0,
  };
}

export function getProviderCapacitySimulationDefaults(): ProviderCapacitySimulationConfig {
  return {
    scansPerMinute: 120,
    durationSeconds: 10,
    concurrency: 1,
    syntheticGroupCount: 100,
    platform: "mixed",
    mockProviderLatencyMs: 100,
    includeSolanaTracker: true,
    telegramMessagesPerGroupPerMinute: 20,
    telegramGlobalMessagesPerSecond: 30,
  };
}
