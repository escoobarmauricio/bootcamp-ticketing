import { Queryable } from "../../config/database";
import { AppError } from "../../errors/AppError";
import { isUniqueViolation } from "../../utils/pg-errors";
import { toAmount } from "../../utils/validation";
import { NewTicket, Ticket, TicketState } from "./ticket.types";

export interface TicketRepository {
  findById(id: string): Promise<Ticket | undefined>;
  findByCode(codigoQR: string): Promise<Ticket | undefined>;
  /** Tickets de las reservas del usuario, del más nuevo al más viejo. */
  findByUser(userId: string): Promise<Ticket[]>;
  /**
   * Emite el ticket de una reserva. El monto se calcula en SQL con el precio guardado en la reserva.
   * Lanza AppError 409 si la reserva ya tiene ticket (restricción UNIQUE en id_reserva).
   */
  create(data: NewTicket): Promise<Ticket>;
  /** Pasa ACTIVO -> USADO de forma atómica. Devuelve undefined si no estaba ACTIVO. */
  markUsed(codigoQR: string): Promise<Ticket | undefined>;
}

interface TicketRow {
  id: string;
  id_reserva: string;
  codigo_qr: string;
  estado: TicketState;
  monto_pagado: string; // NUMERIC llega como texto
  fecha_compra: Date;
}

const COLUMNS = "id, id_reserva, codigo_qr, estado, monto_pagado, fecha_compra";

const toDomain = (row: TicketRow): Ticket => ({
  id: row.id,
  id_reserva: row.id_reserva,
  codigoQR: row.codigo_qr,
  estado: row.estado,
  montoPagado: toAmount(row.monto_pagado),
  fechaCompra: row.fecha_compra,
});

export class PgTicketRepository implements TicketRepository {
  constructor(private readonly db: Queryable) {}

  async findById(id: string) {
    const { rows } = await this.db.query<TicketRow>(`SELECT ${COLUMNS} FROM tickets WHERE id = $1`, [id]);
    return rows[0] ? toDomain(rows[0]) : undefined;
  }

  async findByCode(codigoQR: string) {
    const { rows } = await this.db.query<TicketRow>(`SELECT ${COLUMNS} FROM tickets WHERE codigo_qr = $1`, [codigoQR]);
    return rows[0] ? toDomain(rows[0]) : undefined;
  }

  async findByUser(userId: string) {
    const { rows } = await this.db.query<TicketRow>(
      `SELECT ${COLUMNS.split(", ").map((c) => `t.${c}`).join(", ")}
       FROM tickets t JOIN bookings b ON b.id = t.id_reserva
       WHERE b.id_usuario = $1 AND b.estado = 'COMPLETED'
       ORDER BY t.fecha_compra DESC, t.id`,
      [userId],
    );
    return rows.map(toDomain);
  }

  async create(data: NewTicket) {
    try {
      const { rows } = await this.db.query<TicketRow>(
        `INSERT INTO tickets (id_reserva, codigo_qr, monto_pagado)
         SELECT b.id, $2, b.precio_unitario * b.cantidad FROM bookings b WHERE b.id = $1
         RETURNING ${COLUMNS}`,
        [data.id_reserva, data.codigoQR],
      );
      if (!rows[0]) throw AppError.notFound("Reserva no encontrada");
      return toDomain(rows[0]);
    } catch (err) {
      if (isUniqueViolation(err)) throw AppError.conflict("Esta reserva ya tiene un ticket emitido");
      throw err;
    }
  }

  async markUsed(codigoQR: string) {
    // UPDATE condicional y atómico: dos lecturas simultáneas del mismo QR -> solo una lo consume.
    const { rows } = await this.db.query<TicketRow>(
      `UPDATE tickets SET estado = 'USADO' WHERE codigo_qr = $1 AND estado = 'ACTIVO' RETURNING ${COLUMNS}`,
      [codigoQR],
    );
    return rows[0] ? toDomain(rows[0]) : undefined;
  }
}
