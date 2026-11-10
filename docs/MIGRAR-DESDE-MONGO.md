# Copiar los datos de MongoDB a PostgreSQL

Si ya tenían datos en la versión anterior (MongoDB), el script `npm run migrate:mongo` los copia a PostgreSQL.

**Es seguro para la base original:** de MongoDB solo **lee** (`find`); no modifica ni borra nada.
En PostgreSQL escribe todo **en una sola transacción**: si algún dato no cumple las reglas, no se importa nada.

## Antes de empezar: congelá las escrituras

El script copia una **foto** de MongoDB. Todo lo que se reserve o pague en la API vieja *después* de esa foto no llega a PostgreSQL. Por eso, para el cambio definitivo:

1. **Detené la API vieja** (y cualquier otro proceso que escriba en esa base) durante la migración.
2. Migrá.
3. Arrancá la API nueva apuntando a PostgreSQL.

Además, el script garantiza que la foto sea **coherente** (que el stock de un evento coincida con sus reservas):

| Tipo de MongoDB | Cómo lee el script |
|---|---|
| Replica set o clúster (**Atlas siempre lo es**) | Usa una sesión *snapshot*: las cuatro colecciones se leen tal como estaban en un mismo instante, aunque entren compras en paralelo. |
| **Standalone** (MongoDB instalado en la PC, lo típico en local) | No existen lecturas de instantánea. El script **se niega a importar** salvo que confirmes que nadie está escribiendo, con `--api-detenida`. |

## Pasos

1. Crea una base PostgreSQL **nueva y vacía** (por ejemplo `tickets`) y aplica el esquema:
   ```powershell
   npm run db:migrate
   ```
   No ejecutes `npm run seed` en esa base: el script exige que las tablas estén vacías para no mezclar datos.
2. En el `.env` define las dos conexiones:
   ```
   DATABASE_URL=postgres://postgres:TU_CLAVE@127.0.0.1:5432/tickets   # destino
   MONGO_URI=mongodb://127.0.0.1:27017/tickets                        # origen (con el nombre de la base)
   ```
3. Prueba sin escribir nada:
   ```powershell
   npm run migrate:mongo -- --dry-run
   ```
   Muestra cuántos documentos leyó, si la lectura fue de una instantánea y los avisos (documentos que se omitirían).
4. Detené la API vieja e importa:
   ```powershell
   npm run migrate:mongo                     # Atlas / replica set
   npm run migrate:mongo -- --api-detenida   # MongoDB standalone (con la API vieja detenida)
   ```

## Qué hace con cada dato

| MongoDB | PostgreSQL |
|---|---|
| `_id` (ObjectId de 24 hex) | `id` UUID **determinístico**: `00000000-` + los 24 caracteres. Ej.: `6650f1a2b3c4d5e6f7a8b9c0` → `00000000-6650-f1a2-b3c4-d5e6f7a8b9c0`. Las relaciones (`id_usuario`, `id_evento`, `id_reserva`) se convierten igual, así que se mantienen. |
| `password` | Se copia el hash bcrypt tal cual: cada persona entra con su contraseña de siempre. |
| `email` | En minúsculas. Si dos usuarios quedan con el mismo email, se importa el primero y se avisa. |
| `ubicacion.coordenadas` | Columnas `longitud` y `latitud`. |
| `precio`, `montoPagado` | `NUMERIC` con 2 decimales. |
| Reserva | `precio_unitario` (no existía en Mongo): `montoPagado ÷ cantidad` si tiene ticket; si no, el precio actual del evento. |
| `createdAt` faltante | Se toma la fecha que lleva codificada el ObjectId. |

Las reservas o tickets **huérfanos** (cuyo usuario, evento o reserva no existe, por ejemplo un usuario descartado por email repetido) se omiten y se informan como aviso.

**Stock:** `stockDisponible` se copia tal cual y las reservas `PENDING` importadas siguen reteniendo su stock (el job las vencerá normalmente). Cuando se **omite** una reserva:

- `PENDING`: sus entradas **se devuelven al stock** del evento al importar (si no, quedarían bloqueadas para siempre, porque ya no existe la reserva que el job vencería).
- `COMPLETED`: sus entradas se vendieron, así que **siguen descontadas**; el aviso pide revisarla a mano.
- `EXPIRED`: su stock ya se había devuelto en MongoDB; no hay nada que ajustar.

## Después de migrar

- Los **tokens JWT** emitidos con la versión MongoDB dejan de valer (su id no es un UUID): hay que volver a iniciar sesión.
- Si el frontend guardaba ids viejos (por ejemplo en favoritos o en la URL), cada id nuevo es `00000000-` + el id anterior con guiones.
