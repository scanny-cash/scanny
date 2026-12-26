import { Router, type IRouter, type RequestHandler } from "express";
import { isScanFieldList } from "../../../../shared/scanDisplay.mjs";
import {
  getAdminSessionFromLocals,
  requireAdminWallet,
  requireSameOrigin,
} from "../services/adminWalletAuth";
import { getInstalledGuilds } from "../services/discordBot";
import {
  getRecentScanCards,
  getScanDisplayPreference,
  resetScanDisplayPreference,
  saveScanDisplayPreference,
} from "../services/scanDisplay";

const router: IRouter = Router();

const handleDisplay = (resource: "settings" | "recent"): RequestHandler => async (req, res) => {
  const session = getAdminSessionFromLocals(res);
  if (!session) {
    res.status(401).json({ error: "Sign in required" });
    return;
  }
  const { scope } = req.query;
  if (Object.keys(req.query).length !== 1 || typeof scope !== "string" ||
      (scope !== "me" && !/^[1-9]\d{0,19}$/.test(scope))) {
    res.status(400).json({ error: "Specify me or one Discord server ID" });
    return;
  }
  let key: string;
  if (scope === "me") {
    key = session.discordUserId
      ? `discord:${session.discordUserId}`
      : `wallet:${session.walletAddress}`;
  } else {
    const canManage = session.role === "team" ||
      (session.role === "owner" && session.discordUserId && session.guildIds.includes(scope));
    if (!canManage || !getInstalledGuilds().some((guild) => guild.id === scope)) {
      res.status(403).json({ error: "You cannot manage this server" });
      return;
    }
    key = `guild:${scope}`;
  }
  try {
    if (resource === "recent") {
      const source = scope !== "me" ? { guildId: scope }
        : session.discordUserId ? { discordUserId: session.discordUserId }
        : session.role === "team" && session.walletAddress ? "team-guilds" : null;
      res.json({ scans: source ? await getRecentScanCards(source) : [] });
    } else if (req.method === "PUT") {
      if (!req.is("application/json") || !req.body || Object.keys(req.body).length !== 1 ||
          !isScanFieldList(req.body.fields)) {
        res.status(400).json({ error: "Choose a valid list of scan fields" });
        return;
      }
      res.json(await saveScanDisplayPreference(key, req.body.fields));
    } else if (req.method === "DELETE") {
      res.json(await resetScanDisplayPreference(key));
    } else {
      res.json(await getScanDisplayPreference(key));
    }
  } catch {
    res.status(503).json({ error: "Scan display preferences are temporarily unavailable" });
  }
};

// Same-origin browser GETs can omit Origin. Always check it on mutations.
const checkReadOrigin: RequestHandler = (req, res, next) => {
  if (req.get("origin") || (req.get("sec-fetch-site") && req.get("sec-fetch-site") !== "same-origin")) {
    requireSameOrigin(req, res, next);
    return;
  }
  next();
};

const settings = handleDisplay("settings");
router.route("/scan-display")
  .get(requireAdminWallet, checkReadOrigin, settings)
  .put(requireAdminWallet, requireSameOrigin, settings)
  .delete(requireAdminWallet, requireSameOrigin, settings);
router.get("/scan-display/recent", requireAdminWallet, checkReadOrigin, handleDisplay("recent"));

export default router;
