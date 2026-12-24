import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { cardDomainGuard } from "./lib/cardDomainGuard";
import { mountStaticDashboard } from "./staticDashboard";

const app: Express = express();

app.use(cardDomainGuard);
app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

// Dashboard static is mounted after /api. cardDomainGuard above still
// 404s dashboard HTML and assets on scannycards.fun.
mountStaticDashboard(app);

export default app;
