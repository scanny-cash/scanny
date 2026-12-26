import {
  getProviderCapacitySimulationDefaults,
  runProviderCapacitySimulation,
  type CapacityProvider,
  type ProviderCapacitySimulationConfig,
  type SimulationPlatform,
} from "../services/providerCapacitySimulation";
import {
  runGuardedProviderProbe,
  type GuardedProviderProbeConfig,
  type LiveProbeProvider,
} from "../services/providerLiveProbe";

const providers: CapacityProvider[] = [
  "geckoTerminal",
  "rugCheck",
  "solanaRpc",
  "solanaTracker",
];

function readArguments(args: string[]): Map<string, string> {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`);
    const equalsAt = arg.indexOf("=");
    const name = arg.slice(2, equalsAt === -1 ? undefined : equalsAt);
    const inlineValue = equalsAt === -1 ? undefined : arg.slice(equalsAt + 1);
    if (inlineValue !== undefined) {
      values.set(name, inlineValue);
      continue;
    }
    const next = args[index + 1];
    if (next && !next.startsWith("--")) {
      values.set(name, next);
      index += 1;
    } else {
      values.set(name, "true");
    }
  }
  return values;
}

function numberArg(
  values: Map<string, string>,
  name: string,
  fallback: number,
): number {
  const raw = values.get(name);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) throw new Error(`--${name} must be a number.`);
  return parsed;
}

function parseProviderLimits(value: string | undefined): Partial<Record<CapacityProvider, number>> {
  if (!value) return {};
  const limits: Partial<Record<CapacityProvider, number>> = {};
  for (const entry of value.split(",")) {
    const [provider, rawLimit] = entry.split("=", 2);
    const limit = Number(rawLimit);
    if (!providers.includes(provider as CapacityProvider) || !Number.isFinite(limit) || limit <= 0) {
      throw new Error(
        `Invalid provider limit "${entry}". Use provider=positiveRps, e.g. rugCheck=1.`,
      );
    }
    limits[provider as CapacityProvider] = limit;
  }
  return limits;
}

function parseProviderFailures(value: string | undefined): Partial<Record<CapacityProvider, number>> {
  if (!value) return {};
  const failures: Partial<Record<CapacityProvider, number>> = {};
  for (const entry of value.split(",")) {
    const [provider, rawEvery] = entry.split("=", 2);
    const every = Number(rawEvery);
    if (!providers.includes(provider as CapacityProvider) || !Number.isInteger(every) || every < 1) {
      throw new Error(
        `Invalid provider failure "${entry}". Use provider=positiveInteger, e.g. geckoTerminal=10.`,
      );
    }
    failures[provider as CapacityProvider] = every;
  }
  return failures;
}

function readProbeConfigFromEnvironment(): GuardedProviderProbeConfig {
  if (
    process.env["PROVIDER_PROBE_ENABLED"] !== "true" ||
    process.env["PROVIDER_PROBE_APPROVED"] !== "true"
  ) {
    throw new Error(
      "Live provider probes are disabled until explicitly enabled and approved; no external request was sent.",
    );
  }
  const provider = process.env["PROVIDER_PROBE_PROVIDER"] as LiveProbeProvider | undefined;
  if (!provider || !providers.includes(provider)) {
    throw new Error("Set PROVIDER_PROBE_PROVIDER to one provider before using live-probe mode.");
  }
  const requiredNumber = (name: string): number => {
    const raw = process.env[name];
    if (!raw?.trim()) throw new Error(`Set ${name} before using live-probe mode.`);
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error(`${name} must be a number.`);
    return value;
  };
  const mint = process.env["PROVIDER_PROBE_MINT"]?.trim();
  if (!mint) throw new Error("Set PROVIDER_PROBE_MINT before using live-probe mode.");
  return {
    enabled: process.env["PROVIDER_PROBE_ENABLED"] === "true",
    explicitlyApproved: process.env["PROVIDER_PROBE_APPROVED"] === "true",
    provider,
    mint,
    requestsPerSecond: requiredNumber("PROVIDER_PROBE_REQUESTS_PER_SECOND"),
    approvedMaxRequestsPerSecond: requiredNumber("PROVIDER_PROBE_APPROVED_MAX_RPS"),
    maxRequests: requiredNumber("PROVIDER_PROBE_MAX_REQUESTS"),
    maxDurationSeconds: requiredNumber("PROVIDER_PROBE_MAX_DURATION_SECONDS"),
    costPerRequestUsd: requiredNumber("PROVIDER_PROBE_COST_PER_REQUEST_USD"),
    costCeilingUsd: requiredNumber("PROVIDER_PROBE_COST_CEILING_USD"),
  };
}

function usage(): void {
  console.log(
    [
      "Mock mode (default; never contacts providers):",
      "  pnpm --filter @workspace/api-server run capacity:simulate -- --scans-per-minute=1000 --duration-seconds=60 --concurrency=20 --groups=1000",
      "Optional mock scenarios:",
      "  --platform=telegram|discord|mixed --mock-latency-ms=100 --provider-limits=rugCheck=1,solanaTracker=3",
      "  --provider-fail-every=geckoTerminal=10 --no-tracker",
      "  --telegram-global-rps=30 --telegram-group-per-minute=20 --discord-global-rps=N",
      "Live provider probe (disabled unless every approval and cap is set):",
      "  Use --mode=live-probe and set PROVIDER_PROBE_ENABLED=true, PROVIDER_PROBE_APPROVED=true,",
      "  PROVIDER_PROBE_PROVIDER, PROVIDER_PROBE_MINT, PROVIDER_PROBE_REQUESTS_PER_SECOND,",
      "  PROVIDER_PROBE_APPROVED_MAX_RPS, PROVIDER_PROBE_MAX_REQUESTS,",
      "  PROVIDER_PROBE_MAX_DURATION_SECONDS, PROVIDER_PROBE_COST_PER_REQUEST_USD,",
      "  and PROVIDER_PROBE_COST_CEILING_USD. See PROVIDER_CAPACITY.md before any live probe.",
    ].join("\n"),
  );
}

async function main(): Promise<void> {
  const args = readArguments(process.argv.slice(2));
  if (args.has("help")) {
    usage();
    return;
  }
  const mode = args.get("mode") ?? "mock";
  if (mode === "live-probe") {
    const report = await runGuardedProviderProbe(readProbeConfigFromEnvironment());
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (mode !== "mock") {
    throw new Error("Use --mode=mock or --mode=live-probe.");
  }

  const defaults = getProviderCapacitySimulationDefaults();
  const platform = (args.get("platform") ?? defaults.platform) as SimulationPlatform;
  if (!["telegram", "discord", "mixed"].includes(platform)) {
    throw new Error("--platform must be telegram, discord, or mixed.");
  }

  const config: ProviderCapacitySimulationConfig = {
    ...defaults,
    scansPerMinute: numberArg(args, "scans-per-minute", defaults.scansPerMinute),
    durationSeconds: numberArg(args, "duration-seconds", defaults.durationSeconds),
    concurrency: numberArg(args, "concurrency", defaults.concurrency),
    syntheticGroupCount: numberArg(args, "groups", defaults.syntheticGroupCount),
    platform,
    mockProviderLatencyMs: numberArg(
      args,
      "mock-latency-ms",
      defaults.mockProviderLatencyMs,
    ),
    includeSolanaTracker: args.get("no-tracker") !== "true",
    providerLimitsRps: parseProviderLimits(args.get("provider-limits")),
    providerFailEvery: parseProviderFailures(args.get("provider-fail-every")),
    telegramGlobalMessagesPerSecond: numberArg(
      args,
      "telegram-global-rps",
      defaults.telegramGlobalMessagesPerSecond ?? 30,
    ),
    telegramMessagesPerGroupPerMinute: numberArg(
      args,
      "telegram-group-per-minute",
      defaults.telegramMessagesPerGroupPerMinute ?? 20,
    ),
    discordGlobalMessagesPerSecond: args.has("discord-global-rps")
      ? numberArg(args, "discord-global-rps", 0)
      : undefined,
  };

  const report = await runProviderCapacitySimulation(config);
  console.log(JSON.stringify(report, null, 2));
}

await main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown simulation error.";
  console.error(message);
  if (message.includes("Live provider probes are disabled")) {
    console.error("No external provider request was sent.");
  }
  process.exitCode = 1;
});
