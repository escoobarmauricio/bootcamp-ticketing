import { api, count, createEvent, createUser, resetDb, startTestContext, statusCounts, stockOf, TestContext } from "./helpers";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { createRepositories, createTransactionRunner, TransactionRunner } from "../src/db/repositories";
import { BookingService } from "../src/modules/booking/booking.service";

let ctx: TestContext;
before(async () => (ctx = await startTestContext()));
after(async () => ctx.close());
beforeEach(async () => resetDb(ctx.pool));

const reserve = (token: string, id_evento: string, cantidad = 1) =>
  api(ctx.base, "POST", "/bookings", token, { id_evento, cantidad });
const pay = (token: string, bookingId: string) => api(ctx.base, "POST", `/bookings/${bookingId}/pay`, token);

describe("flujo completo", () => {
  test("reserva -> pago -> ticket -> QR, con el precio guardado al reservar y montos exactos", async () => {
    const lucia = await createUser(ctx);
    const organizer = await createUser(ctx, "organizer");
    const eventId = await createEvent(ctx.pool, { precio: "1234.56", stock: 10 });

    const booking = await reserve(lucia.token, eventId, 3);
    assert.equal(booking.status, 201);
    assert.equal(booking.body.estado, "PENDING");
    assert.equal(booking.body.precioUnitario, 1234.56);
    assert.equal(booking.body.id_usuario, lucia.id);
    assert.equal(await stockOf(ctx.pool, eventId), 7);

    // El organizador cambia el precio después de la reserva: la reserva conserva el suyo.
    await ctx.pool.query("UPDATE events SET precio = 9999.99 WHERE id = $1", [eventId]);

    const paid = await pay(lucia.token, booking.body.id);
    assert.equal(paid.status, 200);
    assert.equal(paid.body.booking.estado, "COMPLETED");
    assert.equal(paid.body.ticket.montoPagado, 3703.68); // 1234.56 × 3, sin errores de redondeo
    const { rows } = await ctx.pool.query("SELECT monto_pagado::text AS m FROM tickets");
    assert.equal(rows[0].m, "3703.68");

    const mine = await api(ctx.base, "GET", "/tickets/me", lucia.token);
    assert.equal(mine.body.length, 1);
    assert.equal(mine.body[0].id_reserva, booking.body.id);
    const one = await api(ctx.base, "GET", `/tickets/${paid.body.ticket.id}`, lucia.token);
    assert.equal(one.status, 200);

    const first = await api(ctx.base, "POST", "/tickets/validate", organizer.token, { codigoQR: paid.body.ticket.codigoQR });
    assert.equal(first.status, 200);
    assert.equal(first.body.estado, "USADO");
    const second = await api(ctx.base, "POST", "/tickets/validate", organizer.token, { codigoQR: paid.body.ticket.codigoQR });
    assert.equal(second.status, 409);

    const again = await pay(lucia.token, booking.body.id);
    assert.equal(again.status, 409);
    assert.equal(await count(ctx.pool, "tickets"), 1);
  });

  test("otro usuario no puede pagar ni ver la reserva o el ticket ajeno", async () => {
    const lucia = await createUser(ctx);
    const tomas = await createUser(ctx);
    const eventId = await createEvent(ctx.pool);
    const booking = await reserve(lucia.token, eventId);
    assert.equal((await pay(tomas.token, booking.body.id)).status, 403);
    const paid = await pay(lucia.token, booking.body.id);
    assert.equal((await api(ctx.base, "GET", `/tickets/${paid.body.ticket.id}`, tomas.token)).status, 403);
  });
});

describe("concurrencia", () => {
  test("sobreventa: 20 reservas simultáneas por 5 entradas -> exactamente 5 ganan", async () => {
    const eventId = await createEvent(ctx.pool, { stock: 5 });
    const users = await Promise.all(Array.from({ length: 20 }, () => createUser(ctx)));

    const results = await Promise.all(users.map((u) => reserve(u.token, eventId, 1)));

    assert.deepEqual(statusCounts(results), { 201: 5, 409: 15 });
    assert.equal(await stockOf(ctx.pool, eventId), 0);
    assert.equal(await count(ctx.pool, "bookings"), 5);
  });

  test("sobreventa con cantidades variadas: nunca se vende más que el stock", async () => {
    const eventId = await createEvent(ctx.pool, { stock: 10 });
    const user = await createUser(ctx);

    const results = await Promise.all(Array.from({ length: 12 }, () => reserve(user.token, eventId, 3)));

    assert.deepEqual(statusCounts(results), { 201: 3, 409: 9 });
    assert.equal(await stockOf(ctx.pool, eventId), 1);
    const { rows } = await ctx.pool.query("SELECT sum(cantidad)::int AS s FROM bookings");
    assert.equal(rows[0].s, 9);
  });

  test("10 pagos simultáneos de la misma reserva emiten un único ticket", async () => {
    const user = await createUser(ctx);
    const eventId = await createEvent(ctx.pool, { precio: "500.00" });
    const booking = await reserve(user.token, eventId, 2);

    const results = await Promise.all(Array.from({ length: 10 }, () => pay(user.token, booking.body.id)));

    assert.deepEqual(statusCounts(results), { 200: 1, 409: 9 });
    assert.ok(results.filter((r) => r.status === 409).every((r) => r.body.message === "La reserva ya fue pagada"));
    assert.equal(await count(ctx.pool, "tickets"), 1);
  });

  test("10 lecturas simultáneas del mismo QR: solo una entra", async () => {
    const user = await createUser(ctx);
    const organizer = await createUser(ctx, "organizer");
    const eventId = await createEvent(ctx.pool);
    const booking = await reserve(user.token, eventId);
    const { body } = await pay(user.token, booking.body.id);

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        api(ctx.base, "POST", "/tickets/validate", organizer.token, { codigoQR: body.ticket.codigoQR }),
      ),
    );

    assert.deepEqual(statusCounts(results), { 200: 1, 409: 9 });
  });

  test("registro simultáneo con el mismo email: uno solo se crea", async () => {
    const data = { nombre: "Repetida", email: "repetida@test.io", password: "Clave1234" };
    const results = await Promise.all(Array.from({ length: 5 }, () => api(ctx.base, "POST", "/auth/register", undefined, data)));
    assert.deepEqual(statusCounts(results), { 201: 1, 409: 4 });
  });

  test("expiración simultánea (5 barridos + un pago): el stock se repone una sola vez", async () => {
    const user = await createUser(ctx);
    const eventId = await createEvent(ctx.pool, { stock: 5 });
    const booking = await reserve(user.token, eventId, 2);
    assert.equal(await stockOf(ctx.pool, eventId), 3);
    await ctx.pool.query("UPDATE bookings SET expires_at = now() - interval '1 minute'");

    const [payResult, ...sweeps] = await Promise.all([
      pay(user.token, booking.body.id),
      ...Array.from({ length: 5 }, () => ctx.bookingService.expireStale()),
    ]);

    assert.equal(payResult.status, 409);
    assert.match(payResult.body.message, /expiró/);
    assert.ok(sweeps.reduce((a, b) => a + b, 0) <= 1);
    assert.equal(await stockOf(ctx.pool, eventId), 5);
    assert.equal(await count(ctx.pool, "bookings", "estado = 'EXPIRED'"), 1);
    assert.equal(await count(ctx.pool, "tickets"), 0);
  });

  test("una reserva nueva libera antes el stock de las vencidas", async () => {
    const [a, b] = [await createUser(ctx), await createUser(ctx)];
    const eventId = await createEvent(ctx.pool, { stock: 1 });
    assert.equal((await reserve(a.token, eventId)).status, 201);
    assert.equal((await reserve(b.token, eventId)).status, 409);
    await ctx.pool.query("UPDATE bookings SET expires_at = now() - interval '1 second'");
    assert.equal((await reserve(b.token, eventId)).status, 201);
    assert.equal(await stockOf(ctx.pool, eventId), 0);
  });
});

describe("errores entre operaciones (rollback de la transacción)", () => {
  /** Transacción real, pero con un repositorio que falla a propósito en el paso indicado. */
  function failingRunner(step: "tickets.create" | "bookings.create" | "events.releaseStock"): TransactionRunner {
    const real = createTransactionRunner(ctx.pool);
    return (work) =>
      real((repos) => {
        const [repoName, method] = step.split(".") as [keyof typeof repos, string];
        const broken = Object.create(repos[repoName]);
        broken[method] = async () => {
          throw new Error(`Falla simulada en ${step}`);
        };
        return work({ ...repos, [repoName]: broken });
      });
  }

  const serviceWith = (runner: TransactionRunner) => new BookingService(createRepositories(ctx.pool), runner);

  test("si falla la emisión del ticket, la reserva sigue PENDING y no queda ticket", async () => {
    const user = await createUser(ctx);
    const eventId = await createEvent(ctx.pool);
    const booking = await reserve(user.token, eventId, 2);
    const actor = { userId: user.id, rol: "user" as const };

    await assert.rejects(serviceWith(failingRunner("tickets.create")).pay(actor, booking.body.id), /Falla simulada/);

    const { rows } = await ctx.pool.query("SELECT estado FROM bookings WHERE id = $1", [booking.body.id]);
    assert.equal(rows[0].estado, "PENDING");
    assert.equal(await count(ctx.pool, "tickets"), 0);
    // Y se puede volver a pagar normalmente.
    assert.equal((await pay(user.token, booking.body.id)).status, 200);
  });

  test("si falla la creación de la reserva, el stock no se descuenta", async () => {
    const user = await createUser(ctx);
    const eventId = await createEvent(ctx.pool, { stock: 4 });

    await assert.rejects(
      serviceWith(failingRunner("bookings.create")).reserve(user.id, { id_evento: eventId, cantidad: 3 }),
      /Falla simulada/,
    );

    assert.equal(await stockOf(ctx.pool, eventId), 4);
    assert.equal(await count(ctx.pool, "bookings"), 0);
  });

  test("si falla la devolución del stock, la reserva no queda EXPIRED", async () => {
    const user = await createUser(ctx);
    const eventId = await createEvent(ctx.pool, { stock: 4 });
    await reserve(user.token, eventId, 3);
    await ctx.pool.query("UPDATE bookings SET expires_at = now() - interval '1 minute'");

    await assert.rejects(serviceWith(failingRunner("events.releaseStock")).expireStale(), /Falla simulada/);
    assert.equal(await count(ctx.pool, "bookings", "estado = 'PENDING'"), 1);
    assert.equal(await stockOf(ctx.pool, eventId), 1);

    // El siguiente barrido (sin falla) la expira y devuelve el stock una vez.
    assert.equal(await ctx.bookingService.expireStale(), 1);
    assert.equal(await stockOf(ctx.pool, eventId), 4);
  });
});

describe("validaciones e identificadores", () => {
  test("ids: formato inválido -> 400, UUID inexistente -> 404, ObjectId viejo -> 400", async () => {
    const user = await createUser(ctx);
    assert.equal((await api(ctx.base, "GET", "/events/123")).status, 400);
    assert.equal((await api(ctx.base, "GET", "/events/6650f1a2b3c4d5e6f7a8b9c0")).status, 400);
    assert.equal((await api(ctx.base, "GET", `/events/${crypto.randomUUID()}`)).status, 404);
    assert.equal((await reserve(user.token, "6650f1a2b3c4d5e6f7a8b9c0")).status, 400);
    assert.equal((await reserve(user.token, crypto.randomUUID())).status, 404);
    assert.equal((await pay(user.token, crypto.randomUUID())).status, 404);
  });

  test("crear evento: precio con más de 2 decimales -> 400; con centavos -> 201", async () => {
    const admin = await createUser(ctx, "admin");
    const event = {
      titulo: "Evento con centavos",
      fecha: new Date(Date.now() + 86_400_000).toISOString(),
      ubicacion: { nombreLugar: "Teatro", ciudad: "Corrientes", coordenadas: [-58.8, -27.4] },
      precio: 10.123,
      stockDisponible: 10,
    };
    const bad = await api(ctx.base, "POST", "/events", admin.token, event);
    assert.equal(bad.status, 400);
    const ok = await api(ctx.base, "POST", "/events", admin.token, { ...event, precio: 10.1 });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.precio, 10.1);
    assert.deepEqual(ok.body.ubicacion.coordenadas, [-58.8, -27.4]);
    assert.equal((await api(ctx.base, "GET", `/events?ciudad=corr&titulo=centavos`)).body.length, 1);
    assert.equal((await api(ctx.base, "GET", `/events?titulo=%25`)).body.length, 0); // % se busca literal
  });

  test("no se puede reservar un evento que ya comenzó", async () => {
    const user = await createUser(ctx);
    const eventId = await createEvent(ctx.pool, { daysFromNow: -1 });
    assert.equal((await reserve(user.token, eventId)).status, 400);
    assert.equal(await stockOf(ctx.pool, eventId), 10);
  });

  test("un token con id no-UUID (de la versión MongoDB) se rechaza con 401", async () => {
    const jwt = await import("jsonwebtoken");
    const old = jwt.default.sign({ rol: "user" }, process.env.JWT_SECRET!, { subject: "6650f1a2b3c4d5e6f7a8b9c0" });
    assert.equal((await api(ctx.base, "GET", "/users/me", old)).status, 401);
  });

  test("admin lista usuarios y cambia roles con ids UUID", async () => {
    const admin = await createUser(ctx, "admin");
    const user = await createUser(ctx);
    const list = await api(ctx.base, "GET", "/users", admin.token);
    assert.equal(list.status, 200);
    assert.ok(list.body.every((u: { password?: string }) => u.password === undefined));
    const changed = await api(ctx.base, "PATCH", `/users/${user.id}/rol`, admin.token, { rol: "organizer" });
    assert.equal(changed.body.rol, "organizer");
  });
});
