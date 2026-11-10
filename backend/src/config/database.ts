import { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

/**
 * Lo mínimo que necesita un repositorio para hablar con PostgreSQL.
 * Lo cumplen tanto el Pool (una conexión cualquiera por consulta) como un PoolClient
 * (una conexión fija, necesaria para que varias consultas compartan la misma transacción).
 */
export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
}

export function createPool(connectionString: string, max = 10): Pool {
  const pool = new Pool({ connectionString, max });
  // Un error en una conexión inactiva no debe tumbar el proceso.
  pool.on("error", (err) => console.error("Error de PostgreSQL (conexión inactiva):", err.message));
  return pool;
}

/** Comprueba que la base responde y que las migraciones están aplicadas. */
export async function checkDatabase(pool: Pool): Promise<void> {
  const { rows } = await pool.query<{ ok: boolean }>("SELECT to_regclass('public.tickets') IS NOT NULL AS ok");
  if (!rows[0].ok) {
    throw new Error("La base no tiene las tablas. Ejecuta primero: npm run db:migrate");
  }
  console.log("PostgreSQL conectado");
}

/**
 * Ejecuta `work` dentro de una transacción con una única conexión.
 * Si `work` termina bien hace COMMIT; si lanza un error hace ROLLBACK y lo vuelve a lanzar,
 * así nunca quedan operaciones a medias (por ejemplo, stock descontado sin reserva).
 */
export async function withTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
