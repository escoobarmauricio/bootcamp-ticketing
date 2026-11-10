/**
 * Copia los datos de la base MongoDB del proyecto original a PostgreSQL.
 *
 *   npm run migrate:mongo -- --dry-run   # solo lee y muestra qué se importaría
 *   npm run migrate:mongo                # importa (todo o nada, en una transacción)
 *   npm run migrate:mongo -- --api-detenida   # MongoDB standalone: confirma que nadie escribe en Mongo
 *
 * - Lectura consistente: en replica set / Atlas las cuatro colecciones se leen de una misma
 *   instantánea (sesión snapshot). En un MongoDB standalone no existe esa opción y el script
 *   se niega a importar salvo que se confirme con --api-detenida.
 * - Lo que se escriba en MongoDB DESPUÉS de la lectura no se copia: para el cambio definitivo,
 *   detené la API vieja durante la migración y arrancá la nueva al terminar.
 * - MongoDB solo se LEE (find); no se modifica ni se borra nada de la base original.
 * - En PostgreSQL exige tablas vacías: correr antes `npm run db:migrate` sobre una base nueva.
 * - Variables: MONGO_URI (origen) y DATABASE_URL (destino).
 */
import { checkDatabase, createPool, withTransaction } from "../config/database";
import { env } from "../config/env";
import { importIntoPostgres, transformMongoData } from "./mongo-import";
import { readMongo } from "./mongo-read";

async function main() {
  const mongoUri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!mongoUri) throw new Error("Falta MONGO_URI (la base MongoDB de origen) en el .env");
  const dryRun = process.argv.includes("--dry-run");
  const apiStopped = process.argv.includes("--api-detenida");

  // El --dry-run no escribe nada: se permite sin instantánea, avisando.
  const { data, snapshot } = await readMongo(mongoUri, apiStopped || dryRun);
  console.log(
    snapshot
      ? "Lectura consistente: las cuatro colecciones se leyeron de una misma instantánea de MongoDB."
      : apiStopped
        ? "MongoDB standalone: lectura sin instantánea (confirmaste con --api-detenida que nadie escribe)."
        : "Aviso: lectura sin instantánea (MongoDB standalone). Para importar, detené la API vieja y usá --api-detenida.",
  );
  const rows = transformMongoData(data);
  console.log("Leído de MongoDB:", {
    users: data.users.length,
    events: data.events.length,
    bookings: data.bookings.length,
    tickets: data.tickets.length,
  });
  rows.warnings.forEach((w) => console.warn("Aviso:", w));

  if (dryRun) {
    console.log("Modo --dry-run: no se escribió nada en PostgreSQL.");
    return;
  }

  const pool = createPool(env.databaseUrl, 1);
  try {
    await checkDatabase(pool);
    const imported = await withTransaction(pool, (db) => importIntoPostgres(db, rows));
    console.log("Importado en PostgreSQL:", imported);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error("La migración no se realizó (no se escribió nada):", error.message ?? error);
  process.exit(1);
});
