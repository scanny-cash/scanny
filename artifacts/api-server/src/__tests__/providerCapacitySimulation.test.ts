import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getProviderCapacitySimulationDefaults,
  runProviderCapacitySimulation,
  type ProviderCapacitySimulationConfig,
} from "../services/providerCapacitySimulation";
import {
  runGuardedProviderProbe,
  type GuardedProviderProbeConfig,
} from "../services/providerLiveProbe";

const mint = "11111111111111111111111111111111";

function simulationConfig(
  overrides: Partial<ProviderCapacitySimulationConfig> = {},
): ProviderCapacitySimulationConfig {
  return {
    ...getProviderCapacitySimulationDefaults(),
    scansPerMinute: 120,
    durationSeconds: 1,
    concurrency: 2,
    syntheticGroupCount: 4,
    platform: "mixed",
    mockProviderLatencyMs: 0,
    includeSolanaTracker: true,
    ...overrides,
  };
}

function probeConfig(
  overrides: Partial<GuardedProviderProbeConfig> = {},
): GuardedProviderProbeConfig {
  return {
    enabled: true,
    explicitlyApproved: true,
    provider: "geckoTerminal",
    mint,
    requestsPerSecond: 100,
    approvedMaxRequestsPerSecond: 100,
    maxRequests: 3,
    maxDurationSeconds: 5,
    costPerRequestUsd: 0,
    costCeilingUsd: 0,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("provider capacity simulation", () => {
  it("runs the real scan function with every provider request mocked", async () => {
    const originalFetch = globalThis.fetch;
    const externalFetch = vi.fn(originalFetch);
    globalThis.fetch = externalFetch;

    try {
      const report = await runProviderCapacitySimulation(
        simulationConfig({ providerLimitsRps: { rugCheck: 1 } }),
      );

      expect(report.liveProvidersTouched).toBe(false);
      expect(report.scheduledScans).toBe(2);
      expect(report.completedScans).toBe(2);
      expect(report.providerRequests).toEqual({
        geckoTerminal: 4,
        rugCheck: 2,
        solanaRpc: 4,
        solanaTracker: 0,
      });
      expect(report.providerRateLimits.rugCheck).toBe(1);
      expect(report.providerFailures.rugCheck).toBe(1);
      expect(report.retries).toBe(0);
      expect(externalFetch).not.toHaveBeenCalled();
      expect(globalThis.fetch).toBe(externalFetch);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("reports queue growth and simulated Telegram group throttling", async () => {
    const report = await runProviderCapacitySimulation(
      simulationConfig({
        scansPerMinute: 6_000,
        durationSeconds: 1,
        concurrency: 1,
        syntheticGroupCount: 1,
        platform: "telegram",
        mockProviderLatencyMs: 30,
        includeSolanaTracker: false,
      }),
    );

    expect(report.scheduledScans).toBe(100);
    expect(report.completedScans).toBe(100);
    expect(report.queue.peakDepth).toBeGreaterThan(1);
    expect(report.queue.depthAtLoadEnd).toBeGreaterThan(0);
    expect(report.completedDuringDrain).toBeGreaterThan(0);
    expect(report.outbound.attempted).toBe(100);
    expect(report.outbound.delivered).toBeLessThan(100);
    expect(report.outbound.simulatedRateLimits).toBeGreaterThan(0);
  });
});

describe("guarded live provider probe", () => {
  it("refuses a probe unless it is both enabled and explicitly approved", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    await expect(
      runGuardedProviderProbe(
        probeConfig({ enabled: false, explicitlyApproved: false }),
        { fetchImpl: fetchMock },
      ),
    ).rejects.toThrow("disabled until explicitly enabled and approved");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects caps that exceed the approved rate or cost ceiling before fetching", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    await expect(
      runGuardedProviderProbe(
        probeConfig({ requestsPerSecond: 2, approvedMaxRequestsPerSecond: 1 }),
        { fetchImpl: fetchMock },
      ),
    ).rejects.toThrow("exceeds the explicitly approved provider rate");
    await expect(
      runGuardedProviderProbe(
        probeConfig({ maxRequests: 10, costPerRequestUsd: 0.01, costCeilingUsd: 0.05 }),
        { fetchImpl: fetchMock },
      ),
    ).rejects.toThrow("exceeds the approved cost ceiling");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops at the first simulated provider 429 without retrying", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 429 }));
    const report = await runGuardedProviderProbe(probeConfig(), {
      fetchImpl: fetchMock,
      environment: {},
    });

    expect(report.attemptedRequests).toBe(1);
    expect(report.successfulRequests).toBe(0);
    expect(report.rateLimitedRequests, JSON.stringify(report)).toBe(1);
    expect(report.stoppedBecause).toContain("stopped without retry");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("requires a dedicated RPC URL rather than probing the shared public endpoint", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    await expect(
      runGuardedProviderProbe(probeConfig({ provider: "solanaRpc" }), {
        fetchImpl: fetchMock,
        environment: { SOLANA_RPC_URL: "https://api.mainnet-beta.solana.com" },
      }),
    ).rejects.toThrow("shared public Solana RPC is not eligible");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
