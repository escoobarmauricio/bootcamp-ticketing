import { api, count, createEvent, createUser, resetDb, startTestContext, stockOf, TestContext } from "./helpers";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import { PaymentConfig, readPaymentConfig } from "../src/config/payments";
import { ProviderOrder } from "../src/modules/payment/mercadopago";
import { createPaymentGateway } from "../src/scripts/payment-webhook-gateway";
import { once } from "node:events";
import { AddressInfo } from "node:net";

const config: Extract<PaymentConfig, { provider: "mercadopago_test" }> = {
  provider: "mercadopago_test", accessToken: "APP_USR-vendedor-de-prueba", webhookSecret: "secreto-webhook-solo-para-pruebas", sellerId: "1234",
  webhookUrl: "https://gateway.example/api/payments/webhooks/mercadopago", returnBaseUrl: "https://gateway.example",
};
let ctx: TestContext;
let preferences: any[] = [];
let payments = new Map<string, ProviderOrder>();
let realSeller = false;
let offline = false;
let unsafeRedirect = false;
let counter = 100;
const request: typeof fetch = async (input, init) => {
  const url = String(input);
  if (offline) return new Response(null, { status: 503 });
  if (url.endsWith("/users/me")) return Response.json({ id: 1234, tags: realSeller ? ["normal"] : ["test_user"] });
  if (url.endsWith("/v1/orders")) {
    const body = JSON.parse(String(init?.body));
    preferences.push(body);
    return Response.json({ id: "ORDTST00000000000000000000000001", user_id: "1234", currency: "ARS", checkout_url: unsafeRedirect ? "https://otro.example/pagar" : `https://www.mercadopago.com.ar/checkout/v1/redirect?order_id=${body.external_reference}` });
  }
  const payment = payments.get(url.split("/").at(-1)!);
  return payment ? Response.json(payment) : new Response(null, { status: 404 });
};
const options = { payments: { config, request } };
before(async () => (ctx = await startTestContext(options)));
after(async () => ctx.close());
beforeEach(async () => { await resetDb(ctx.pool); preferences = []; payments = new Map(); realSeller = false; offline = false; unsafeRedirect = false; });

async function fixture(price = "1234.56") {
  const user = await createUser(ctx);
  const eventId = await createEvent(ctx.pool, { precio: price, stock: 20 });
  const booking = await api(ctx.base, "POST", "/bookings", user.token, { id_evento: eventId, cantidad: 2 });
  assert.equal(booking.status, 201);
  return { user, eventId, booking: booking.body };
}
async function checkout(f: Awaited<ReturnType<typeof fixture>>) {
  const response = await api(ctx.base, "POST", `/bookings/${f.booking.id}/checkout`, f.user.token);
  assert.equal(response.status, 200);
  const { rows: [row] } = await ctx.pool.query("SELECT * FROM payment_checkouts WHERE id_reserva=$1", [f.booking.id]);
  return row;
}
function payment(reference: string, changes: Partial<ProviderOrder> = {}) {
  const id = `ORDTST${String(++counter).padStart(26, "0")}`;
  const value: ProviderOrder = { id, type: "online", processing_mode: "manual", status: "processed", status_detail: "accredited", external_reference: reference, total_amount: "2469.12", total_paid_amount: "2469.12", currency: "ARS", user_id: "1234", last_updated_date: new Date().toISOString(), ...changes };
  payments.set(id, value);
  return value;
}
async function notify(id: string, extra: { signature?: string; body?: unknown; base?: string; lowercaseSignature?: boolean } = {}) {
  const ts = String(Date.now());
  const requestId = randomUUID();
  const digest = createHmac("sha256", config.webhookSecret).update(`id:${extra.lowercaseSignature ? id.toLowerCase() : id};request-id:${requestId};ts:${ts};`).digest("hex");
  const response = await fetch(`${extra.base ?? ctx.base}/payments/webhooks/mercadopago?data.id=${id}&type=order`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-request-id": requestId, "x-signature": extra.signature ?? `ts=${ts},v1=${digest}` },
    body: JSON.stringify(extra.body ?? { type: "order", data: { id } }),
  });
  return { status: response.status, text: await response.text() };
}
async function result(id: string) {
  const { rows: [row] } = await ctx.pool.query("SELECT * FROM provider_payments WHERE id=$1", [id]);
  return row;
}

describe("checkout de prueba", () => {
  test("usa precio y cantidad guardados, reutiliza el checkout y no emite tickets al crearlo", async () => {
    const f = await fixture();
    await ctx.pool.query("UPDATE events SET precio=9999 WHERE id=$1", [f.eventId]);
    const second = await startTestContext(options);
    try {
      const results = await Promise.all(Array.from({ length: 8 }, (_, i) => api(i % 2 ? second.base : ctx.base, "POST", `/bookings/${f.booking.id}/checkout`, f.user.token, { precio: 1 })));
      assert.ok(results.every(r => r.status === 200 && r.body.mode === "mercadopago_test"));
      assert.equal(new Set(results.map(r => r.body.checkoutUrl)).size, 1);
      assert.equal(preferences.length, 1);
      assert.equal(preferences[0].items[0].unit_price, "1234.56");
      assert.equal(preferences[0].items[0].quantity, 2);
      assert.equal(preferences[0].total_amount, "2469.12");
      assert.match(preferences[0].expiration_time, /^PT\d+S$/);
      assert.equal(preferences[0].config.online.success_url, `${config.returnBaseUrl}/reservas/${f.booking.id}?pago=retorno`);
      assert.equal(preferences[0].capture_mode, "automatic");
      assert.equal(preferences[0].config.payment_method.max_installments, 1);
      assert.equal(await count(ctx.pool, "tickets"), 0);
      assert.equal(await stockOf(ctx.pool, f.eventId), 18);
    } finally { await second.close(); }
  });

  test("otro usuario no abre el checkout ni consulta el estado", async () => {
    const f = await fixture();
    const other = await createUser(ctx);
    assert.equal((await api(ctx.base, "POST", `/bookings/${f.booking.id}/checkout`, other.token)).status, 404);
    assert.equal((await api(ctx.base, "GET", `/payments/bookings/${f.booking.id}`, other.token)).status, 404);
    assert.equal(preferences.length, 0);
  });

  test("el endpoint de pago simulado queda bloqueado al activar Mercado Pago", async () => {
    const f = await fixture();
    assert.equal((await api(ctx.base, "POST", `/bookings/${f.booking.id}/pay`, f.user.token)).status, 409);
    assert.equal(await count(ctx.pool, "tickets"), 0);
  });

  test("las entradas gratuitas se confirman sin crear un cobro", async () => {
    const f = await fixture("0.00");
    const response = await api(ctx.base, "POST", `/bookings/${f.booking.id}/checkout`, f.user.token);
    assert.equal(response.status, 200);
    assert.equal(response.body.mode, "free");
    assert.equal(response.body.ticket.montoPagado, 0);
    assert.equal(preferences.length, 0);
  });

  test("rechaza cuentas vendedoras reales y redirecciones ajenas a Mercado Pago", async () => {
    const second = await startTestContext(options);
    try {
      realSeller = true;
      const f = await fixture();
      assert.equal((await api(second.base, "POST", `/bookings/${f.booking.id}/checkout`, f.user.token)).status, 503);
      assert.equal(preferences.length, 0);
      realSeller = false;
      unsafeRedirect = true;
      assert.equal((await api(second.base, "POST", `/bookings/${f.booking.id}/checkout`, f.user.token)).status, 503);
      assert.equal(await count(ctx.pool, "tickets"), 0);
    } finally { await second.close(); }
  });
});

describe("confirmación por webhook", () => {
  test("acepta una firma válida con el id normalizado a minúsculas sin confiar en el body", async () => {
    const f = await fixture();
    const c = await checkout(f);
    const p = payment(c.id);
    assert.equal((await notify(p.id, { lowercaseSignature: true })).status, 200);
    assert.equal((await result(p.id)).resultado, "CONFIRMED");
    assert.equal(await count(ctx.pool, "tickets"), 1);
  });
  test("una order sin cobros puede omitir campos al crearse y vencer, sin emitir ticket", async () => {
    const f = await fixture();
    const c = await checkout(f);
    const p = payment(c.id, { status: "created" });
    const raw: Partial<ProviderOrder> = { ...p };
    delete raw.status_detail;
    delete raw.total_paid_amount;
    payments.set(p.id, raw as ProviderOrder);
    assert.equal((await notify(p.id)).status, 200);
    assert.equal((await result(p.id)).resultado, "PENDING");
    assert.equal(await count(ctx.pool, "tickets"), 0);
    raw.status = "expired";
    raw.last_updated_date = new Date(Date.now() + 1000).toISOString();
    payments.set(p.id, raw as ProviderOrder);
    assert.equal((await notify(p.id)).status, 200);
    assert.equal((await result(p.id)).resultado, "REJECTED");
    assert.equal(await count(ctx.pool, "tickets"), 0);
  });
  test("firma falsa o identificadores contradictorios no confirman una compra", async () => {
    const f = await fixture();
    const c = await checkout(f);
    const p = payment(c.id);
    assert.equal((await notify(String(p.id), { signature: 'ts=1000000000000,v1=' + '0'.repeat(64) })).status, 401);
    assert.equal((await notify(String(p.id), { body: { type: "order", data: { id: "999" } } })).status, 400);
    assert.equal(await count(ctx.pool, "tickets"), 0);
  });

  test("10 avisos repetidos entre dos instancias emiten un solo ticket sin volver a descontar stock", async () => {
    const f = await fixture();
    const c = await checkout(f);
    const p = payment(c.id);
    const second = await startTestContext(options);
    try {
      const replies = await Promise.all(Array.from({ length: 10 }, (_, i) => notify(String(p.id), { base: i % 2 ? second.base : ctx.base })));
      assert.ok(replies.every(r => r.status === 200));
      assert.equal(await count(ctx.pool, "tickets"), 1);
      assert.equal(await stockOf(ctx.pool, f.eventId), 18);
      assert.equal((await result(String(p.id))).resultado, "CONFIRMED");
      const status = await api(ctx.base, "GET", `/payments/bookings/${f.booking.id}`, f.user.token);
      assert.equal(status.body.status, "CONFIRMED");
    } finally { await second.close(); }
  });

  test("la API consultada determina el estado; pending y rejected no generan tickets", async () => {
    const f = await fixture();
    const c = await checkout(f);
    const p = payment(c.id, { status: "processing", status_detail: "in_process" });
    assert.equal((await notify(String(p.id), { body: { type: "order", data: { id: p.id }, status: "processed" } })).status, 200);
    assert.equal((await result(String(p.id))).resultado, "PENDING");
    p.status = "failed";
    p.last_updated_date = new Date(Date.now() + 1000).toISOString();
    assert.equal((await notify(String(p.id))).status, 200);
    assert.equal(await count(ctx.pool, "tickets"), 0);
    p.status = "processed";
    p.status_detail = "accredited";
    p.last_updated_date = new Date(Date.now() + 2000).toISOString();
    assert.equal((await notify(String(p.id))).status, 200);
    assert.equal(await count(ctx.pool, "tickets"), 1);
  });

  test("importe o moneda incorrectos quedan para revisión y no emiten entradas", async () => {
    const f = await fixture();
    const c = await checkout(f);
    for (const change of [{ total_amount: "1.00" }, { currency: "USD" }, { total_paid_amount: "0.00" }]) {
      const p = payment(c.id, change);
      assert.equal((await notify(String(p.id))).status, 200);
      assert.equal((await result(String(p.id))).resultado, "REVIEW_REQUIRED");
    }
    assert.equal(await count(ctx.pool, "tickets"), 0);
    assert.equal(await stockOf(ctx.pool, f.eventId), 18);
    assert.equal((await api(ctx.base, "GET", "/payments/reviews", f.user.token)).status, 403);
    const admin = await createUser(ctx, "admin");
    const reviews = await api(ctx.base, "GET", "/payments/reviews", admin.token);
    assert.equal(reviews.body.length, 3);
  });

  test("pagos reales o de otro vendedor se rechazan", async () => {
    const f = await fixture();
    const c = await checkout(f);
    assert.equal((await notify(String(payment(c.id, { live_mode: true }).id))).status, 400);
    assert.equal((await notify(String(payment(c.id, { user_id: "9876" }).id))).status, 400);
    assert.equal(await count(ctx.pool, "tickets"), 0);
  });

  test("un pago fuera de plazo no recupera stock ya reservado por otras personas", async () => {
    const f = await fixture();
    const c = await checkout(f);
    await ctx.pool.query("UPDATE bookings SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [f.booking.id]);
    await ctx.bookingService.expireStale();
    for (let i = 0; i < 2; i++) {
      const other = await createUser(ctx);
      assert.equal((await api(ctx.base, "POST", "/bookings", other.token, { id_evento: f.eventId, cantidad: 10 })).status, 201);
    }
    const p = payment(c.id);
    assert.equal((await notify(String(p.id))).status, 200);
    assert.equal((await result(String(p.id))).resultado, "REVIEW_REQUIRED");
    assert.equal(await stockOf(ctx.pool, f.eventId), 0);
    assert.equal(await count(ctx.pool, "tickets"), 0);
  });

  test("un segundo pago aprobado se registra para revisión sin duplicar el ticket", async () => {
    const f = await fixture();
    const c = await checkout(f);
    const first = payment(c.id);
    const second = payment(c.id);
    await notify(String(first.id));
    await notify(String(second.id));
    assert.equal((await result(String(second.id))).resultado, "REVIEW_REQUIRED");
    assert.equal(await count(ctx.pool, "tickets"), 1);
  });

  test("un intento rechazado o devuelto no oculta el pago que confirmó la reserva", async () => {
    const f = await fixture();
    const c = await checkout(f);
    const confirmed = payment(c.id);
    await notify(String(confirmed.id));
    const other = payment(c.id, { status: "failed" });
    await notify(String(other.id));
    assert.equal((await api(ctx.base, "GET", `/payments/bookings/${f.booking.id}`, f.user.token)).body.status, "CONFIRMED");
    other.status = "processed";
    other.status_detail = "partially_refunded";
    other.last_updated_date = new Date(Date.now() + 500).toISOString();
    await notify(other.id);
    assert.equal((await ctx.pool.query("SELECT estado FROM tickets WHERE id_reserva=$1", [f.booking.id])).rows[0].estado, "ACTIVO");
    other.status = "refunded";
    other.status_detail = "refunded";
    other.last_updated_date = new Date(Date.now() + 1000).toISOString();
    await notify(String(other.id));
    assert.equal((await api(ctx.base, "GET", `/payments/bookings/${f.booking.id}`, f.user.token)).body.status, "CONFIRMED");
    assert.equal((await ctx.pool.query("SELECT estado FROM tickets WHERE id_reserva=$1", [f.booking.id])).rows[0].estado, "ACTIVO");
  });

  test("un reembolso cancela el QR y los avisos antiguos no lo reactivan", async () => {
    const f = await fixture();
    const c = await checkout(f);
    const p = payment(c.id);
    await notify(String(p.id));
    p.status = "refunded";
    p.last_updated_date = new Date(Date.now() + 1000).toISOString();
    await notify(String(p.id));
    p.status = "processed";
    p.status_detail = "accredited";
    p.last_updated_date = new Date(Date.now() + 2000).toISOString();
    await notify(String(p.id));
    const { rows: [ticket] } = await ctx.pool.query("SELECT estado FROM tickets WHERE id_reserva=$1", [f.booking.id]);
    assert.equal(ticket.estado, "CANCELADO");
    assert.equal((await result(String(p.id))).resultado, "REFUNDED");
    assert.equal(await stockOf(ctx.pool, f.eventId), 18);
  });

  test("fallos del proveedor permiten reintentar sin emitir un ticket anticipado", async () => {
    const f = await fixture();
    const c = await checkout(f);
    const p = payment(c.id);
    offline = true;
    assert.equal((await notify(String(p.id))).status, 503);
    assert.equal(await count(ctx.pool, "tickets"), 0);
    offline = false;
    assert.equal((await notify(String(p.id))).status, 200);
    assert.equal(await count(ctx.pool, "tickets"), 1);
  });

  test("un reembolso parcial del pago confirmado cancela su QR y queda para revisión", async () => {
    const f = await fixture();
    const c = await checkout(f);
    const p = payment(c.id);
    await notify(p.id);
    p.status_detail = "partially_refunded";
    p.last_updated_date = new Date(Date.now() + 1000).toISOString();
    await notify(p.id);
    assert.equal((await result(p.id)).resultado, "REVIEW_REQUIRED");
    assert.equal((await ctx.pool.query("SELECT estado FROM tickets WHERE id_reserva=$1", [f.booking.id])).rows[0].estado, "CANCELADO");
    assert.equal(await stockOf(ctx.pool, f.eventId), 18);
  });

  test("si falla la emisión del ticket, la confirmación completa se revierte y puede reintentarse", async () => {
    const f = await fixture();
    const c = await checkout(f);
    const p = payment(c.id);
    await ctx.pool.query("ALTER TABLE tickets ADD CONSTRAINT payment_test_failure CHECK (false)");
    try {
      assert.equal((await notify(String(p.id))).status, 409);
      assert.equal(await count(ctx.pool, "tickets"), 0);
      assert.equal(await result(String(p.id)), undefined);
      assert.equal(await count(ctx.pool, "bookings", "estado='COMPLETED'"), 0);
    } finally { await ctx.pool.query("ALTER TABLE tickets DROP CONSTRAINT payment_test_failure"); }
    assert.equal((await notify(String(p.id))).status, 200);
    assert.equal(await count(ctx.pool, "tickets"), 1);
  });

  test("una referencia ajena se ignora sin modificar reservas", async () => {
    const p = payment("pedido-externo");
    assert.equal((await notify(String(p.id))).status, 200);
    assert.equal(await count(ctx.pool, "tickets"), 0);
  });
});

test("el gateway de prueba solo publica el webhook y el retorno al navegador", async () => {
  const gateway = createPaymentGateway(ctx.base);
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(base + "/api/users")).status, 404);
    assert.equal((await fetch(base + "/api/health")).status, 404);
    const id = randomUUID();
    const returned = await fetch(base + `/reservas/${id}?status=approved&url=https://otro.example`, { redirect: "manual" });
    assert.equal(returned.status, 302);
    assert.equal(returned.headers.get("location"), `http://localhost:3001/reservas/${id}?pago=retorno`);
    const f = await fixture();
    const c = await checkout(f);
    const p = payment(c.id);
    const passed = await notify(String(p.id), { base: base + "/api" });
    assert.equal(passed.status, 200);
    assert.equal(await count(ctx.pool, "tickets"), 1);
  } finally { await new Promise<void>((resolve) => gateway.close(() => resolve())); }
});

test("configuración de pagos exige credenciales y URLs HTTPS", () => {
  assert.equal(readPaymentConfig({}).provider, "simulated");
  assert.throws(() => readPaymentConfig({ PAYMENT_PROVIDER: "live" }), /PAYMENT_PROVIDER/);
  assert.throws(() => readPaymentConfig({ PAYMENT_PROVIDER: "mercadopago_test" }), /credenciales/);
  assert.throws(() => readPaymentConfig({ PAYMENT_PROVIDER: "mercadopago_test", MP_ACCESS_TOKEN: "APP_USR-test", MP_WEBHOOK_SECRET: config.webhookSecret, MP_TEST_SELLER_ID: "1234", MP_WEBHOOK_URL: "http://localhost/hook" }), /HTTPS/);
});
