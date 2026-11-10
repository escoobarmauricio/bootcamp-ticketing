/**
 * Conversión de los documentos de MongoDB (colecciones users, events, bookings, tickets del
 * proyecto original) a filas de PostgreSQL. No depende de MongoDB: recibe objetos planos,
 * así se puede probar sin una base Mongo.
 */
import { Queryable } from "../config/database";

/** Un ObjectId del driver (tiene toHexString) o su texto hexadecimal. */
export type MongoId = string | { toHexString(): string };
type Doc = Record<string, unknown> & { _id: MongoId };

export interface MongoData {
  users: Doc[];
  events: Doc[];
  bookings: Doc[];
  tickets: Doc[];
}

const hex = (id: MongoId) => (typeof id === "string" ? id : id.toHexString()).toLowerCase();

/**
 * Convierte un ObjectId (24 hex) en un UUID determinístico: "00000000-" + los 24 caracteres.
 * Ejemplo: 6650f1a2b3c4d5e6f7a8b9c0 -> 00000000-6650-f1a2-b3c4-d5e6f7a8b9c0.
 * Así cada registro migrado conserva una relación directa con su documento original
 * y el script puede volver a correrse dando siempre los mismos ids.
 */
export function objectIdToUuid(id: MongoId): string {
  const h = hex(id);
  if (!/^[0-9a-f]{24}$/.test(h)) throw new Error(`ObjectId inválido: ${h}`);
  return `00000000-${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}-${h.slice(12)}`;
}

/** Fecha de creación: la guardada o, si falta, la que lleva codificada el ObjectId. */
function createdAt(doc: Doc): Date {
  const value = doc.createdAt;
  if (value instanceof Date || typeof value === "string") return new Date(value);
  return new Date(parseInt(hex(doc._id).slice(0, 8), 16) * 1000);
}

const str = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);
const num = (v: unknown) => Number(v);
/** Importe con 2 decimales exactos, como texto para NUMERIC. */
const money = (v: number) => (Math.round(v * 100) / 100).toFixed(2);

/** Posición de stock_disponible en la fila de events (ver INSERTS.events). */
const STOCK_COL = 10;

export interface PgRows {
  users: unknown[][];
  events: unknown[][];
  bookings: unknown[][];
  tickets: unknown[][];
  warnings: string[];
}

/** Convierte y valida. Los documentos huérfanos o repetidos se omiten y se informan en `warnings`. */
export function transformMongoData(data: MongoData): PgRows {
  const warnings: string[] = [];
  const out: PgRows = { users: [], events: [], bookings: [], tickets: [], warnings };

  const userIds = new Set<string>();
  const emails = new Set<string>();
  for (const u of data.users) {
    const id = objectIdToUuid(u._id);
    const email = str(u.email).trim().toLowerCase();
    if (!email || emails.has(email)) {
      warnings.push(`Usuario ${hex(u._id)} omitido: email vacío o repetido (${email}).`);
      continue;
    }
    emails.add(email);
    userIds.add(id);
    out.users.push([id, str(u.nombre, email).trim(), email, str(u.password), str(u.rol, "user"), createdAt(u)]);
  }

  const eventPrice = new Map<string, number>();
  const eventRows = new Map<string, unknown[]>();
  for (const e of data.events) {
    const id = objectIdToUuid(e._id);
    const ub = (e.ubicacion ?? {}) as Record<string, unknown>;
    const coords = Array.isArray(ub.coordenadas) ? ub.coordenadas : [];
    eventPrice.set(id, num(e.precio));
    const row = [
      id,
      str(e.titulo).trim(),
      str(e.descripcion),
      new Date(e.fecha as string | Date),
      str(ub.nombreLugar).trim(),
      str(ub.ciudad).trim(),
      num(coords[0]),
      num(coords[1]),
      e.esLocal !== false,
      money(num(e.precio)),
      num(e.stockDisponible),
      createdAt(e),
    ];
    eventRows.set(id, row);
    out.events.push(row);
  }

  // Monto pagado por reserva: sirve para reconstruir el precio unitario histórico.
  const paidByBooking = new Map<string, number>();
  for (const t of data.tickets) {
    if (t.id_reserva) paidByBooking.set(objectIdToUuid(t.id_reserva as MongoId), num(t.montoPagado));
  }

  const bookingIds = new Set<string>();
  for (const b of data.bookings) {
    const id = objectIdToUuid(b._id);
    const userId = b.id_usuario ? objectIdToUuid(b.id_usuario as MongoId) : "";
    const eventId = b.id_evento ? objectIdToUuid(b.id_evento as MongoId) : "";
    const cantidad = num(b.cantidad);
    const estado = str(b.estado, "PENDING");
    if (!userIds.has(userId) || !eventPrice.has(eventId)) {
      const eventRow = eventRows.get(eventId);
      if (estado === "PENDING" && eventRow && cantidad > 0) {
        // Una reserva PENDING retiene stock en MongoDB. Si no se importa, nadie la vencería
        // en PostgreSQL y esas entradas quedarían bloqueadas para siempre: se devuelven ahora.
        eventRow[STOCK_COL] = (eventRow[STOCK_COL] as number) + cantidad;
        warnings.push(
          `Reserva PENDING ${hex(b._id)} omitida (su usuario no se importó): se devolvieron ${cantidad} entradas al stock del evento ${hex(b.id_evento as MongoId)}.`,
        );
      } else if (estado === "COMPLETED" && eventRow) {
        warnings.push(
          `Reserva COMPLETED ${hex(b._id)} omitida (su usuario no se importó): sus ${cantidad} entradas ya vendidas siguen descontadas del stock. Revísala a mano.`,
        );
      } else {
        warnings.push(`Reserva ${hex(b._id)} omitida: su usuario o su evento no existe.`);
      }
      continue;
    }
    // MongoDB no guardaba el precio en la reserva: se toma lo pagado / cantidad o, si no hay ticket,
    // el precio actual del evento.
    const paid = paidByBooking.get(id);
    const unitPrice = paid !== undefined && cantidad > 0 ? paid / cantidad : eventPrice.get(eventId)!;
    bookingIds.add(id);
    out.bookings.push([
      id,
      userId,
      eventId,
      cantidad,
      money(unitPrice),
      estado,
      new Date(b.expiresAt as string | Date),
      createdAt(b),
    ]);
  }

  for (const t of data.tickets) {
    const id = objectIdToUuid(t._id);
    const bookingId = t.id_reserva ? objectIdToUuid(t.id_reserva as MongoId) : "";
    if (!bookingIds.has(bookingId)) {
      warnings.push(`Ticket ${hex(t._id)} omitido: su reserva no existe o fue omitida.`);
      continue;
    }
    const fecha = t.fechaCompra ? new Date(t.fechaCompra as string | Date) : createdAt(t);
    out.tickets.push([id, bookingId, str(t.codigoQR), str(t.estado, "ACTIVO"), money(num(t.montoPagado)), fecha]);
  }

  return out;
}

const INSERTS = {
  users: "INSERT INTO users (id, nombre, email, password, rol, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
  events: `INSERT INTO events (id, titulo, descripcion, fecha, nombre_lugar, ciudad, longitud, latitud, es_local, precio, stock_disponible, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
  bookings: `INSERT INTO bookings (id, id_usuario, id_evento, cantidad, precio_unitario, estado, expires_at, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
  tickets: `INSERT INTO tickets (id, id_reserva, codigo_qr, estado, monto_pagado, fecha_compra)
            VALUES ($1, $2, $3, $4, $5, $6)`,
} as const;

/**
 * Inserta las filas en PostgreSQL. Debe llamarse dentro de una transacción (`db` = PoolClient):
 * si una sola fila no cumple las restricciones, no se importa nada.
 * Exige que las tablas estén vacías para no mezclar ni pisar datos existentes.
 */
export async function importIntoPostgres(db: Queryable, rows: PgRows) {
  const { rows: counts } = await db.query<{ total: number }>(
    `SELECT (SELECT count(*) FROM users) + (SELECT count(*) FROM events)
          + (SELECT count(*) FROM bookings) + (SELECT count(*) FROM tickets) AS total`,
  );
  if (Number(counts[0].total) > 0) {
    throw new Error(
      "La base PostgreSQL de destino ya tiene datos. Usa una base nueva (solo con `npm run db:migrate`, sin seed).",
    );
  }
  // Orden por claves foráneas: usuarios y eventos, luego reservas, luego tickets.
  for (const table of ["users", "events", "bookings", "tickets"] as const) {
    for (const values of rows[table]) await db.query(INSERTS[table], values);
  }
  return {
    users: rows.users.length,
    events: rows.events.length,
    bookings: rows.bookings.length,
    tickets: rows.tickets.length,
  };
}
