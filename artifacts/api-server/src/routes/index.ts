import { Router, type IRouter } from "express";
import healthRouter from "./health";
import adminRouter from "./admin";
import scannerRouter from "./scanner";
import earningsShareRouter from "./earningsShare";

const router: IRouter = Router();

router.use(healthRouter);
router.use(adminRouter);
router.use(scannerRouter);
router.use(earningsShareRouter);

export default router;
