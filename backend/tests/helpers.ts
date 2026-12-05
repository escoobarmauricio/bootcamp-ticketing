import "./setup-env";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { AddressInfo } from "node:net";
import { Pool } from "pg";
import { AppOptions, createApp } from "../src/app";
import { RATE_POLICIES } from "../src/security/protection";
import { createPool } from "../src/config/database";
import { runMigrations } from "../src/db/migrate";
import { Rol } from "../src/modules/user/user.types";

export interface TestContext {
  pool: Pool;
  base: string;
  bookingService: ReturnType<typeof createApp>["bookingService"];
  close(): Promise<void>;
}

/** Pool + migraciones + API escuchando en un puerto libre. */
export async function startTestContext(options: AppOptions = {}): Promise<TestContext> {
  const pool = createPool(process.env.DATABASE_URL!, 30);
  await runMigrations(pool);
  const policies = Object.fromEntries(Object.entries(RATE_POLICIES).map(([key, value]) => [key, { ...value, limit: 10000 }])) as typeof RATE_POLICIES;
  const mockRequest: typeof fetch = async () => Response.json({ success: true, hostname: "example.com", metadata: { result_with_testing_key: true } });
  const { app, bookingService } = createApp(pool, {
    ...options, quiet: true,
    security: { request: mockRequest, policies, ...options.security },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    pool,
    base: `http://127.0.0.1:${port}/api`,
    bookingService,
    close: async () => {
      server.close();
      await pool.end();
    },
  };
}

/** Vacía las tablas de la base de PRUEBAS entre test y test. */
export async function resetDb(pool: Pool) {
  await pool.query("TRUNCATE provider_payments, payment_checkouts, captcha_tokens, request_limits, tickets, bookings, events, users RESTART IDENTITY CASCADE");
}

export interface ApiResponse {
  status: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export async function api(base: string, method: string, path: string, token?: string, body?: unknown): Promise<ApiResponse> {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "X-Turnstile-Token": `${path === "/bookings" ? "booking" : "register"}-${randomUUID()}`,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

let counter = 0;

/** Registra un usuario por la API, le asigna el rol pedido y devuelve su token. */
export async function createUser(ctx: TestContext, rol: Rol = "user") {
  const email = `persona${++counter}-${Date.now()}@test.io`;
  const password = "Clave1234";
  const reg = await api(ctx.base, "POST", "/auth/register", undefined, { nombre: "Persona Test", email, password });
  if (reg.status !== 201) throw new Error(`No se pudo registrar: ${JSON.stringify(reg.body)}`);
  if (rol !== "user") await ctx.pool.query("UPDATE users SET rol = $2 WHERE id = $1", [reg.body.user.id, rol]);
  const login = await api(ctx.base, "POST", "/auth/login", undefined, { email, password });
  return { id: login.body.user.id as string, token: login.body.token as string, email, password };
}

/** Inserta un evento directo en la base (permite fechas pasadas para probar reglas). */
export async function createEvent(pool: Pool, opts: { precio?: string; stock?: number; daysFromNow?: number } = {}) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO events (titulo, descripcion, fecha, nombre_lugar, ciudad, longitud, latitud, es_local, precio, stock_disponible)
     VALUES ('Evento de prueba', '', now() + make_interval(days => $1), 'Lugar', 'Corrientes', -58.8, -27.4, true, $2, $3)
     RETURNING id`,
    [opts.daysFromNow ?? 10, opts.precio ?? "1000.00", opts.stock ?? 10],
  );
  return rows[0].id;
}

export async function stockOf(pool: Pool, eventId: string): Promise<number> {
  const { rows } = await pool.query<{ s: number }>("SELECT stock_disponible AS s FROM events WHERE id = $1", [eventId]);
  return rows[0].s;
}

export async function count(pool: Pool, table: "users" | "events" | "bookings" | "tickets", where = "TRUE", values: unknown[] = []) {
  const { rows } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, values);
  return rows[0].n;
}

/** Cuenta cuántas respuestas tuvieron cada código HTTP, por ejemplo { 201: 5, 409: 15 }. */
export const statusCounts = (responses: ApiResponse[]) =>
  responses.reduce<Record<number, number>>((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {});
