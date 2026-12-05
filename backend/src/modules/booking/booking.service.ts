import { randomBytes } from "node:crypto";
import { env } from "../../config/env";
import { Repositories, TransactionRunner } from "../../db/repositories";
import { AppError } from "../../errors/AppError";
import { Actor } from "../auth/auth.types";
import { EventRepository } from "../event/event.repository";
import { Ticket } from "../ticket/ticket.types";
import { Booking } from "./booking.types";
import { CreateBookingInput } from "./booking.validation";

export interface PaymentResult {
  booking: Booking;
  ticket: Ticket;
}

export class BookingService {
  /**
   * @param repos       repositorios sobre el pool (lecturas sueltas, sin transacción)
   * @param transaction ejecuta varias operaciones con repositorios que comparten una transacción
   */
  constructor(
    private readonly repos: Repositories,
    private readonly transaction: TransactionRunner,
    private readonly holdMinutes = env.bookingHoldMinutes,
    private readonly paymentProvider = env.payments.provider,
  ) {}

  listMine(userId: string): Promise<Booking[]> {
    return this.repos.bookings.findByUser(userId);
  }

  /**
   * Crea una reserva PENDING y bloquea el stock durante BOOKING_HOLD_MINUTES.
   * En UNA transacción: descuenta el stock (solo si alcanza) y crea la reserva con el precio vigente.
   * Si cualquiera de los dos pasos falla, PostgreSQL deshace ambos: no se pierde stock.
   */
  async reserve(userId: string, { id_evento, cantidad }: CreateBookingInput): Promise<Booking> {
    if (!Number.isInteger(cantidad) || cantidad < 1) {
      throw AppError.badRequest("La cantidad debe ser un entero mayor a 0");
    }
    const event = await this.repos.events.findById(id_evento);
    if (!event) throw AppError.notFound("Evento no encontrado");
    if (event.fecha.getTime() <= Date.now()) {
      throw AppError.badRequest("No se pueden reservar entradas de un evento que ya comenzó o terminó");
    }

    // Antes de decidir si hay stock, libera el de las reservas vencidas que el job aún no procesó.
    await this.expireStale();

    return this.transaction(async ({ events, bookings }) => {
      await bookings.lockUser(userId);
      if (await bookings.countPending(userId) >= env.security.maxPendingBookings) {
        throw AppError.conflict(`Ya tenés ${env.security.maxPendingBookings} reservas pendientes. Pagá una o esperá a que venza`);
      }
      const precio = await events.reserveStock(id_evento, cantidad);
      if (precio === undefined) throw AppError.conflict("No hay stock suficiente para la cantidad solicitada");
      return bookings.create({
        id_usuario: userId,
        id_evento,
        cantidad,
        precioUnitario: precio,
        holdSeconds: this.holdMinutes * 60,
      });
    });
  }

  /**
   * Pago (simulado): en UNA transacción pasa la reserva PENDING vigente a COMPLETED y emite
   * el ticket con su código QR. Si la emisión falla, la reserva vuelve sola a PENDING (ROLLBACK).
   * Si dos pagos llegan a la vez, solo uno gana; el otro recibe 409.
   */
  async pay(actor: Actor, bookingId: string): Promise<PaymentResult> {
    const booking = await this.repos.bookings.findById(bookingId);
    if (!booking) throw AppError.notFound("Reserva no encontrada");
    if (booking.id_usuario !== actor.userId) throw AppError.forbidden("Solo puedes pagar tus propias reservas");
    if (this.paymentProvider !== "simulated" && booking.precioUnitario !== 0) {
      throw AppError.conflict("Este pago debe confirmarse mediante Mercado Pago");
    }
    if (booking.estado === "COMPLETED") throw AppError.conflict("La reserva ya fue pagada");

    const result = await this.transaction(async ({ bookings, tickets }) => {
      const completed = await bookings.complete(bookingId);
      if (!completed) return undefined;
      const ticket = await tickets.create({
        id_reserva: completed.id,
        codigoQR: randomBytes(24).toString("base64url"),
      });
      return { booking: completed, ticket };
    });
    if (result) return result;

    // No se pudo completar: o la pagó otra solicitud simultánea, o venció.
    const current = await this.repos.bookings.findById(bookingId);
    if (current?.estado === "COMPLETED") throw AppError.conflict("La reserva ya fue pagada");
    await this.expireOne(bookingId);
    throw AppError.conflict("La reserva expiró: vuelve a reservar para continuar");
  }

  /**
   * Marca como EXPIRED las reservas PENDING vencidas y repone su stock, todo en una transacción.
   * Lo llama el job periódico y, además, cada reserva nueva. Devuelve cuántas expiró.
   */
  expireStale(): Promise<number> {
    return this.transaction(async ({ bookings, events }) => {
      const expired = await bookings.claimExpired();
      await releaseStockOf(events, expired);
      return expired.length;
    });
  }

  private async expireOne(bookingId: string): Promise<void> {
    await this.transaction(async ({ bookings, events }) => {
      await releaseStockOf(events, await bookings.claimExpired(bookingId));
    });
  }
}

/**
 * Repone el stock de las reservas expiradas, agrupado por evento y siempre en el mismo orden
 * (por id), para que dos expiraciones simultáneas no se bloqueen mutuamente (deadlock).
 */
async function releaseStockOf(events: EventRepository, expired: Booking[]): Promise<void> {
  const perEvent = new Map<string, number>();
  for (const b of expired) perEvent.set(b.id_evento, (perEvent.get(b.id_evento) ?? 0) + b.cantidad);
  for (const eventId of [...perEvent.keys()].sort()) {
    await events.releaseStock(eventId, perEvent.get(eventId)!);
  }
}
