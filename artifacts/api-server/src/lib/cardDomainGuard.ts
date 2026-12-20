import type { RequestHandler } from "express";
import { isCardDomain, isPublicCardRequest } from "../../../../shared/cardDomainPolicy.mjs";

// Check both headers conservatively. A forwarded admin host must never override
// an actual card host (or vice versa) to expose a non-card endpoint.
export const cardDomainGuard: RequestHandler = (req, res, next) => {
  if (!isCardDomain(req.get("host"), req.get("x-forwarded-host"))) {
    next();
    return;
  }
  res.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  if (!isPublicCardRequest(req.method, req.path)) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }
  next();
};
