import { Queryable } from "../../config/database";
import { escapeLike, toAmount } from "../../utils/validation";
import { Event, EventFilters, NewEvent } from "./event.types";

export interface EventRepository {
  findById(id: string): Promise<Event | undefined>;
  findAll(filters?: EventFilters): Promise<Event[]>;
  create(data: NewEvent): Promise<Event>;
  /**
   * Descuenta stock de forma atómica, solo si alcanza y el evento no comenzó.
   * Devuelve el precio vigente (texto NUMERIC exacto) para guardarlo en la reserva,
   * o undefined (sin tocar nada) si no hay stock suficiente.
   */
  reserveStock(id: string, quantity: number): Promise<string | undefined>;
  /** Repone stock (reserva vencida). */
  releaseStock(id: string, quantity: number): Promise<void>;
}

interface EventRow {
  id: string;
  titulo: string;
  descripcion: string;
  fecha: Date;
  nombre_lugar: string;
  ciudad: string;
  longitud: number;
  latitud: number;
  es_local: boolean;
  precio: string; // NUMERIC llega como texto
  stock_disponible: number;
  created_at: Date;
}

const COLUMNS =
  "id, titulo, descripcion, fecha, nombre_lugar, ciudad, longitud, latitud, es_local, precio, stock_disponible, created_at";

/** Mantiene la forma de respuesta de siempre: ubicacion { nombreLugar, ciudad, coordenadas [lng, lat] }. */
const toDomain = (row: EventRow): Event => ({
  id: row.id,
  titulo: row.titulo,
  descripcion: row.descripcion,
  fecha: row.fecha,
  ubicacion: {
    nombreLugar: row.nombre_lugar,
    ciudad: row.ciudad,
    coordenadas: [row.longitud, row.latitud],
  },
  esLocal: row.es_local,
  precio: toAmount(row.precio),
  stockDisponible: row.stock_disponible,
  createdAt: row.created_at,
});

export class PgEventRepository implements EventRepository {
  constructor(private readonly db: Queryable) {}

  async findById(id: string) {
    const { rows } = await this.db.query<EventRow>(`SELECT ${COLUMNS} FROM events WHERE id = $1`, [id]);
    return rows[0] ? toDomain(rows[0]) : undefined;
  }

  async findAll(filters: EventFilters = {}) {
    const where: string[] = [];
    const values: unknown[] = [];
    if (filters.ciudad) {
      values.push(`%${escapeLike(filters.ciudad)}%`);
      where.push(`ciudad ILIKE $${values.length}`);
    }
    if (filters.titulo) {
      values.push(`%${escapeLike(filters.titulo)}%`);
      where.push(`titulo ILIKE $${values.length}`);
    }
    if (filters.esLocal !== undefined) {
      values.push(filters.esLocal);
      where.push(`es_local = $${values.length}`);
    }
    const { rows } = await this.db.query<EventRow>(
      `SELECT ${COLUMNS} FROM events ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY fecha, id`,
      values,
    );
    return rows.map(toDomain);
  }

  async create(data: NewEvent) {
    const { rows } = await this.db.query<EventRow>(
      `INSERT INTO events (titulo, descripcion, fecha, nombre_lugar, ciudad, longitud, latitud, es_local, precio, stock_disponible)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING ${COLUMNS}`,
      [
        data.titulo,
        data.descripcion,
        data.fecha,
        data.ubicacion.nombreLugar,
        data.ubicacion.ciudad,
        data.ubicacion.coordenadas[0],
        data.ubicacion.coordenadas[1],
        data.esLocal,
        data.precio,
        data.stockDisponible,
      ],
    );
    return toDomain(rows[0]);
  }

  async reserveStock(id: string, quantity: number) {
    // UPDATE condicional: PostgreSQL bloquea la fila del evento, así que dos compradores
    // simultáneos se atienden de a uno y el segundo vuelve a evaluar "stock >= cantidad"
    // con el stock ya descontado. Nunca se vende la misma última entrada dos veces.
    const { rows } = await this.db.query<{ precio: string }>(
      `UPDATE events SET stock_disponible = stock_disponible - $2
       WHERE id = $1 AND stock_disponible >= $2 AND fecha > now()
       RETURNING precio`,
      [id, quantity],
    );
    return rows[0]?.precio;
  }

  async releaseStock(id: string, quantity: number) {
    await this.db.query("UPDATE events SET stock_disponible = stock_disponible + $2 WHERE id = $1", [id, quantity]);
  }
}
