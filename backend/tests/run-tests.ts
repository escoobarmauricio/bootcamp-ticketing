/**
 * npm test
 *
 * Levanta un PostgreSQL TEMPORAL (paquete embedded-postgres, en una carpeta del sistema que se
 * borra al terminar) y corre las pruebas de tests/*.test.ts contra él.
 * Si definís TEST_DATABASE_URL se usa esa base en su lugar; por seguridad su nombre debe
 * contener "test", porque las pruebas vacían las tablas.
 */
import "dotenv/config"; // permite definir TEST_DATABASE_URL en el .env
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });

function runNodeTests(databaseUrl: string): number {
  const result = spawnSync(
    process.execPath,
    ["--test", "--test-concurrency=1", "--import", "tsx", ...process.argv.slice(2), "tests/*.test.ts"],
    { stdio: "inherit", env: { ...process.env, TEST_DATABASE_URL: databaseUrl }, cwd: path.resolve(__dirname, "..") },
  );
  return result.status ?? 1;
}

async function main() {
  const external = process.env.TEST_DATABASE_URL;
  if (external) {
    const dbName = new URL(external).pathname.slice(1);
    if (!dbName.includes("test")) {
      throw new Error(`TEST_DATABASE_URL apunta a "${dbName}": por seguridad el nombre debe contener "test".`);
    }
    console.log(`Usando la base de pruebas ${dbName}`);
    process.exitCode = runNodeTests(external);
    return;
  }

  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const port = await freePort();
  const pg = new EmbeddedPostgres({
    databaseDir: mkdtempSync(path.join(tmpdir(), "ticketing-pg-test-")),
    user: "postgres",
    password: "postgres",
    port,
    persistent: false, // borra la carpeta de datos al detenerse
    onLog: () => undefined,
  });
  console.log(`Iniciando PostgreSQL temporal en el puerto ${port}...`);
  await pg.initialise();
  await pg.start();
  try {
    await pg.createDatabase("ticketing_test");
    process.exitCode = runNodeTests(`postgres://postgres:postgres@127.0.0.1:${port}/ticketing_test`);
  } finally {
    await pg.stop();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
