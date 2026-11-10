import { Pool } from "pg";
import { Queryable, withTransaction } from "../config/database";
import { BookingRepository, PgBookingRepository } from "../modules/booking/booking.repository";
import { EventRepository, PgEventRepository } from "../modules/event/event.repository";
import { PgTicketRepository, TicketRepository } from "../modules/ticket/ticket.repository";
import { PgUserRepository, UserRepository } from "../modules/user/user.repository";

/** Todos los repositorios, conectados a la misma conexión (o transacción). */
export interface Repositories {
  users: UserRepository;
  events: EventRepository;
  bookings: BookingRepository;
  tickets: TicketRepository;
}

export function createRepositories(db: Queryable): Repositories {
  return {
    users: new PgUserRepository(db),
    events: new PgEventRepository(db),
    bookings: new PgBookingRepository(db),
    tickets: new PgTicketRepository(db),
  };
}

/**
 * Ejecuta `work` con repositorios que comparten UNA transacción.
 * Todo lo que se haga con ellos se confirma junto o se deshace junto.
 */
export type TransactionRunner = <T>(work: (repos: Repositories) => Promise<T>) => Promise<T>;

export function createTransactionRunner(pool: Pool): TransactionRunner {
  return (work) => withTransaction(pool, (client) => work(createRepositories(client)));
}
