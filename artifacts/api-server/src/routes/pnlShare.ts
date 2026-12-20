import { Router, type IRouter, type Request } from "express";
import { generatePnlCardImage } from "../services/pnlCard";
import { verifyPnlCardShareToken } from "../services/earningsCardShare";
import { PNL_CARD_ORIGIN } from "../../../../shared/cardDomainPolicy.mjs";

const router: IRouter = Router();

function getTokenParam(req: Request): string {
  const rawToken = req.params["token"];
  return Array.isArray(rawToken) ? (rawToken[0] ?? "") : (rawToken ?? "");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

router.get("/share/pnl/:token/image.png", async (req, res, next): Promise<void> => {
  const card = verifyPnlCardShareToken(getTokenParam(req));
  if (!card) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }

  try {
    const image = await generatePnlCardImage(card);
    res
      .type("png")
      .set("Cache-Control", "public, max-age=86400")
      .set("X-Content-Type-Options", "nosniff")
      .send(image);
  } catch (error) {
    next(error);
  }
});

router.get("/share/pnl/:token", (req, res): void => {
  const token = getTokenParam(req);
  const card = verifyPnlCardShareToken(token);
  if (!card) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }

  const publicBaseUrl = PNL_CARD_ORIGIN;
  if (!publicBaseUrl) {
    res.status(503).type("text/plain").send("Share previews are not configured.");
    return;
  }

  let base: URL;
  try {
    base = new URL(publicBaseUrl);
    if (
      base.protocol !== "https:" ||
      base.pathname !== "/" ||
      base.search ||
      base.hash ||
      base.username ||
      base.password
    ) {
      throw new Error("Invalid public app origin");
    }
  } catch {
    res.status(503).type("text/plain").send("Share previews are not configured.");
    return;
  }

  const pageUrl = new URL(`/api/share/pnl/${token}`, base).toString();
  const imageUrl = new URL(`/api/share/pnl/${token}/image.png`, base).toString();
  const title = `${card.tokenSymbol.toUpperCase()} PnL Card`;
  const description =
    `${card.trackingLabel} at ${card.entryMarketCap} MC; now ${card.currentMarketCap} MC ` +
    `(${card.peakMultiplier}x peak).`;
  const escapedTitle = escapeHtml(title);
  const escapedDescription = escapeHtml(description);
  const escapedPageUrl = escapeHtml(pageUrl);
  const escapedImageUrl = escapeHtml(imageUrl);

  res
    .status(200)
    .type("html")
    .set("Cache-Control", "public, max-age=3600")
    .send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapedTitle} · Scanny</title>
    <meta name="description" content="${escapedDescription}">
    <meta property="og:type" content="website">
    <meta property="og:url" content="${escapedPageUrl}">
    <meta property="og:title" content="${escapedTitle}">
    <meta property="og:description" content="${escapedDescription}">
    <meta property="og:image" content="${escapedImageUrl}">
    <meta property="og:image:type" content="image/png">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="675">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${escapedTitle}">
    <meta name="twitter:description" content="${escapedDescription}">
    <meta name="twitter:image" content="${escapedImageUrl}">
    <meta name="twitter:image:alt" content="${escapedTitle}">
  </head>
  <body>
    <main>
      <h1>${escapedTitle}</h1>
      <p>${escapedDescription}</p>
      <img src="${escapedImageUrl}" alt="${escapedTitle}">
    </main>
  </body>
</html>`);
});

export default router;
