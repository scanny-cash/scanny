import { Router, type IRouter } from "express";
import { getVaultMeterSnapshot } from "../services/vaultMeter";
import { logger } from "../lib/logger";

const router: IRouter = Router();

router.get("/vault/meter", async (_req, res) => {
  try {
    const snapshot = await getVaultMeterSnapshot();
    res.set("Cache-Control", "public, max-age=15");
    res.json(snapshot);
  } catch (error) {
    logger.warn({ err: error }, "Failed to fetch vault meter balance");
    res.status(503).json({ error: "Vault balance is temporarily unavailable" });
  }
});

export default router;
