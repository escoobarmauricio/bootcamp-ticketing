import { RequestHandler, Router } from "express";
import { AppError } from "../../errors/AppError";
import { authorize } from "../../middlewares/role.middleware";
import { validate } from "../../middlewares/validate.middleware";
import { Protection } from "../../security/protection";
import { idParamSchema } from "../../utils/validation";
import { verifyWebhook } from "./mercadopago";
import { PaymentService } from "./payment.service";

export function createPaymentRouter(payments: PaymentService, protect: RequestHandler, protection: Protection) {
  const router = Router();
  router.post("/webhooks/mercadopago", protection.webhook, async (req, res, next) => {
    try {
      if (payments.config.provider !== "mercadopago_test") throw AppError.notFound();
      const id = typeof req.query["data.id"] === "string" ? req.query["data.id"] : "";
      verifyWebhook(id, req.get("x-signature"), req.get("x-request-id"), payments.config.webhookSecret);
      if (req.body?.data?.id !== undefined && String(req.body.data.id).toLowerCase() !== id.toLowerCase()) throw AppError.badRequest("Identificador de notificación inconsistente");
      const type = req.query.type ?? req.body?.type;
      if (type !== "order") { res.sendStatus(200); return; }
      await payments.notify(id);
      res.sendStatus(200);
    } catch (error) { next(error); }
  });
  router.get("/bookings/:id", protect, validate({ params: idParamSchema }), async (req, res, next) => {
    try { res.json(await payments.status(req.auth!, String(req.params.id))); }
    catch (error) { next(error); }
  });
  router.get("/reviews", protect, authorize("admin"), async (_req, res, next) => {
    try { res.json(await payments.reviews()); }
    catch (error) { next(error); }
  });
  return router;
}
