import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { withTransaction } from "../../config/database";
import { env } from "../../config/env";
import { PaymentConfig } from "../../config/payments";
import { AppError } from "../../errors/AppError";
import { Actor } from "../auth/auth.types";
import { BookingService } from "../booking/booking.service";
import { PgTicketRepository } from "../ticket/ticket.repository";
import { cents, MercadoPago } from "./mercadopago";
import { isUuid } from "../../utils/validation";

export interface PaymentOptions { config?: PaymentConfig; request?: typeof fetch }
export class PaymentService {
  readonly config: PaymentConfig;
  private readonly provider?: MercadoPago;
  constructor(private readonly pool: Pool, private readonly bookings: BookingService, options: PaymentOptions = {}) {
    this.config = options.config ?? env.payments;
    if (this.config.provider === "mercadopago_test") this.provider = new MercadoPago(this.config, options.request);
  }

  private async owned(actor: Actor, bookingId: string) {
    const { rows: [booking] } = await this.pool.query("SELECT * FROM bookings WHERE id = $1 AND id_usuario = $2", [bookingId, actor.userId]);
    if (!booking) throw AppError.notFound("Reserva no encontrada");
    return booking;
  }

  async checkout(actor: Actor, bookingId: string) {
    const booking = await this.owned(actor, bookingId);
    if (!this.provider || cents(booking.precio_unitario) === 0n) {
      return { mode: this.provider ? "free" : "simulated", ...await this.bookings.pay(actor, bookingId) };
    }
    // La referencia permanece estable aunque falle una llamada externa.
    await this.pool.query("INSERT INTO payment_checkouts (id_reserva) VALUES ($1) ON CONFLICT (id_reserva) DO NOTHING", [bookingId]);
    return withTransaction(this.pool, async (db) => {
      const { rows: [current] } = await db.query("SELECT b.*, e.titulo, b.expires_at > clock_timestamp() AS vigente FROM bookings b JOIN events e ON e.id = b.id_evento WHERE b.id = $1 FOR UPDATE OF b", [bookingId]);
      if (current.estado !== "PENDING" || !current.vigente) throw AppError.conflict("La reserva ya se pagó o venció");
      const { rows: [checkout] } = await db.query("SELECT * FROM payment_checkouts WHERE id_reserva = $1 FOR UPDATE", [bookingId]);
      const { rows: [review] } = await db.query("SELECT id FROM provider_payments WHERE checkout_id = $1 AND resultado IN ('PENDING','REVIEW_REQUIRED','CONFIRMED') LIMIT 1", [checkout.id]);
      if (review) throw AppError.conflict("Ya hay un pago en proceso para esta reserva");
      if (checkout.checkout_url) return { mode: "mercadopago_test", checkoutUrl: checkout.checkout_url };
      const order = await this.provider!.createCheckout({ reference: checkout.id, bookingId, title: current.titulo, quantity: current.cantidad, unitPrice: current.precio_unitario, expiresAt: current.expires_at });
      await db.query("UPDATE payment_checkouts SET order_id=$2, checkout_url=$3 WHERE id=$1", [checkout.id, order.orderId, order.url]);
      return { mode: "mercadopago_test", checkoutUrl: order.url };
    });
  }

  async status(actor: Actor, bookingId: string) {
    await this.owned(actor, bookingId);
    const { rows } = await this.pool.query(
      `SELECT p.id, p.resultado FROM provider_payments p JOIN payment_checkouts c ON c.id=p.checkout_id
       WHERE c.id_reserva=$1 ORDER BY (p.resultado='REVIEW_REQUIRED') DESC,
       (p.resultado='CONFIRMED') DESC, (p.resultado='REFUNDED') DESC, p.updated_at DESC, p.id LIMIT 1`, [bookingId],
    );
    return { mode: this.config.provider, status: rows[0]?.resultado ?? null, reference: rows[0]?.id ?? null };
  }

  async notify(paymentId: string) {
    if (!this.provider) throw AppError.notFound();
    const payment = await this.provider.getOrder(paymentId);
    paymentId = payment.id;
    if (!isUuid(payment.external_reference)) return;
    const { rows: [checkout] } = await this.pool.query("SELECT * FROM payment_checkouts WHERE id=$1::text::uuid", [payment.external_reference]);
    if (!checkout) return;
    const amount = cents(payment.total_amount);
    const approved = payment.status === "processed" && payment.status_detail === "accredited";
    const partialRefund = payment.status_detail === "partially_refunded";
    return withTransaction(this.pool, async (db) => {
      const { rows: [booking] } = await db.query("SELECT *, expires_at > clock_timestamp() AS vigente FROM bookings WHERE id=$1 FOR UPDATE", [checkout.id_reserva]);
      const { rows: [previous] } = await db.query("SELECT * FROM provider_payments WHERE id=$1", [paymentId]);
      if (previous && (previous.checkout_id !== checkout.id || previous.provider_updated_at.getTime() > Date.parse(payment.last_updated_date))) return;
      if (previous?.resultado === "CONFIRMED" && approved) return;
      if (previous?.resultado === "CONFIRMED" && !["refunded", "charged_back"].includes(payment.status) && !partialRefund) return;
      if (previous?.resultado === "REFUNDED") return;
      const expected = cents(booking.precio_unitario) * BigInt(booking.cantidad);
      let result = "PENDING";
      let reason: string | null = null;
      if (partialRefund) {
        result = "REVIEW_REQUIRED"; reason = "Reembolso parcial: revisar la reserva y su devolución";
        if (previous?.resultado === "CONFIRMED") await db.query("UPDATE tickets SET estado='CANCELADO' WHERE id_reserva=$1", [booking.id]);
      } else if (["refunded", "charged_back"].includes(payment.status)) {
        result = "REFUNDED";
        if (previous?.resultado === "CONFIRMED") await db.query("UPDATE tickets SET estado='CANCELADO' WHERE id_reserva=$1", [booking.id]);
      } else if (["failed", "canceled", "expired"].includes(payment.status)) result = "REJECTED";
      else if (approved) {
        if (payment.currency !== "ARS" || amount !== expected || cents(payment.total_paid_amount) !== expected) { result = "REVIEW_REQUIRED"; reason = "Importe o moneda diferentes de la reserva"; }
        else if (booking.estado !== "PENDING" || !booking.vigente) { result = "REVIEW_REQUIRED"; reason = "Reserva vencida o con otro pago confirmado"; }
        else {
          const completed = await db.query("UPDATE bookings SET estado='COMPLETED' WHERE id=$1 AND estado='PENDING' AND expires_at > clock_timestamp() RETURNING id", [booking.id]);
          if (!completed.rowCount) { result = "REVIEW_REQUIRED"; reason = "La reserva venció al confirmar el pago"; }
          else { await new PgTicketRepository(db).create({ id_reserva: booking.id, codigoQR: randomBytes(24).toString("base64url") }); result = "CONFIRMED"; }
        }
      }
      await db.query(
        `INSERT INTO provider_payments (id,checkout_id,estado,resultado,motivo,monto,moneda,provider_updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO UPDATE SET
         estado=EXCLUDED.estado,resultado=EXCLUDED.resultado,motivo=EXCLUDED.motivo,monto=EXCLUDED.monto,moneda=EXCLUDED.moneda,
         provider_updated_at=EXCLUDED.provider_updated_at,updated_at=clock_timestamp()`,
        [paymentId, checkout.id, `${payment.status}:${payment.status_detail}`, result, reason, payment.total_amount, payment.currency, payment.last_updated_date],
      );
    });
  }

  async reviews() {
    const { rows } = await this.pool.query("SELECT p.id AS payment_id,c.id_reserva,p.motivo,p.monto,p.moneda,p.updated_at FROM provider_payments p JOIN payment_checkouts c ON c.id=p.checkout_id WHERE p.resultado='REVIEW_REQUIRED' ORDER BY p.updated_at DESC LIMIT 100");
    return rows;
  }
}
