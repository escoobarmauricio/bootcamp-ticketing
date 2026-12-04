import express from "express";
import { Pool } from "pg";
import { createRepositories, createTransactionRunner } from "./db/repositories";
import { authenticate } from "./middlewares/auth.middleware";
import { errorHandler, notFoundHandler } from "./middlewares/error.middleware";
import { requestLogger } from "./middlewares/logger.middleware";
import { AuthController } from "./modules/auth/auth.controller";
import { createAuthRouter } from "./modules/auth/auth.routes";
import { AuthService } from "./modules/auth/auth.service";
import { BookingController } from "./modules/booking/booking.controller";
import { createBookingRouter } from "./modules/booking/booking.routes";
import { BookingService } from "./modules/booking/booking.service";
import { EventController } from "./modules/event/event.controller";
import { createEventRouter } from "./modules/event/event.routes";
import { EventService } from "./modules/event/event.service";
import { TicketController } from "./modules/ticket/ticket.controller";
import { createTicketRouter } from "./modules/ticket/ticket.routes";
import { TicketService } from "./modules/ticket/ticket.service";
import { UserController } from "./modules/user/user.controller";
import { createUserRouter } from "./modules/user/user.routes";
import { UserService } from "./modules/user/user.service";
import { createProtection, SecurityOptions } from "./security/protection";

export interface AppOptions {
  /** Silencia el log de cada petición (útil en los tests). */
  quiet?: boolean;
  security?: SecurityOptions;
}

export function createApp(pool: Pool, options: AppOptions = {}) {
  // Composición de dependencias: repositorios -> servicios -> controladores -> rutas.
  // `repos` usa el pool para lecturas sueltas; `transaction` da repositorios que comparten una transacción.
  const repos = createRepositories(pool);
  const transaction = createTransactionRunner(pool);

  const authService = new AuthService(repos.users);
  const bookingService = new BookingService(repos, transaction);
  const protect = authenticate(authService);
  const protection = createProtection(pool, options.security);

  const app = express();
  if (!options.quiet) app.use(requestLogger);
  app.use(express.json());
  app.use(protection.identity);

  app.get("/api/health", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });
  app.use("/api/auth", createAuthRouter(new AuthController(authService), protection));
  app.use("/api/users", createUserRouter(new UserController(new UserService(repos.users)), protect));
  app.use("/api/events", createEventRouter(new EventController(new EventService(repos.events)), protect));
  app.use("/api/bookings", createBookingRouter(new BookingController(bookingService), protect, protection));
  app.use(
    "/api/tickets",
    createTicketRouter(new TicketController(new TicketService(repos.tickets, repos.bookings)), protect),
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  // bookingService se devuelve para que server.ts arranque el job de expiración.
  return { app, bookingService };
}
