import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { cardDomainGuard } from "./lib/cardDomainGuard";
import { mountStaticDashboard } from "./staticDashboard";

const app: Express = express();
app.disable("x-powered-by");

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (process.env["NODE_ENV"] === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
  }
  next();
});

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
app.use(cors({ origin(origin, callback) {
  if (!origin) { callback(null, false); return; }
  const allowed = (process.env["ADMIN_ALLOWED_ORIGINS"] ?? "").split(",").map((value) => value.trim());
  if (allowed.includes(origin) || (process.env["NODE_ENV"] !== "production" &&
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
    callback(null, origin); return;
  }
  callback(null, false);
} }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

// Dashboard static is mounted after /api. cardDomainGuard above still
// 404s dashboard HTML and assets on scannycards.fun.
mountStaticDashboard(app);

export default app;
