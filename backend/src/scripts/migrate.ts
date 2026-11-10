// Uso: npm run db:migrate  — aplica las migraciones pendientes de backend/migrations.
import { createPool } from "../config/database";
import { env } from "../config/env";
import { runMigrations } from "../db/migrate";

async function main() {
  const pool = createPool(env.databaseUrl, 1);
  try {
    const applied = await runMigrations(pool);
    console.log(applied.length ? `Migraciones aplicadas: ${applied.join(", ")}` : "La base ya estaba al día.");
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error("No se pudieron aplicar las migraciones:", error);
  process.exit(1);
});
