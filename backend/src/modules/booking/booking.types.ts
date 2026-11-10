export const BOOKING_STATES = ["PENDING", "COMPLETED", "EXPIRED"] as const;
export type BookingState = (typeof BOOKING_STATES)[number];

/** Reserva temporal: mientras está PENDING mantiene bloqueado el stock del evento. */
export interface Booking {
  id: string;
  id_usuario: string;
  id_evento: string;
  cantidad: number;
  /** Precio por entrada al momento de reservar (si el evento cambia de precio, se respeta este). */
  precioUnitario: number;
  estado: BookingState;
  /** Momento en que la reserva vence si no se paga (creación + BOOKING_HOLD_MINUTES). */
  expiresAt: Date;
  createdAt: Date;
}

export interface NewBooking {
  id_usuario: string;
  id_evento: string;
  cantidad: number;
  /** Precio exacto (texto NUMERIC tal como lo devolvió PostgreSQL). */
  precioUnitario: string;
  /** Segundos que la reserva bloquea el stock. */
  holdSeconds: number;
}
