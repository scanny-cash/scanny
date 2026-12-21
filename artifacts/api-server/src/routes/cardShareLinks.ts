import { Router, type IRouter } from "express";
import { resolveCardShareRedirect } from "../services/cardShareLinks";

const router: IRouter = Router();
router.get("/share/:kind/:token/x", async (req, res): Promise<void> => {
  const target = await resolveCardShareRedirect(
    String(req.params["token"] ?? ""), String(req.params["kind"] ?? ""),
  );
  res.set("Cache-Control", "no-store").set("Referrer-Policy", "no-referrer");
  if (!target) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }
  res.redirect(302, target);
});
export default router;
