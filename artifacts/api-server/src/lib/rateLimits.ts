import { rateLimit } from "express-rate-limit";

const sharedOptions = {
  standardHeaders: "draft-7" as const,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
};

/** Protects wallet challenge/verify and OAuth routes against brute-force and replay floods. */
export const adminAuthRateLimit = rateLimit({
  ...sharedOptions,
  windowMs: 15 * 60_000,
  limit: 60,
});

/** Protects CPU-intensive PNG/GIF/WebP share card routes against rendering DoS. */
export const shareCardRateLimit = rateLimit({
  ...sharedOptions,
  windowMs: 60_000,
  limit: 120,
});

/** Protects SPA static fallback filesystem access against request floods. */
export const staticDashboardRateLimit = rateLimit({
  ...sharedOptions,
  windowMs: 60_000,
  limit: 300,
});
