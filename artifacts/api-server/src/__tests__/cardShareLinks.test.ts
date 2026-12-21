import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db, cardShareLinksTable } from "@workspace/db";
import { inArray } from "drizzle-orm";
import shareLinksRouter from "../routes/cardShareLinks";
import { cardDomainGuard } from "../lib/cardDomainGuard";
import { dashboardAccessGuard } from "../lib/dashboardAccessGuard";
import { createCardShareRedirectUrl } from "../services/cardShareLinks";
import { createPnlCardPreviewUrl, createXIntentUrl } from "../services/earningsCardShare";
import { createPnlShareActionRow } from "../services/discordBot";
import { requestWithHost } from "./requestWithHost";

const tokens: string[] = [];
const app = express();
app.use(cardDomainGuard);
app.use("/api", dashboardAccessGuard, shareLinksRouter);
let server: ReturnType<typeof app.listen>;
let base: string;
beforeAll(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterEach(async () => {
  if (tokens.length) await db.delete(cardShareLinksTable).where(inArray(cardShareLinksTable.token, tokens.splice(0)));
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

describe("Discord-safe card sharing", () => {
  it("turns a long PnL intent into a short button and redirects to the exact draft", async () => {
    vi.stubEnv("SESSION_SECRET", "card-redirect-tests-secret-at-least-32-characters");
    const preview = createPnlCardPreviewUrl({
      tokenName: "Regression Test", tokenSymbol: "TEST", peakMultiplier: "1.50",
      entryMarketCap: "$10K", currentMarketCap: "$15K", peakMarketCap: "$15K",
      trackingLabel: "Called", callAge: "1h", caller: "@testcaller", referralCode: "test",
      callerAvatarUrl: null, callerAvatarDataUri: null,
      tokenImageUrl: `https://images.example/${"a".repeat(1500)}.png`,
    })!;
    const intent = createXIntentUrl("I just called $TEST at $10K MC!", preview);
    expect(intent.length).toBeGreaterThan(512);
    const short = new URL(await createCardShareRedirectUrl(intent, "pnl"));
    const token = short.pathname.split("/").at(-2)!;
    tokens.push(token);
    expect(short.origin).toBe("https://scannycards.fun");
    expect(short.toString().length).toBeLessThan(128);
    expect(createPnlShareActionRow(short.toString())?.toJSON().components[0])
      .toMatchObject({ label: "Share on X", url: short.toString() });
    // Exercise the public card host and wallet guard without a session.
    const response = await requestWithHost(base + short.pathname, {
      headers: { Host: "scannycards.fun" },
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(intent);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const wrongKind = await requestWithHost(base + short.pathname.replace("/pnl/", "/earnings/"), {
      headers: { Host: "scannycards.fun" },
    });
    expect(wrongKind.status).toBe(404);
    const write = await requestWithHost(base + short.pathname, {
      method: "POST", headers: { Host: "scannycards.fun" },
    });
    expect(write.status).toBe(404);
  });

  it.each(["https://evil.example/intent/tweet", "https://x.com/settings",
    "https://user:password@x.com/intent/tweet", "javascript:alert(1)"])(
    "rejects untrusted redirect targets: %s", async (target) => {
      await expect(createCardShareRedirectUrl(target, "pnl")).rejects.toThrow("Invalid X draft URL");
    },
  );

  it("returns 404 for missing or malformed capabilities without exposing other routes", async () => {
    for (const path of ["/api/share/pnl/not-a-token.x/x",
      `/api/share/pnl/${"z".repeat(32)}.x/x`, "/api/overview", "/admin"]) {
      expect((await requestWithHost(base + path, { headers: { Host: "scannycards.fun" } })).status).toBe(404);
    }
  });
});
