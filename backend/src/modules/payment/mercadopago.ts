import { createHmac, timingSafeEqual } from "node:crypto";
import { PaymentConfig } from "../../config/payments";
import { AppError } from "../../errors/AppError";

export type MercadoPagoConfig = Extract<PaymentConfig, { provider: "mercadopago_test" }>;
export interface ProviderOrder {
  id: string;
  type: string;
  processing_mode: string;
  status: string;
  status_detail: string;
  external_reference: string;
  total_amount: string;
  total_paid_amount: string;
  currency: string;
  user_id: string;
  live_mode?: boolean;
  last_updated_date: string;
}

export const TEST_ORDER_ID = /^ORDTST[A-Z0-9]{26}$/i;

export function verifyWebhook(id: string, signature: string | undefined, requestId: string | undefined, secret: string) {
  if (!TEST_ORDER_ID.test(id) || !signature || !requestId || requestId.length > 256) throw AppError.unauthorized("Notificación de pago inválida");
  const parts = signature.split(",").map((p) => p.trim().split("="));
  const timestamps = parts.filter(([key]) => key === "ts");
  const hashes = parts.filter(([key]) => key === "v1");
  const ts = timestamps[0]?.[1] ?? "";
  const hash = hashes[0]?.[1] ?? "";
  if (timestamps.length !== 1 || hashes.length !== 1 || !/^\d{10,15}$/.test(ts) || !/^[a-f0-9]{64}$/i.test(hash)) throw AppError.unauthorized("Firma de pago inválida");
  const received = Buffer.from(hash, "hex");
  // El proveedor y su simulador normalizan el ID de forma diferente.
  const matches = [id, id.toLowerCase()].map(value => {
    const expected = createHmac("sha256", secret).update(`id:${value};request-id:${requestId};ts:${ts};`).digest();
    return timingSafeEqual(expected, received);
  });
  if (!matches.some(Boolean)) throw AppError.unauthorized("Firma de pago inválida");
}

export function cents(value: string | number): bigint {
  const text = String(value);
  if (!/^\d+(\.\d{1,2})?$/.test(text)) throw AppError.badRequest("Importe de pago inválido");
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

export class MercadoPago {
  private sellerVerified = false;
  constructor(readonly config: MercadoPagoConfig, private readonly request: typeof fetch = fetch) {}

  private async api(path: string, method = "GET", body?: unknown, key?: string): Promise<any> {
    try {
      const response = await this.request(`https://api.mercadopago.com${path}`, {
        method, headers: { Authorization: `Bearer ${this.config.accessToken}`, "Content-Type": "application/json", ...(key ? { "X-Idempotency-Key": key } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error("Mercado Pago no disponible");
      const data = await response.json();
      if (!data || typeof data !== "object") throw new Error("Respuesta inválida");
      return data;
    } catch { throw new AppError(503, "No se pudo consultar Mercado Pago. Reintentá en unos momentos"); }
  }

  private async verifySeller() {
    if (!this.sellerVerified) {
      const seller = await this.api("/users/me");
      if (String(seller.id) !== this.config.sellerId || !Array.isArray(seller.tags) || !seller.tags.includes("test_user")) {
        throw new AppError(503, "Se requiere una cuenta vendedora de prueba de Mercado Pago");
      }
      this.sellerVerified = true;
    }
  }

  async createCheckout(input: { reference: string; bookingId: string; title: string; quantity: number; unitPrice: string; expiresAt: Date }) {
    await this.verifySeller();
    const back = new URL(`/reservas/${input.bookingId}`, this.config.returnBaseUrl);
    back.searchParams.set("pago", "retorno");
    const backUrl = back.toString();
    const total = cents(input.unitPrice) * BigInt(input.quantity);
    const amount = `${total / 100n}.${String(total % 100n).padStart(2, "0")}`;
    const seconds = Math.floor((input.expiresAt.getTime() - Date.now()) / 1000);
    if (seconds < 1) throw AppError.conflict("La reserva venció antes de abrir el checkout");
    const data = await this.api("/v1/orders", "POST", {
      type: "online", processing_mode: "manual", capture_mode: "automatic", total_amount: amount,
      external_reference: input.reference,
      items: [{ title: input.title, quantity: input.quantity, unit_price: input.unitPrice }],
      expiration_time: `PT${seconds}S`,
      config: {
        online: { success_url: backUrl, failure_url: backUrl, pending_url: backUrl, auto_return: "approved", retries: { allowed: true } },
        payment_method: { not_allowed_types: ["ticket", "atm"], max_installments: 1 },
      },
    }, input.reference);
    let url: URL;
    try { url = new URL(data.checkout_url); } catch { throw new AppError(503, "Mercado Pago no devolvió el checkout de prueba"); }
    if (url.protocol !== "https:" || !["www.mercadopago.com.ar", "www.mercadopago.com", "mercadopago.com.ar", "mercadopago.com"].includes(url.hostname) ||
      !TEST_ORDER_ID.test(data.id) || String(data.user_id) !== this.config.sellerId || data.currency !== "ARS") {
      throw new AppError(503, "El checkout no corresponde a la cuenta de prueba configurada");
    }
    return { orderId: data.id, url: url.toString() };
  }

  async getOrder(id: string): Promise<ProviderOrder> {
    await this.verifySeller();
    const data = await this.api(`/v1/orders/${encodeURIComponent(id.toUpperCase())}`);
    data.status_detail ??= data.status === "created" ? "created" : "";
    data.total_paid_amount ??= "0.00";
    if (data.id !== id.toUpperCase() || !TEST_ORDER_ID.test(data.id) || data.live_mode === true || String(data.user_id) !== this.config.sellerId ||
      data.type !== "online" || data.processing_mode !== "manual" ||
      typeof data.status !== "string" || typeof data.status_detail !== "string" || typeof data.external_reference !== "string" || typeof data.currency !== "string" ||
      typeof data.total_amount !== "string" || typeof data.total_paid_amount !== "string" ||
      !/^\d+(\.\d{1,2})?$/.test(data.total_amount) || !/^\d+(\.\d{1,2})?$/.test(data.total_paid_amount) ||
      !Number.isFinite(Date.parse(data.last_updated_date))) {
      throw AppError.badRequest("El pago no corresponde al entorno de prueba configurado");
    }
    return data;
  }
}
