import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import earningsShareRouter from "../routes/earningsShare";
import pnlShareRouter from "../routes/pnlShare";
import {
  createEarningsCardPreviewUrl,
  createEarningsCardShareToken,
  createPnlCardPreviewUrl,
  createPnlCardShareToken,
  createXIntentUrl,
  verifyEarningsCardShareToken,
  verifyPnlCardShareToken,
} from "../services/earningsCardShare";
import type { PnlCardData } from "../services/pnlCard";

const SESSION_SECRET = "earnings-card-share-test-secret-long-enough";
const app = express();
app.use("/api", earningsShareRouter);
app.use("/api", pnlShareRouter);

const testPnlCard: PnlCardData = {
  tokenName: "Bonk",
  tokenSymbol: "BONK",
  tokenMint: null,
  tokenImageUrl: null,
  tokenFallbackImageUrl: null,
  peakMultiplier: "1.32",
  entryMarketCap: "$3.80M",
  currentMarketCap: "$5.00M",
  peakMarketCap: "$5.10M",
  peakLabel: "Peak",
  trackingLabel: "Called",
  callAge: "2d",
  caller: "Caller (@caller)",
  referralCode: "caller",
  callerAvatarUrl: null,
  callerAvatarDataUri: null,
};

let server: ReturnType<typeof app.listen>;
let baseUrl = "";
let previousSessionSecret: string | undefined;
let previousPublicUrl: string | undefined;

beforeAll(async () => {
  previousSessionSecret = process.env["SESSION_SECRET"];
  previousPublicUrl = process.env["SCANNY_PUBLIC_URL"];
  process.env["SESSION_SECRET"] = SESSION_SECRET;
  process.env["SCANNY_PUBLIC_URL"] = "https://scanny.example";

  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("The test server did not bind to a TCP port.");
  }
  baseUrl = `http://127.0.0.1:${address.port}/api`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  if (previousSessionSecret === undefined) delete process.env["SESSION_SECRET"];
  else process.env["SESSION_SECRET"] = previousSessionSecret;
  if (previousPublicUrl === undefined) delete process.env["SCANNY_PUBLIC_URL"];
  else process.env["SCANNY_PUBLIC_URL"] = previousPublicUrl;
});

describe("earnings card share links", () => {
  it("signs card data and builds an X intent with the public preview URL", () => {
    const paidAt = "2026-12-20T20:00:00.000Z";
    const token = createEarningsCardShareToken(125.5, paidAt);

    expect(verifyEarningsCardShareToken(token)).toEqual({
      amountUsd: 125.5,
      paidAt,
    });
    const previewUrl = new URL(
      createEarningsCardPreviewUrl(
        125.5,
        paidAt,
        "https://scanny.example",
      )!,
    );
    expect(previewUrl.origin).toBe("https://scanny.example");
    expect(previewUrl.pathname).toMatch(/^\/api\/share\/earnings\//);
    expect(verifyEarningsCardShareToken(previewUrl.pathname.split("/").at(-1)!)).toEqual({
      amountUsd: 125.5,
      paidAt,
    });
    expect(verifyEarningsCardShareToken(`${token}tampered`)).toBeNull();
  });

  it("serves X card metadata and the matching PNG", async () => {
    const token = createEarningsCardShareToken(
      125.5,
      "2026-12-20T20:00:00.000Z",
    );
    const pageResponse = await fetch(`${baseUrl}/share/earnings/${token}`);
    const page = await pageResponse.text();

    expect(pageResponse.status).toBe(200);
    expect(pageResponse.headers.get("content-type")).toContain("text/html");
    expect(page).toContain('name="twitter:card" content="summary_large_image"');
    expect(page).toContain(
      `content="https://scannycards.fun/api/share/earnings/${token}/image.png"`,
    );

    const imageResponse = await fetch(
      `${baseUrl}/share/earnings/${token}/image.png`,
    );
    const image = Buffer.from(await imageResponse.arrayBuffer());
    expect(imageResponse.status).toBe(200);
    expect(imageResponse.headers.get("content-type")).toContain("image/png");
    expect(image.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
  });

  it("does not serve an invalid public share token", async () => {
    const response = await fetch(`${baseUrl}/share/earnings/not-a-valid-token`);
    expect(response.status).toBe(404);
  });

  it("uses only the card domain even when the app origin points elsewhere", () => {
    const preview = new URL(createEarningsCardPreviewUrl(50, new Date())!);
    expect(preview.origin).toBe("https://scannycards.fun");
    expect(preview.pathname).toMatch(/^\/api\/share\/earnings\//);
  });

  it("serves the PnL card as the X link preview image", async () => {
    const token = createPnlCardShareToken(testPnlCard);
    expect(verifyPnlCardShareToken(token)).toMatchObject({
      tokenName: "Bonk",
      tokenSymbol: "BONK",
      entryMarketCap: "$3.80M",
      currentMarketCap: "$5.00M",
    });
    expect(verifyPnlCardShareToken(`${token}tampered`)).toBeNull();

    const previewUrl = new URL(
      createPnlCardPreviewUrl(testPnlCard, "https://scanny.example")!,
    );
    expect(previewUrl.pathname).toMatch(/^\/api\/share\/pnl\//);
    const intentUrl = new URL(createXIntentUrl("I just called $BONK", previewUrl.toString()));
    expect(intentUrl.searchParams.get("url")).toBe(previewUrl.toString());
    const pnlToken = previewUrl.pathname.split("/").at(-1)!;
    const pageResponse = await fetch(`${baseUrl}/share/pnl/${pnlToken}`);
    const page = await pageResponse.text();

    expect(pageResponse.status).toBe(200);
    expect(page).toContain('name="twitter:card" content="summary_large_image"');
    expect(page).toContain(
      `content="https://scannycards.fun/api/share/pnl/${pnlToken}/image.png"`,
    );

    const imageResponse = await fetch(
      `${baseUrl}/share/pnl/${pnlToken}/image.png`,
    );
    const image = Buffer.from(await imageResponse.arrayBuffer());
    expect(imageResponse.status).toBe(200);
    expect(imageResponse.headers.get("content-type")).toContain("image/png");
    expect(image.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
  });

  it("accepts PnL cards without optional image fields", () => {
    const token = createPnlCardShareToken({
      ...testPnlCard,
      tokenMint: undefined,
      tokenImageUrl: undefined,
      tokenFallbackImageUrl: undefined,
      callerAvatarUrl: undefined,
      callerAvatarDataUri: undefined,
    });
    expect(verifyPnlCardShareToken(token)).toMatchObject({
      tokenSymbol: "BONK",
      tokenImageUrl: null,
      callerAvatarUrl: null,
    });
  });
});
