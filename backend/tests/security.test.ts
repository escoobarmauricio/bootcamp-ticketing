import { api, count, createEvent, createUser, resetDb, startTestContext, statusCounts, stockOf, TestContext } from "./helpers";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import { readSecurityConfig } from "../src/config/security";
import { env } from "../src/config/env";
import { RATE_POLICIES } from "../src/security/protection";

let ctx: TestContext;
let calls: string[] = [];
const request: typeof fetch = async (_url, init) => {
  const body = JSON.parse(String(init?.body));
  calls.push(body.remoteip);
  if (body.response.includes("offline")) throw new Error("Sin conexión");
  if (body.response.includes("malformed")) return Response.json(null);
  if (body.response.includes("invalid") || body.response.includes("expired")) return Response.json({ success: false });
  return Response.json({
    success: true,
    hostname: body.response.includes("wrong-host") ? "otro.example" : "tickets.example",
    action: body.response.startsWith("booking") ? "booking" : "register",
  });
};
const options = { security: { request, turnstile: { mode: "live" as const, secretKey: "clave-real-simulada-en-la-prueba", hostnames: ["tickets.example"] }, policies: RATE_POLICIES } };
before(async () => (ctx = await startTestContext(options)));
after(async () => ctx.close());
beforeEach(async () => { await resetDb(ctx.pool); calls = []; });

function registration() { return { nombre: "Persona prueba", email: `${randomUUID()}@test.io`, password: "Clave1234" }; }
async function send(path: string, body: unknown, captcha?: string, extra: Record<string, string> = {}, base = ctx.base) {
  const res = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...(captcha === undefined ? {} : { "X-Turnstile-Token": captcha }), ...extra }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json(), retryAfter: res.headers.get("Retry-After") };
}
const token = (action: "register" | "booking", suffix = "") => `${action}-${suffix}-${randomUUID()}`;

describe("Turnstile en la API", () => {
  test("registro directo sin token o con token inválido no crea usuarios", async () => {
    assert.equal((await send("/auth/register", registration())).status, 400);
    assert.equal((await send("/auth/register", registration(), token("register", "invalid"))).status, 400);
    assert.equal((await send("/auth/register", registration(), token("register", "expired"))).status, 400);
    assert.equal(await count(ctx.pool, "users"), 0);
  });

  test("rechaza un hostname o una acción diferentes", async () => {
    assert.equal((await send("/auth/register", registration(), token("register", "wrong-host"))).status, 400);
    assert.equal((await send("/auth/register", registration(), token("booking"))).status, 400);
    assert.equal(await count(ctx.pool, "users"), 0);
  });

  test("si Siteverify no responde o devuelve JSON inválido, no permite continuar", async () => {
    assert.equal((await send("/auth/register", registration(), token("register", "offline"))).status, 503);
    assert.equal((await send("/auth/register", registration(), token("register", "malformed"))).status, 503);
    assert.equal(await count(ctx.pool, "users"), 0);
  });

  test("un token simultáneo solo crea una cuenta, incluso entre dos instancias", async () => {
    const second = await startTestContext(options);
    try {
      const shared = token("register");
      const results = await Promise.all(Array.from({ length: 6 }, (_, i) => send("/auth/register", registration(), i % 2 ? ` ${shared} ` : shared, {}, i % 2 ? second.base : ctx.base)));
      assert.deepEqual(statusCounts(results), { 201: 1, 400: 5 });
      assert.equal(await count(ctx.pool, "users"), 1);
      assert.equal(calls.length, 1);
    } finally { await second.close(); }
  });

  test("reserva sin CAPTCHA o con acción de registro no descuenta stock", async () => {
    const user = await createUser(ctx);
    const id = await createEvent(ctx.pool);
    const headers = { Authorization: `Bearer ${user.token}` };
    assert.equal((await send("/bookings", { id_evento: id, cantidad: 2 }, undefined, headers)).status, 400);
    assert.equal((await send("/bookings", { id_evento: id, cantidad: 2 }, token("register"), headers)).status, 400);
    assert.equal(await stockOf(ctx.pool, id), 10);
    assert.equal(await count(ctx.pool, "bookings"), 0);
    const accepted = await send("/bookings", { id_evento: id, cantidad: 2 }, token("booking"), headers);
    assert.equal(accepted.status, 201);
    assert.equal(await stockOf(ctx.pool, id), 8);
  });

  test("una cabecera IP falsa no se considera confiable", async () => {
    await send("/auth/register", registration(), token("register"), { "X-Ticketing-Client-IP": "203.0.113.5", "X-Api-Proxy-Secret": "falso" });
    assert.equal(calls.at(-1), "127.0.0.1");
    await send("/auth/register", registration(), token("register"), { "X-Ticketing-Client-IP": "203.0.113.5", "X-Api-Proxy-Secret": env.security.proxySecret });
    assert.equal(calls.at(-1), "203.0.113.5");
  });
});

describe("límites persistentes de intentos", () => {
  test("20 registros simultáneos desde la misma IP permiten solo 10", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => send("/auth/register", registration(), token("register"))));
    assert.deepEqual(statusCounts(results), { 201: 10, 429: 10 });
    assert.equal(await count(ctx.pool, "users"), 10);
    assert.ok(Number(results.find((r) => r.status === 429)?.retryAfter) > 0);
  });

  test("falsificar IPs sin el secreto del proxy no evita el límite", async () => {
    for (let i = 0; i < 10; i++) assert.equal((await send("/auth/register", registration(), token("register"))).status, 201);
    assert.equal((await send("/auth/register", registration(), token("register"), { "X-Ticketing-Client-IP": "203.0.113.10" })).status, 429);
    assert.equal((await send("/auth/register", registration(), token("register"), { "X-Ticketing-Client-IP": "203.0.113.10", "X-Api-Proxy-Secret": env.security.proxySecret })).status, 201);
  });

  test("el límite de login por cuenta persiste entre instancias y normaliza el email", async () => {
    const user = await createUser(ctx);
    for (let i = 0; i < 9; i++) {
      assert.equal((await send("/auth/login", { email: user.email, password: "incorrecta" })).status, 401);
    }
    const second = await startTestContext(options);
    try {
      const blocked = await send("/auth/login", { email: ` ${user.email.toUpperCase()} `, password: user.password }, undefined, {}, second.base);
      assert.equal(blocked.status, 429);
      assert.ok(Number(blocked.retryAfter) > 0);
      await ctx.pool.query("UPDATE request_limits SET expires_at = clock_timestamp() - interval '1 second'");
      assert.equal((await send("/auth/login", { email: user.email, password: user.password }, undefined, {}, second.base)).status, 200);
    } finally { await second.close(); }
  });

  test("reservas excesivas devuelven 429 antes de verificar CAPTCHA", async () => {
    const user = await createUser(ctx);
    const id = await createEvent(ctx.pool, { stock: 100 });
    const headers = { Authorization: `Bearer ${user.token}` };
    for (let i = 0; i < 20; i++) {
      const result = await send("/bookings", { id_evento: id, cantidad: 1 }, token("booking", "invalid"), headers);
      assert.equal(result.status, 400);
    }
    const countBefore = calls.length;
    assert.equal((await send("/bookings", { id_evento: id, cantidad: 1 }, token("booking"), headers)).status, 429);
    assert.equal(calls.length, countBefore);
    assert.equal(await stockOf(ctx.pool, id), 100);
  });
});

describe("reservas pendientes", () => {
  test("10 reservas simultáneas de un usuario permiten exactamente 3", async () => {
    const user = await createUser(ctx);
    const id = await createEvent(ctx.pool, { stock: 100 });
    const results = await Promise.all(Array.from({ length: 10 }, () => api(ctx.base, "POST", "/bookings", user.token, { id_evento: id, cantidad: 1 })));
    assert.deepEqual(statusCounts(results), { 201: 3, 409: 7 });
    assert.equal(await stockOf(ctx.pool, id), 97);
    const other = await createEvent(ctx.pool);
    assert.equal((await api(ctx.base, "POST", "/bookings", user.token, { id_evento: other, cantidad: 1 })).status, 409);
    assert.equal(await stockOf(ctx.pool, other), 10);
  });

  test("pagar o expirar una reserva libera un lugar sin perder stock", async () => {
    const user = await createUser(ctx);
    const id = await createEvent(ctx.pool, { stock: 20 });
    const reservations = [];
    for (let i = 0; i < 3; i++) reservations.push(await api(ctx.base, "POST", "/bookings", user.token, { id_evento: id, cantidad: 1 }));
    assert.equal((await api(ctx.base, "POST", `/bookings/${reservations[0].body.id}/pay`, user.token)).status, 200);
    assert.equal((await api(ctx.base, "POST", "/bookings", user.token, { id_evento: id, cantidad: 1 })).status, 201);
    await ctx.pool.query("UPDATE bookings SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [reservations[1].body.id]);
    assert.equal((await api(ctx.base, "POST", "/bookings", user.token, { id_evento: id, cantidad: 1 })).status, 201);
    assert.equal(await stockOf(ctx.pool, id), 16);
    assert.equal(await count(ctx.pool, "bookings", "estado = 'PENDING'"), 3);
  });
});

test("producción rechaza modo de prueba y claves de desarrollo", () => {
  const development = { TURNSTILE_MODE: "test", TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA", API_PROXY_SECRET: "desarrollo-local-cambiar-antes-de-publicar" };
  assert.equal(readSecurityConfig(development).turnstile.mode, "test");
  assert.throws(() => readSecurityConfig({ ...development, NODE_ENV: "production" }), /Producción/);
  assert.throws(() => readSecurityConfig({ ...development, TURNSTILE_MODE: "live", TURNSTILE_HOSTNAMES: "tickets.example" }), /clave real/);
  assert.throws(() => readSecurityConfig({ ...development, MAX_PENDING_BOOKINGS: "0" }), /MAX_PENDING/);
});
