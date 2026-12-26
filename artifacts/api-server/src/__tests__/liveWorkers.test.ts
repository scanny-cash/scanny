import { describe, expect, it, vi } from "vitest";
import { startLiveWorkers } from "../services/liveWorkers";

function workers() {
  return {
    startDiscord: vi.fn().mockResolvedValue(undefined),
    startTelegram: vi.fn().mockResolvedValue(undefined),
    startTreasuryWatcher: vi.fn(),
    startSwapTracker: vi.fn(),
  };
}

describe("live worker environment isolation", () => {
  it.each(["development", "test", undefined, "", "staging"])(
    "does not start live consumers in %s", async (environment) => {
      const starts = workers();
      expect(await startLiveWorkers(environment, starts)).toBe(false);
      for (const start of Object.values(starts)) expect(start).not.toHaveBeenCalled();
    },
  );
  it("starts both bots and the watcher in production", async () => {
    const starts = workers();
    expect(await startLiveWorkers("production", starts)).toBe(true);
    for (const start of Object.values(starts)) expect(start).toHaveBeenCalledTimes(1);
  });
  it("preserves watcher startup if a bot fails", async () => {
    const starts = workers();
    starts.startTelegram.mockRejectedValue(new Error("Telegram unavailable"));
    await expect(startLiveWorkers("production", starts)).rejects.toThrow("Telegram unavailable");
    expect(starts.startDiscord).toHaveBeenCalledTimes(1);
    expect(starts.startTreasuryWatcher).toHaveBeenCalledTimes(1);
  });
});
