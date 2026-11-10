import bcrypt from "bcrypt";
import { Pool } from "pg";
import { createPool, withTransaction } from "../config/database";
import { env } from "../config/env";
import { Rol } from "../modules/user/user.types";

const SEED_PASSWORD = "Tickets2026";

const USERS: { nombre: string; email: string; rol: Rol }[] = [
  { nombre: "Admin Tickets", email: "admin@tickets.io", rol: "admin" },
  { nombre: "Marcos Organizador", email: "organizer@tickets.io", rol: "organizer" },
  { nombre: "Lucía Compradora", email: "lucia@tickets.io", rol: "user" },
  { nombre: "Tomás Comprador", email: "tomas@tickets.io", rol: "user" },
];

/** Fecha futura: dentro de `days` días a las `hour` horas (hora de Corrientes, UTC-3). */
function futureDate(days: number, hour: number): Date {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  date.setUTCHours(hour + 3, 0, 0, 0);
  return date;
}

const EVENTS = [
  {
    titulo: "Noche de Chamamé",
    descripcion: "Los mejores referentes del chamamé en una sola noche.",
    fecha: futureDate(10, 21),
    nombreLugar: "Teatro Vera",
    ciudad: "Corrientes",
    coordenadas: [-58.8306, -27.4698],
    esLocal: true,
    precio: "12000.00",
    stock: 200,
  },
  {
    titulo: "Festival Rock del Litoral",
    descripcion: "Bandas del litoral en el anfiteatro.",
    fecha: futureDate(25, 20),
    nombreLugar: "Anfiteatro Cocomarola",
    ciudad: "Corrientes",
    coordenadas: [-58.8197, -27.4833],
    esLocal: true,
    precio: "18000.00",
    stock: 500,
  },
  {
    titulo: "Gira Nacional de Stand Up",
    descripcion: "Función única en Buenos Aires. Alojamiento y transporte por cuenta del asistente.",
    fecha: futureDate(40, 21),
    nombreLugar: "Teatro Gran Rex",
    ciudad: "Buenos Aires",
    coordenadas: [-58.3816, -34.6037],
    esLocal: false,
    precio: "25000.00",
    stock: 100,
  },
  {
    // Pocas entradas a propósito: sirve para probar el control de stock.
    titulo: "Concierto Íntimo (cupo reducido)",
    descripcion: "Solo 5 entradas: ideal para probar el control de stock.",
    fecha: futureDate(15, 22),
    nombreLugar: "Salón Dorado",
    ciudad: "Corrientes",
    coordenadas: [-58.8341, -27.4712],
    esLocal: true,
    precio: "9000.00",
    stock: 5,
  },
];

/**
 * Carga los datos de ejemplo SIN borrar nada: los usuarios se insertan si su email no existe
 * y los eventos si no hay otro con el mismo título. Se puede ejecutar varias veces.
 */
export async function seed(pool: Pool, saltRounds = env.saltRounds) {
  const password = await bcrypt.hash(SEED_PASSWORD, saltRounds);

  return withTransaction(pool, async (db) => {
    let users = 0;
    for (const u of USERS) {
      const r = await db.query(
        `INSERT INTO users (nombre, email, password, rol) VALUES ($1, $2, $3, $4) ON CONFLICT (email) DO NOTHING`,
        [u.nombre, u.email, password, u.rol],
      );
      users += r.rowCount ?? 0;
    }

    let events = 0;
    for (const e of EVENTS) {
      const r = await db.query(
        `INSERT INTO events (titulo, descripcion, fecha, nombre_lugar, ciudad, longitud, latitud, es_local, precio, stock_disponible)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
         WHERE NOT EXISTS (SELECT 1 FROM events WHERE titulo = $1)`,
        [e.titulo, e.descripcion, e.fecha, e.nombreLugar, e.ciudad, e.coordenadas[0], e.coordenadas[1], e.esLocal, e.precio, e.stock],
      );
      events += r.rowCount ?? 0;
    }
    return { users, events };
  });
}

if (require.main === module) {
  const pool = createPool(env.databaseUrl, 1);
  seed(pool)
    .then(({ users, events }) => {
      console.log(`\nInsertados: ${users} usuarios y ${events} eventos (los que ya existían no se tocaron).`);
      console.log(`\nUsuarios de ejemplo (contraseña de todos: ${SEED_PASSWORD})`);
      console.table(USERS.map(({ nombre, email, rol }) => ({ nombre, email, rol })));
    })
    .catch((error) => {
      console.error("No se pudo ejecutar el seeder (¿ejecutaste npm run db:migrate?):", error);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
