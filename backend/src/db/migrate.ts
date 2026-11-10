import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";

/** Carpeta backend/migrations (funciona igual desde src/ con tsx que desde dist/ compilado). */
export const MIGRATIONS_DIR = path.resolve(__dirname, "..", "..", "migrations");

// Número arbitrario para el bloqueo: evita que dos procesos migren a la vez.
const LOCK_ID = 727_001;

/**
 * Aplica, en orden, los archivos .sql de migrations/ que todavía no se aplicaron.
 * Cada archivo corre en su propia transacción y queda registrado en schema_migrations.
 * Nunca borra datos: solo ejecuta las migraciones nuevas.
 */
export async function runMigrations(pool: Pool, dir = MIGRATIONS_DIR): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];

  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        nombre      text PRIMARY KEY,
        aplicada_en timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await client.query<{ nombre: string }>("SELECT nombre FROM schema_migrations");
    const done = new Set(rows.map((r) => r.nombre));

    for (const file of files.filter((f) => !done.has(f))) {
      const sql = await readFile(path.join(dir, file), "utf8");
      // Misma conexión que tiene el bloqueo; si el archivo falla, ROLLBACK y no se registra.
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (nombre) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Falló la migración ${file}: ${(error as Error).message}`);
      }
      applied.push(file);
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]).catch(() => undefined);
    client.release();
  }
  return applied;
}
