import { beforeEach, describe, expect, it } from "vitest";
import {
  getOperationSignal,
  recordOperationSignal,
  resetOperationSignalsForTests,
  resolveConnectionStatus,
  resolveOperationSignalStatus,
} from "../services/operationsHealth";

describe("operations health signals", () => {
  beforeEach(() => {
    resetOperationSignalsForTests();
  });

  it("distinguishes unknown, healthy, degraded, offline, and stale states", () => {
    const now = Date.now();
    expect(resolveOperationSignalStatus(null, now)).toBe("unknown");
    expect(resolveConnectionStatus(false)).toBe("offline");

    recordOperationSignal("geckoTerminal", true, null, new Date(now));
    expect(
      resolveOperationSignalStatus(getOperationSignal("geckoTerminal"), now),
    ).toBe("healthy");

    recordOperationSignal(
      "geckoTerminal",
      false,
      "Provider request failed.",
      new Date(now + 1),
    );
    expect(
      resolveOperationSignalStatus(
        getOperationSignal("geckoTerminal"),
        now + 1,
      ),
    ).toBe("degraded");

    expect(resolveConnectionStatus(true)).toBe("healthy");
    expect(
      resolveOperationSignalStatus(
        getOperationSignal("geckoTerminal"),
        now + 16 * 60_000,
      ),
    ).toBe("stale");
  });

  it("keeps arbitrary provider errors and signed URLs out of telemetry", () => {
    recordOperationSignal(
      "solanaTracker",
      false,
      "https://provider.example/chart?token=secret-signed-value",
    );

    expect(getOperationSignal("solanaTracker")?.error).toBe(
      "Recent operation failed.",
    );
    expect(
      JSON.stringify(getOperationSignal("solanaTracker")),
    ).not.toContain("secret-signed-value");
  });
});
