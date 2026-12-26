import { Router, type IRouter } from "express";
import { generateEarningsCardImage } from "../services/pnlCard";
import { verifyEarningsCardShareToken } from "../services/earningsCardShare";
import { PNL_CARD_ORIGIN } from "../../../../shared/cardDomainPolicy.mjs";
import { shareCardRateLimit } from "../lib/rateLimits";

const router: IRouter = Router();
router.use(shareCardRateLimit);

function formatUsd(amountUsd: number): string {
  return amountUsd.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(value));
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

router.get("/share/earnings/:token/image.png", async (req, res, next) => {
  const card = verifyEarningsCardShareToken(req.params["token"] ?? "");
  if (!card) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }

  try {
    const image = await generateEarningsCardImage(
      {
        amountUsd: card.amountUsd,
        paidAt: card.paidAt,
      },
      { format: "png" },
    );
    res
      .type("png")
      .set("Cache-Control", "public, max-age=31536000, immutable")
      .set("X-Content-Type-Options", "nosniff")
      .send(image);
  } catch (error) {
    next(error);
  }
});

router.get("/share/earnings/:token/image.gif", async (req, res, next) => {
  const card = verifyEarningsCardShareToken(req.params["token"] ?? "");
  if (!card) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }

  try {
    const image = await generateEarningsCardImage(
      {
        amountUsd: card.amountUsd,
        paidAt: card.paidAt,
      },
      { format: "gif" },
    );
    res
      .type("gif")
      .set("Cache-Control", "public, max-age=31536000, immutable")
      .set("X-Content-Type-Options", "nosniff")
      .send(image);
  } catch (error) {
    next(error);
  }
});

router.get("/share/earnings/:token/image.webp", async (req, res, next) => {
  const card = verifyEarningsCardShareToken(req.params["token"] ?? "");
  if (!card) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }

  try {
    const image = await generateEarningsCardImage(
      {
        amountUsd: card.amountUsd,
        paidAt: card.paidAt,
      },
      { format: "webp" },
    );
    res
      .type("webp")
      .set("Cache-Control", "public, max-age=31536000, immutable")
      .set("X-Content-Type-Options", "nosniff")
      .send(image);
  } catch (error) {
    next(error);
  }
});

router.get("/share/earnings/:token", (req, res): void => {
  const token = req.params["token"] ?? "";
  const card = verifyEarningsCardShareToken(token);
  if (!card) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }

  const base = new URL(PNL_CARD_ORIGIN);

  const pageUrl = new URL(`/api/share/earnings/${token}`, base).toString();
  const imageUrl = new URL(
    `/api/share/earnings/${token}/image.png`,
    base,
  ).toString();
  const animatedImageUrl = new URL(
    `/api/share/earnings/${token}/image.webp`,
    base,
  ).toString();
  const amount = formatUsd(card.amountUsd);
  const description = `A Scanny caller reward of ${amount} on ${formatDate(card.paidAt)}.`;
  const escapedPageUrl = escapeHtml(pageUrl);
  const escapedImageUrl = escapeHtml(imageUrl);
  const escapedAnimatedImageUrl = escapeHtml(animatedImageUrl);
  const escapedAmount = escapeHtml(amount);
  const escapedDescription = escapeHtml(description);

  res
    .status(200)
    .type("html")
    .set("Cache-Control", "public, max-age=3600")
    .send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Scanny Caller Rewards</title>
    <meta name="description" content="${escapedDescription}">
    <meta property="og:type" content="website">
    <meta property="og:url" content="${escapedPageUrl}">
    <meta property="og:title" content="Scanny Caller Rewards">
    <meta property="og:description" content="${escapedDescription}">
    <meta property="og:image" content="${escapedImageUrl}">
    <meta property="og:image:type" content="image/png">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="675">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="Scanny Caller Rewards">
    <meta name="twitter:description" content="${escapedDescription}">
    <meta name="twitter:image" content="${escapedImageUrl}">
    <meta name="twitter:image:alt" content="Earnings card showing ${escapedAmount}">
  </head>
  <body style="margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#faf8ff;color:#211d30;font-family:system-ui,-apple-system,sans-serif">
    <main style="max-width:860px;width:100%;text-align:center">
      <h1 style="margin:0 0 8px">Scanny Caller Rewards</h1>
      <p style="margin:0 0 20px;color:#58516d">${escapedDescription}</p>
      <img src="${escapedImageUrl}" alt="Earnings card showing ${escapedAmount}" style="max-width:100%;height:auto;border-radius:16px">
      <p style="margin:20px 0 0"><a href="${escapeHtml(PNL_CARD_ORIGIN)}" style="color:#211d30;font-weight:700">Visit Scanny &rarr;</a></p>
    </main>
  </body>
</html>`);
});

export default router;
