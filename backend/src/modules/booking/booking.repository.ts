import { Queryable } from "../../config/database";
import { toAmount } from "../../utils/validation";
import { Booking, BookingState, NewBooking } from "./booking.types";

export interface BookingRepository {
  lockUser(userId: string): Promise<void>;
  countPending(userId: string): Promise<number>;
  findById(id: string): Promise<Booking | undefined>;
  findByUser(userId: string): Promise<Booking[]>;
  /** Crea la reserva PENDING; vence en `holdSeconds` contados con el reloj de la base. */
  create(data: NewBooking): Promise<Booking>;
  /** PENDING vigente (expires_at > ahora) -> COMPLETED, atómico. Devuelve undefined si no se pudo. */
  complete(id: string): Promise<Booking | undefined>;
  /**
   * Reclama las reservas PENDING vencidas (o solo `id`, si se indica) y las pasa a EXPIRED.
   * Usa FOR UPDATE SKIP LOCKED: si dos procesos expiran a la vez, cada reserva la reclama uno
   * solo, y únicamente quien la reclamó repone su stock (nunca se repone dos veces).
   */
  claimExpired(id?: string): Promise<Booking[]>;
}

interface BookingRow {
  id: string;
  id_usuario: string;
  id_evento: string;
  cantidad: number;
  precio_unitario: string; // NUMERIC llega como texto
  estado: BookingState;
  expires_at: Date;
  created_at: Date;
}

const COLUMNS = "id, id_usuario, id_evento, cantidad, precio_unitario, estado, expires_at, created_at";

const toDomain = (row: BookingRow): Booking => ({
  id: row.id,
  id_usuario: row.id_usuario,
  id_evento: row.id_evento,
  cantidad: row.cantidad,
  precioUnitario: toAmount(row.precio_unitario),
  estado: row.estado,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
});

export class PgBookingRepository implements BookingRepository {
  constructor(private readonly db: Queryable) {}

  async lockUser(userId: string) {
    await this.db.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
  }

  async countPending(userId: string) {
    const { rows } = await this.db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM bookings WHERE id_usuario = $1 AND estado = 'PENDING' AND expires_at > statement_timestamp()", [userId],
    );
    return rows[0].n;
  }

  async findById(id: string) {
    const { rows } = await this.db.query<BookingRow>(`SELECT ${COLUMNS} FROM bookings WHERE id = $1`, [id]);
    return rows[0] ? toDomain(rows[0]) : undefined;
  }

  async findByUser(userId: string) {
    const { rows } = await this.db.query<BookingRow>(
      `SELECT ${COLUMNS} FROM bookings WHERE id_usuario = $1 ORDER BY created_at DESC, id`,
      [userId],
    );
    return rows.map(toDomain);
  }

  async create(data: NewBooking) {
    const { rows } = await this.db.query<BookingRow>(
      `INSERT INTO bookings (id_usuario, id_evento, cantidad, precio_unitario, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))
       RETURNING ${COLUMNS}`,
      [data.id_usuario, data.id_evento, data.cantidad, data.precioUnitario, data.holdSeconds],
    );
    return toDomain(rows[0]);
  }

  async complete(id: string) {
    // Si dos pagos llegan a la vez, el segundo espera el bloqueo de la fila, vuelve a evaluar
    // estado = 'PENDING' (ya es COMPLETED) y no actualiza nada.
    const { rows } = await this.db.query<BookingRow>(
      `UPDATE bookings SET estado = 'COMPLETED'
       WHERE id = $1 AND estado = 'PENDING' AND expires_at > now()
       RETURNING ${COLUMNS}`,
      [id],
    );
    return rows[0] ? toDomain(rows[0]) : undefined;
  }

  async claimExpired(id?: string) {
    const { rows } = await this.db.query<BookingRow>(
      `UPDATE bookings SET estado = 'EXPIRED'
       WHERE estado = 'PENDING' AND id IN (
         SELECT id FROM bookings
         WHERE estado = 'PENDING' AND expires_at <= now() AND ($1::uuid IS NULL OR id = $1::uuid)
         ORDER BY expires_at
         FOR UPDATE SKIP LOCKED
       )
       RETURNING ${COLUMNS}`,
      [id ?? null],
    );
    return rows.map(toDomain);
  }
}
