import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, cardShareLinksTable } from "@workspace/db";
import { PNL_CARD_ORIGIN } from "../../../../shared/cardDomainPolicy.mjs";

type CardKind = "pnl" | "earnings";
const validToken = /^[A-Za-z0-9_-]{32}\.x$/;

function isXIntent(value: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === "https://x.com" && url.pathname === "/intent/tweet" &&
      !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

export async function createCardShareRedirectUrl(targetUrl: string, kind: CardKind): Promise<string> {
  if (!isXIntent(targetUrl)) throw new Error("Invalid X draft URL.");
  // A random 192-bit capability avoids exposing sequential IDs or private routes.
  const token = `${randomBytes(24).toString("base64url")}.x`;
  await db.insert(cardShareLinksTable).values({ token, kind, targetUrl });
  return new URL(`/api/share/${kind}/${token}/x`, PNL_CARD_ORIGIN).toString();
}

export async function resolveCardShareRedirect(token: string, kind: string): Promise<string | null> {
  if (!validToken.test(token) || (kind !== "pnl" && kind !== "earnings")) return null;
  const [link] = await db.select().from(cardShareLinksTable).where(and(
    eq(cardShareLinksTable.token, token), eq(cardShareLinksTable.kind, kind),
  )).limit(1);
  return link && isXIntent(link.targetUrl) ? link.targetUrl : null;
}
