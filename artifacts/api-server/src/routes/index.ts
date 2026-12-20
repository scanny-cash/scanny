import { Router, type IRouter } from "express";
import healthRouter from "./health";
import adminRouter from "./admin";
import scannerRouter from "./scanner";
import earningsShareRouter from "./earningsShare";
import pnlShareRouter from "./pnlShare";

const router: IRouter = Router();

router.use(healthRouter);
router.use(adminRouter);
router.use(scannerRouter);
router.use(earningsShareRouter);
router.use(pnlShareRouter);

export default router;
