// Se importa ANTES que cualquier módulo de src/, porque src/config/env.ts lee las variables al cargarse.
if (!process.env.TEST_DATABASE_URL) {
  throw new Error("Falta TEST_DATABASE_URL. Ejecuta las pruebas con: npm test");
}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.JWT_SECRET = "secreto-solo-para-pruebas-automaticas";
process.env.BCRYPT_SALT_ROUNDS = "4"; // hashes rápidos en los tests
process.env.BOOKING_HOLD_MINUTES = "5";
process.env.TURNSTILE_MODE = "test";
process.env.TURNSTILE_SECRET_KEY = "1x0000000000000000000000000000000AA";
process.env.API_PROXY_SECRET = "secreto-proxy-solo-pruebas-automaticas";
process.env.MAX_PENDING_BOOKINGS = "3";
process.env.PAYMENT_PROVIDER = "simulated";

export {};
