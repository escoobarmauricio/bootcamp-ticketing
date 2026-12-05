import { api, count, createEvent, createUser, resetDb, startTestContext, TestContext } from "./helpers";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { withTransaction } from "../src/config/database";
import { runMigrations } from "../src/db/migrate";
import { importIntoPostgres, objectIdToUuid, transformMongoData } from "../src/scripts/mongo-import";
import { seed } from "../src/seeds/seeder";
import { UUID_REGEX } from "../src/utils/validation";

let ctx: TestContext;
before(async () => (ctx = await startTestContext()));
after(async () => ctx.close());
beforeEach(async () => resetDb(ctx.pool));

const pgCode = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return undefined;
  } catch (err) {
    return (err as { code?: string }).code;
  }
};

describe("migraciones y restricciones", () => {
  test("volver a migrar no hace nada (las migraciones quedan registradas)", async () => {
    assert.deepEqual(await runMigrations(ctx.pool), []);
    const { rows } = await ctx.pool.query("SELECT nombre FROM schema_migrations ORDER BY nombre");
    assert.deepEqual(rows.map((r) => r.nombre), ["001_esquema_inicial.sql", "002_proteccion_abuso.sql", "003_pagos_mercadopago.sql", "004_orders_mercadopago.sql"]);
  });

  test("la base rechaza stock negativo, ticket duplicado, email en mayúsculas y estados inválidos", async () => {
    const user = await createUser(ctx);
    const eventId = await createEvent(ctx.pool, { stock: 1 });
    assert.equal(await pgCode(ctx.pool.query("UPDATE events SET stock_disponible = -1 WHERE id = $1", [eventId])), "23514");

    const { rows } = await ctx.pool.query(
      `INSERT INTO bookings (id_usuario, id_evento, cantidad, precio_unitario, expires_at)
       VALUES ($1, $2, 1, 100, now()) RETURNING id`,
      [user.id, eventId],
    );
    const insertTicket = (qr: string) =>
      ctx.pool.query("INSERT INTO tickets (id_reserva, codigo_qr, monto_pagado) VALUES ($1, $2, 100)", [rows[0].id, qr]);
    await insertTicket("codigo-uno-1234");
    assert.equal(await pgCode(insertTicket("codigo-dos-1234")), "23505"); // un ticket por reserva

    assert.equal(
      await pgCode(ctx.pool.query("INSERT INTO users (nombre, email, password) VALUES ('X', 'MAYUS@test.io', 'h')")),
      "23514",
    );
    assert.equal(await pgCode(ctx.pool.query("UPDATE bookings SET estado = 'OTRO'")), "23514");
    assert.equal(
      await pgCode(
        ctx.pool.query(
          `INSERT INTO bookings (id_usuario, id_evento, cantidad, precio_unitario, expires_at)
           VALUES ($1, $2, 1, 100, now())`,
          [crypto.randomUUID(), eventId],
        ),
      ),
      "23503", // clave foránea: el usuario no existe
    );
  });

  test("el seed es idempotente y no borra datos existentes", async () => {
    const user = await createUser(ctx);
    assert.deepEqual(await seed(ctx.pool, 4), { users: 4, events: 4 });
    assert.deepEqual(await seed(ctx.pool, 4), { users: 0, events: 0 });
    assert.equal(await count(ctx.pool, "users"), 5);
    assert.equal(await count(ctx.pool, "users", "id = $1", [user.id]), 1);
    const login = await api(ctx.base, "POST", "/auth/login", undefined, { email: "lucia@tickets.io", password: "Tickets2026" });
    assert.equal(login.status, 200);
  });
});

describe("migración de datos desde MongoDB", () => {
  const oid = (n: number) => n.toString(16).padStart(24, "6");

  async function sampleData() {
    const bcrypt = await import("bcrypt");
    const password = await bcrypt.default.hash("Clave1234", 4);
    const old = new Date("2026-10-01T12:00:00Z");
    const future = new Date(Date.now() + 10 * 86_400_000);
    return {
      users: [
        { _id: oid(1), nombre: "Ana", email: "Ana@Test.io", password, rol: "user", createdAt: old },
        { _id: oid(2), nombre: "Ana bis", email: "ana@test.io", password, rol: "user" }, // email repetido
      ],
      events: [
        {
          _id: oid(10),
          titulo: "Show",
          descripcion: "",
          fecha: future,
          ubicacion: { nombreLugar: "Teatro", ciudad: "Corrientes", coordenadas: [-58.8, -27.4] },
          esLocal: true,
          precio: 15000, // el precio actual cambió después de la compra
          stockDisponible: 48,
        },
      ],
      bookings: [
        { _id: oid(20), id_usuario: oid(1), id_evento: oid(10), cantidad: 2, estado: "COMPLETED", expiresAt: old, createdAt: old },
        { _id: oid(21), id_usuario: oid(99), id_evento: oid(10), cantidad: 1, estado: "PENDING", expiresAt: old }, // huérfana
      ],
      tickets: [
        { _id: oid(30), id_reserva: oid(20), codigoQR: "qr-migrado-123456", estado: "ACTIVO", montoPagado: 24000, fechaCompra: old },
        { _id: oid(31), id_reserva: oid(21), codigoQR: "qr-huerfano-12345", estado: "ACTIVO", montoPagado: 15000 },
      ],
    };
  }

  test("objectIdToUuid es determinístico y produce UUIDs válidos para PostgreSQL", async () => {
    const uuid = objectIdToUuid("6650F1A2B3C4D5E6F7A8B9C0");
    assert.equal(uuid, "00000000-6650-f1a2-b3c4-d5e6f7a8b9c0");
    assert.match(uuid, UUID_REGEX);
    const { rows } = await ctx.pool.query("SELECT $1::uuid AS u", [uuid]);
    assert.equal(rows[0].u, uuid);
    assert.throws(() => objectIdToUuid("no-es-un-id"));
  });

  test("importa usuarios, eventos, reservas y tickets; omite huérfanos y conserva contraseñas y precios", async () => {
    const rows = transformMongoData(await sampleData());
    assert.equal(rows.warnings.length, 3); // email repetido, reserva huérfana, ticket de la reserva huérfana

    const imported = await withTransaction(ctx.pool, (db) => importIntoPostgres(db, rows));
    assert.deepEqual(imported, { users: 1, events: 1, bookings: 1, tickets: 1 });

    // La usuaria migrada inicia sesión con su contraseña de siempre y ve su ticket.
    const login = await api(ctx.base, "POST", "/auth/login", undefined, { email: "ana@test.io", password: "Clave1234" });
    assert.equal(login.status, 200);
    assert.equal(login.body.user.id, objectIdToUuid(oid(1)));
    const bookings = await api(ctx.base, "GET", "/bookings/me", login.body.token);
    assert.equal(bookings.body[0].precioUnitario, 12000); // 24000 pagados / 2 entradas, no el precio actual
    const tickets = await api(ctx.base, "GET", "/tickets/me", login.body.token);
    assert.equal(tickets.body[0].codigoQR, "qr-migrado-123456");
    assert.equal(tickets.body[0].montoPagado, 24000);
  });

  test("una reserva PENDING omitida devuelve su stock; una COMPLETED omitida lo deja vendido", async () => {
    const future = new Date(Date.now() + 86_400_000);
    const event = (n: number, stock: number) => ({
      _id: oid(n),
      titulo: `Evento ${n}`,
      fecha: future,
      ubicacion: { nombreLugar: "Teatro", ciudad: "Corrientes", coordenadas: [-58.8, -27.4] },
      precio: 1000,
      stockDisponible: stock,
    });
    const data = {
      users: [
        { _id: oid(1), nombre: "Ana", email: "ana@test.io", password: "hash" },
        { _id: oid(2), nombre: "Ana bis", email: "ANA@test.io", password: "hash" }, // se omite (email repetido)
      ],
      // Evento 10: 5 entradas en total, 2 retenidas por una reserva PENDING -> 3 disponibles en Mongo.
      // Evento 11: 5 entradas en total, 2 vendidas -> 3 disponibles en Mongo.
      events: [event(10, 3), event(11, 3)],
      bookings: [
        { _id: oid(20), id_usuario: oid(2), id_evento: oid(10), cantidad: 2, estado: "PENDING", expiresAt: future },
        { _id: oid(21), id_usuario: oid(2), id_evento: oid(11), cantidad: 2, estado: "COMPLETED", expiresAt: future },
      ],
      tickets: [],
    };

    const rows = transformMongoData(data);
    assert.ok(rows.warnings.some((w) => /devolvieron 2 entradas/.test(w)));
    assert.ok(rows.warnings.some((w) => /ya vendidas siguen descontadas/.test(w)));
    await withTransaction(ctx.pool, (db) => importIntoPostgres(db, rows));

    const { rows: stock } = await ctx.pool.query("SELECT titulo, stock_disponible AS s FROM events ORDER BY titulo");
    assert.deepEqual(
      stock.map((r) => [r.titulo, r.s]),
      [
        ["Evento 10", 5], // las 2 entradas retenidas vuelven a estar disponibles
        ["Evento 11", 3], // las vendidas no se devuelven
      ],
    );
    assert.equal(await count(ctx.pool, "bookings"), 0);
  });

  test("no importa sobre una base con datos, y ante un dato inválido no importa nada", async () => {
    const data = await sampleData();

    await createUser(ctx);
    await assert.rejects(
      withTransaction(ctx.pool, (db) => importIntoPostgres(db, transformMongoData(data))),
      /ya tiene datos/,
    );
    await resetDb(ctx.pool);

    data.tickets[0].estado = "DESCONOCIDO"; // viola la restricción CHECK al final de la importación
    await assert.rejects(withTransaction(ctx.pool, (db) => importIntoPostgres(db, transformMongoData(data))));
    for (const table of ["users", "events", "bookings", "tickets"] as const) {
      assert.equal(await count(ctx.pool, table), 0, `${table} debe quedar vacía`);
    }
  });
});
