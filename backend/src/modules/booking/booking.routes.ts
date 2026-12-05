import { RequestHandler, Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { idParamSchema } from "../../utils/validation";
import { BookingController } from "./booking.controller";
import { createBookingSchema } from "./booking.validation";
import { Protection } from "../../security/protection";
import { PaymentService } from "../payment/payment.service";

/** Montado en /api/bookings. Todas las rutas requieren token. */
export function createBookingRouter(bookings: BookingController, protect: RequestHandler, protection: Protection, payments: PaymentService) {
  const router = Router();
  router.use(protect);

  router.get("/me", bookings.listMine);
  router.post("/", ...protection.booking, validate({ body: createBookingSchema }), protection.captcha("booking"), bookings.create);
  // La regla "solo el dueño" se valida en el servicio.
  router.post("/:id/pay", validate({ params: idParamSchema }), bookings.pay);
  router.post("/:id/checkout", ...protection.checkout, validate({ params: idParamSchema }), async (req, res, next) => {
    try { res.json(await payments.checkout(req.auth!, String(req.params.id))); }
    catch (error) { next(error); }
  });

  return router;
}
