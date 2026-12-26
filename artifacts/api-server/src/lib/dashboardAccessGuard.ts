import type { RequestHandler } from "express";
import { isCurrentTeamMember } from "../services/discordOAuth";
import { discordTeamOrigin, getAdminSessionFromRequest, hasRewardRecipientBearer, hasTradingDatasetBearer, requireAdminWallet } from "../services/adminWalletAuth";

const publicAuthRoutes: Record<string, string[]> = {
  "/admin/auth/session": ["GET", "HEAD"],
  "/admin/auth/challenge": ["POST"],
  "/admin/auth/verify": ["POST"],
  "/admin/auth/logout": ["POST"],
};

export const dashboardAccessGuard: RequestHandler = async (req, res, next) => {
  const health = req.path === "/healthz" && ["GET", "HEAD"].includes(req.method);
  const vaultMeter = req.path === "/vault/meter" && ["GET", "HEAD"].includes(req.method);
  const rewardRecipient = req.method === "GET" && req.path === "/admin/trading/reward-recipient" &&
    hasRewardRecipientBearer(req);
  const machineDataset = ["/admin/trading/dataset", "/admin/trading/exit-quotes", "/admin/trading/reward-positions", "/admin/trading/desk-context"].includes(req.path) && req.method === "GET" &&
    hasTradingDatasetBearer(req);
  const auth = publicAuthRoutes[req.path]?.includes(req.method);
  // Discord sign-in lands on a top-level redirect URI, so it is public.
  const discordAuth = ["/admin/auth/discord", "/admin/auth/discord/callback"].includes(req.path) &&
    ["GET", "HEAD"].includes(req.method);
  // Preview handlers still verify their signed tokens. Nothing else under
  // /api is public, including new routes added in the future.
  const card = ["GET", "HEAD"].includes(req.method) &&
    /^\/share\/(?:pnl|earnings)\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\/image\.(?:png|gif|webp)|\/x)?$/.test(req.path);
  const bypass = health || vaultMeter || rewardRecipient || machineDataset || auth || discordAuth || card;
  const sessionCheck = req.path === "/admin/auth/session";
  if (discordTeamOrigin() && (sessionCheck || !bypass)) {
    const session = getAdminSessionFromRequest(req);
    if (session?.discordUserId && !await isCurrentTeamMember(session.discordUserId)) {
      res.setHeader("Cache-Control", "private, no-store");
      if (sessionCheck) res.json({ authenticated: false, walletAddress: null, role: null, guildIds: [], discordUserId: null, discordUsername: null });
      else res.status(403).json({ error: "Discord team access required" });
      return;
    }
  }
  if (bypass) {
    next();
    return;
  }
  requireAdminWallet(req, res, next);
};
