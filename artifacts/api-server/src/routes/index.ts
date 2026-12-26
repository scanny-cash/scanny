import { Router, type IRouter } from "express";
import healthRouter from "./health";
import adminRouter from "./admin";
import tradingDatasetRouter from "./tradingDataset";
import scannerRouter from "./scanner";
import scanDisplayRouter from "./scanDisplay";
import earningsShareRouter from "./earningsShare";
import pnlShareRouter from "./pnlShare";
import cardShareLinksRouter from "./cardShareLinks";
import vaultMeterRouter from "./vaultMeter";
import { dashboardAccessGuard } from "../lib/dashboardAccessGuard";

const router: IRouter = Router();

router.use(dashboardAccessGuard);
router.use(healthRouter);
router.use(vaultMeterRouter);
router.use(adminRouter);
router.use(tradingDatasetRouter);
router.use(scannerRouter);
router.use(scanDisplayRouter);
router.use(cardShareLinksRouter);
router.use(earningsShareRouter);
router.use(pnlShareRouter);

export default router;
