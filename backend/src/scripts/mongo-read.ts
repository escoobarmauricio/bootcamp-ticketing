import { ClientSession, MongoClient } from "mongodb";
import { MongoData } from "./mongo-import";

export interface MongoReadResult {
  data: MongoData;
  /** true si las cuatro colecciones se leyeron de una misma instantánea (snapshot). */
  snapshot: boolean;
}

export const NO_SNAPSHOT_MESSAGE =
  "Este MongoDB no permite lecturas de instantánea (es un servidor standalone, la instalación local típica). " +
  "Si la API vieja sigue recibiendo reservas o pagos durante la copia, los datos podrían quedar descoordinados. " +
  "Detené la API vieja (y cualquier otro proceso que escriba en MongoDB) y volvé a ejecutar con --api-detenida.";

/**
 * Lee users, events, bookings y tickets SOLO con find() (no modifica nada).
 *
 * - Replica set o clúster (Atlas siempre lo es): usa una sesión `snapshot`, así las cuatro
 *   colecciones se leen tal como estaban en un mismo instante, aunque entren compras en paralelo.
 * - Standalone: no hay instantáneas; solo se permite con `allowWithoutSnapshot`, que significa
 *   "confirmo que nadie está escribiendo en MongoDB" (API vieja detenida).
 */
export async function readMongo(uri: string, allowWithoutSnapshot: boolean): Promise<MongoReadResult> {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  let session: ClientSession | undefined;
  try {
    const db = client.db(); // la base indicada al final de MONGO_URI
    const hello = await db.command({ hello: 1 });
    const supportsSnapshot = Boolean(hello.setName) || hello.msg === "isdbgrid";
    if (!supportsSnapshot && !allowWithoutSnapshot) throw new Error(NO_SNAPSHOT_MESSAGE);

    session = supportsSnapshot ? client.startSession({ snapshot: true }) : undefined;
    // En secuencia: una sesión no admite operaciones en paralelo. Todas usan la misma instantánea.
    const read = (name: string) =>
      db.collection(name).find({}, { session }).toArray() as Promise<MongoData["users"]>;
    const users = await read("users");
    const events = await read("events");
    const bookings = await read("bookings");
    const tickets = await read("tickets");
    return { data: { users, events, bookings, tickets }, snapshot: supportsSnapshot };
  } finally {
    await session?.endSession();
    await client.close();
  }
}
