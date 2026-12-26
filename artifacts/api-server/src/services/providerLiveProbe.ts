import { marketUrl } from "./geckoMarket";
import { isValidSolanaAddress } from "./solanaScanner";

export type LiveProbeProvider =
  | "geckoTerminal"
  | "rugCheck"
  | "solanaRpc"
  | "solanaTracker";

export interface GuardedProviderProbeConfig {
  enabled: boolean;
  explicitlyApproved: boolean;
  provider: LiveProbeProvider;
  mint: string;
  requestsPerSecond: number;
  approvedMaxRequestsPerSecond: number;
  maxRequests: number;
  maxDurationSeconds: number;
  costPerRequestUsd: number;
  costCeilingUsd: number;
}

export interface GuardedProviderProbeReport {
  mode: "live-probe";
  liveProvidersTouched: true;
  provider: LiveProbeProvider;
  attemptedRequests: number;
  successfulRequests: number;
  failedRequests: number;
  rateLimitedRequests: number;
  statusCodes: Record<string, number>;
  latencyMs: { p50: number; p95: number; p99: number };
  estimatedMaximumCostUsd: number;
  elapsedMs: number;
  stoppedBecause: string;
}

export interface ProviderProbeEnvironment {
  SOLANA_RPC_URL?: string;
  SOLANA_TRACKER_API_KEY?: string;
}

const HARD_MAX_REQUESTS = 5_000;
const HARD_MAX_DURATION_SECONDS = 300;
const HARD_MAX_REQUESTS_PER_SECOND = 100;
const PRIVATE_PUBLIC_RPC_HOSTS = new Set([
  "api.mainnet-beta.solana.com",
  "api.mainnet.solana.com",
]);
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function validateConfig(config: GuardedProviderProbeConfig): number {
  if (!config.enabled || !config.explicitlyApproved) {
    throw new Error("Live provider probes are disabled until explicitly enabled and approved.");
  }
  if (!BASE58_ADDRESS.test(config.mint) || !isValidSolanaAddress(config.mint)) {
    throw new Error("A valid Solana mint is required for a live provider probe.");
  }
  if (
    !Number.isFinite(config.requestsPerSecond) ||
    config.requestsPerSecond <= 0 ||
    config.requestsPerSecond > HARD_MAX_REQUESTS_PER_SECOND
  ) {
    throw new Error(`requestsPerSecond must be between 0 and ${HARD_MAX_REQUESTS_PER_SECOND}.`);
  }
  if (
    !Number.isFinite(config.approvedMaxRequestsPerSecond) ||
    config.approvedMaxRequestsPerSecond <= 0 ||
    config.requestsPerSecond > config.approvedMaxRequestsPerSecond
  ) {
    throw new Error("The requested rate exceeds the explicitly approved provider rate.");
  }
  if (
    !Number.isInteger(config.maxRequests) ||
    config.maxRequests < 1 ||
    config.maxRequests > HARD_MAX_REQUESTS
  ) {
    throw new Error(`maxRequests must be an integer from 1 to ${HARD_MAX_REQUESTS}.`);
  }
  if (
    !Number.isFinite(config.maxDurationSeconds) ||
    config.maxDurationSeconds < 1 ||
    config.maxDurationSeconds > HARD_MAX_DURATION_SECONDS
  ) {
    throw new Error(
      `maxDurationSeconds must be between 1 and ${HARD_MAX_DURATION_SECONDS}.`,
    );
  }
  if (
    !Number.isFinite(config.costPerRequestUsd) ||
    config.costPerRequestUsd < 0 ||
    !Number.isFinite(config.costCeilingUsd) ||
    config.costCeilingUsd < 0
  ) {
    throw new Error("A non-negative cost estimate and ceiling are required.");
  }

  const estimatedMaximumCost = config.maxRequests * config.costPerRequestUsd;
  if (estimatedMaximumCost > config.costCeilingUsd) {
    throw new Error("The maximum estimated cost exceeds the approved cost ceiling.");
  }
  return Number(estimatedMaximumCost.toFixed(6));
}

function createRequest(
  provider: LiveProbeProvider,
  mint: string,
  index: number,
  environment: ProviderProbeEnvironment,
): { url: string; init: RequestInit } {
  if (provider === "geckoTerminal") {
    return {
      url: marketUrl([mint]),
      init: { redirect: "error", headers: { Accept: "application/json" } },
    };
  }
  if (provider === "rugCheck") {
    return {
      url: `https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(mint)}/report/summary`,
      init: { headers: { Accept: "application/json" } },
    };
  }
  if (provider === "solanaRpc") {
    const endpoint = environment.SOLANA_RPC_URL?.trim();
    if (!endpoint) {
      throw new Error("Set a dedicated SOLANA_RPC_URL before probing an RPC provider.");
    }
    let parsedEndpoint: URL;
    try {
      parsedEndpoint = new URL(endpoint);
    } catch {
      throw new Error("SOLANA_RPC_URL must be a valid HTTPS endpoint.");
    }
    if (parsedEndpoint.protocol !== "https:") {
      throw new Error("SOLANA_RPC_URL must be a valid HTTPS endpoint.");
    }
    const host = parsedEndpoint.hostname.toLowerCase();
    if (PRIVATE_PUBLIC_RPC_HOSTS.has(host)) {
      throw new Error("The shared public Solana RPC is not eligible for a live load probe.");
    }
    const method = index % 2 === 0 ? "getTokenSupply" : "getTokenLargestAccounts";
    return {
      url: endpoint,
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: index + 1,
          method,
          params: [mint],
        }),
      },
    };
  }

  const apiKey = environment.SOLANA_TRACKER_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("Solana Tracker probe requires its API key in the environment.");
  }
  const baseUrl = `https://data.solanatracker.io/tokens/${encodeURIComponent(mint)}`;
  return {
    url:
      index % 2 === 0
        ? baseUrl
        : `${baseUrl}/holders?enrich=age`,
    init: {
      headers: {
        Accept: "application/json",
        "x-api-key": apiKey,
      },
    },
  };
}

function summarize(values: number[]): { p50: number; p95: number; p99: number } {
  if (values.length === 0) return { p50: 0, p95: 0, p99: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (fraction: number) =>
    Number(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)]!.toFixed(1));
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}

function wait(milliseconds: number): Promise<void> {
  return milliseconds <= 0
    ? Promise.resolve()
    : new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function runGuardedProviderProbe(
  config: GuardedProviderProbeConfig,
  options: {
    fetchImpl?: typeof fetch;
    environment?: ProviderProbeEnvironment;
  } = {},
): Promise<GuardedProviderProbeReport> {
  const estimatedMaximumCostUsd = validateConfig(config);
  const environment = options.environment ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const latencies: number[] = [];
  const statusCodes: Record<string, number> = {};
  const startedAt = performance.now();
  const intervalMs = 1_000 / config.requestsPerSecond;
  let attemptedRequests = 0;
  let successfulRequests = 0;
  let failedRequests = 0;
  let rateLimitedRequests = 0;
  let stoppedBecause = "request cap reached";

  for (let index = 0; index < config.maxRequests; index += 1) {
    const dueAt = startedAt + index * intervalMs;
    let remainingMs = config.maxDurationSeconds * 1_000 - (performance.now() - startedAt);
    if (remainingMs <= 0) {
      stoppedBecause = "duration cap reached";
      break;
    }
    await wait(Math.max(0, dueAt - performance.now()));
    remainingMs = config.maxDurationSeconds * 1_000 - (performance.now() - startedAt);
    if (remainingMs <= 0) {
      stoppedBecause = "duration cap reached";
      break;
    }
    const request = createRequest(config.provider, config.mint, index, environment);
    const requestStartedAt = performance.now();
    attemptedRequests += 1;
    let response: Response;
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      Math.max(1, Math.min(7_000, remainingMs)),
    );
    try {
      response = await fetchImpl(request.url, {
        ...request.init,
        signal: controller.signal,
      });
    } catch {
      failedRequests += 1;
      stoppedBecause = "network error or timeout; stopped without retry";
      break;
    } finally {
      clearTimeout(timeout);
    }
    await response.body?.cancel().catch(() => undefined);
    latencies.push(performance.now() - requestStartedAt);
    statusCodes[String(response.status)] = (statusCodes[String(response.status)] ?? 0) + 1;
    if (response.ok) {
      successfulRequests += 1;
      continue;
    }
    failedRequests += 1;
    if (response.status === 429) {
      rateLimitedRequests += 1;
      stoppedBecause = "provider rate-limited the probe; stopped without retry";
    } else if (response.status >= 500) {
      stoppedBecause = "provider returned a server error; stopped without retry";
    } else {
      stoppedBecause = `provider returned HTTP ${response.status}; stopped without retry`;
    }
    break;
  }

  return {
    mode: "live-probe",
    liveProvidersTouched: true,
    provider: config.provider,
    attemptedRequests,
    successfulRequests,
    failedRequests,
    rateLimitedRequests,
    statusCodes,
    latencyMs: summarize(latencies),
    estimatedMaximumCostUsd,
    elapsedMs: Number((performance.now() - startedAt).toFixed(1)),
    stoppedBecause,
  };
}
