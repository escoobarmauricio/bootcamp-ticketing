# Ticket API

API REST para la venta de entradas de eventos (estilo Ticketmaster) con **reservas temporales** y **control estricto de stock**.
Node.js + TypeScript + Express 5 + PostgreSQL (`pg`, migraciones SQL).

## Instalación

Requisitos: Node.js 20+ y PostgreSQL 13+ con una base vacía (ver `docs/POSTGRES.md` en la raíz del repo).

```bash
cd backend
npm install
cp .env.example .env      # Windows PowerShell: Copy-Item .env.example .env
npm run db:migrate        # crea/actualiza las tablas (solo aplica migraciones nuevas)
npm run seed              # datos de ejemplo; no borra nada y se puede repetir
npm run dev               # http://localhost:3000/api
```

| Variable | Obligatoria | Descripción |
|---|---|---|
| `DATABASE_URL` | Sí | Conexión a PostgreSQL. Local: `postgres://postgres:CLAVE@127.0.0.1:5432/tickets`. En la nube suele llevar `?sslmode=require` |
| `DB_POOL_MAX` | No | Conexiones máximas del pool (por defecto `10`) |
| `JWT_SECRET` | Sí | Secreto para firmar los tokens |
| `PORT` | No | Puerto (por defecto `3000`) |
| `JWT_EXPIRES_IN` | No | Duración del token (por defecto `1d`) |
| `BCRYPT_SALT_ROUNDS` | No | Costo del hash (por defecto `10`) |
| `BOOKING_HOLD_MINUTES` | No | Minutos que una reserva bloquea el stock (por defecto `5`) |
| `EXPIRATION_SWEEP_SECONDS` | No | Cada cuánto se buscan reservas vencidas (por defecto `30`) |
| `MONGO_URI` | No | Solo para `npm run migrate:mongo` (copiar datos de la versión MongoDB) |
| `TEST_DATABASE_URL` | No | Base para `npm test`; su nombre debe contener `test`. Si falta, se usa un PostgreSQL temporal |
| `TURNSTILE_MODE` | Sí | `test` para localhost, `live` con claves reales al publicar |
| `TURNSTILE_SECRET_KEY` | Sí | Clave secreta de Cloudflare; solo en el backend |
| `TURNSTILE_HOSTNAMES` | En live | Dominios autorizados, separados por comas y sin protocolo |
| `API_PROXY_SECRET` | Sí | Secreto compartido con Next.js; mínimo 32 caracteres |
| `MAX_PENDING_BOOKINGS` | No | Máximo de reservas vigentes sin pagar por usuario; por defecto 3 |
| `PAYMENT_PROVIDER` | No | `simulated` por defecto; `mercadopago_test` activa Checkout Pro con cuentas de prueba |
| `MP_ACCESS_TOKEN`, `MP_TEST_SELLER_ID` | En Mercado Pago | Credencial e ID del vendedor de prueba; nunca del comprador ni del frontend |
| `MP_WEBHOOK_SECRET` | En Mercado Pago | Firma secreta del panel de Webhooks |
| `MP_WEBHOOK_URL`, `MP_RETURN_BASE_URL` | En Mercado Pago | URLs públicas HTTPS de notificaciones y retorno |

Otros comandos: `npm test`, `npm run build`, `npm start`, `npm run typecheck`, `npm run migrate:mongo` (ver `docs/MIGRAR-DESDE-MONGO.md`).

Registro y reserva requieren `X-Turnstile-Token`. Un exceso de intentos devuelve `429` con `Retry-After`. La migración `002_proteccion_abuso.sql` agrega los contadores persistentes y el registro de tokens usados. Configuración y límites: [`../docs/ANTIBOTS.md`](../docs/ANTIBOTS.md).

## Modelo de datos (PostgreSQL)

El esquema está en [`migrations/001_esquema_inicial.sql`](migrations/001_esquema_inicial.sql). Los ids son **UUID**.

| Tabla | Columnas | Restricciones e índices |
|---|---|---|
| **users** | `nombre`, `email`, `password` (bcrypt), `rol`: `user` \| `admin` \| `organizer` | `email` único y en minúsculas; `rol` con CHECK |
| **events** | `titulo`, `descripcion`, `fecha`, `nombre_lugar`, `ciudad`, `longitud`, `latitud`, `es_local`, `precio` NUMERIC(12,2), `stock_disponible` | `stock_disponible >= 0` y `precio >= 0` (CHECK); coordenadas en rango; índice por `fecha` |
| **bookings** | `id_usuario` → users, `id_evento` → events, `cantidad`, `precio_unitario` NUMERIC(12,2), `estado`: `PENDING` \| `COMPLETED` \| `EXPIRED`, `expires_at` | claves foráneas; `cantidad > 0`; índices por usuario, por evento y parcial de `PENDING` por vencimiento |
| **tickets** | `id_reserva` → bookings, `codigo_qr`, `estado`: `ACTIVO` \| `USADO` \| `CANCELADO`, `monto_pagado` NUMERIC(14,2), `fecha_compra` | `id_reserva` **único** (un ticket y un QR por reserva); `codigo_qr` único |

Las respuestas JSON mantienen los nombres de siempre (`stockDisponible`, `ubicacion.coordenadas`, `codigoQR`, `montoPagado`…); los repositorios traducen de columnas a ese formato. Los importes se guardan como `NUMERIC` exacto, se calculan en SQL y se devuelven como número. Las reservas ahora incluyen además `precioUnitario`. Al crear un evento, `precio` admite como máximo 2 decimales.

## Cómo funciona el stock (transacciones)

1. **Reservar** (`POST /api/bookings`): en **una transacción** se descuenta el stock con un `UPDATE ... WHERE stock_disponible >= cantidad` y se crea la reserva guardando el **precio vigente**. PostgreSQL bloquea la fila del evento: aunque lleguen 20 compradores a la vez por 5 entradas, ganan exactamente 5. Si algo falla, se deshacen los dos pasos.
2. La reserva queda `PENDING` con `expires_at = ahora + BOOKING_HOLD_MINUTES` (reloj de la base).
3. **Pagar** (`POST /api/bookings/:id/pay`, pago simulado): en **una transacción** pasa la reserva a `COMPLETED` (solo si sigue vigente) y emite el **ticket** con su `codigoQR`. Si dos pagos llegan a la vez, uno solo gana; el índice único en `id_reserva` impide un segundo ticket. `montoPagado = precio_unitario × cantidad`, calculado en SQL.
4. **Expiración:** en **una transacción** las reservas vencidas pasan a `EXPIRED` (`FOR UPDATE SKIP LOCKED`: cada reserva la reclama un solo proceso) y se repone su stock **una sola vez**. Lo hace un job periódico y, además, se liberan las vencidas antes de cada reserva nueva. Pagar una reserva vencida responde `409`.
5. **Control de acceso** (`POST /api/tickets/validate`): consume el QR (`ACTIVO` → `USADO` con un `UPDATE` condicional). El mismo código no puede entrar dos veces.

Los repositorios reciben la conexión en el constructor. `createTransactionRunner` (en `src/db/repositories.ts`) entrega repositorios que comparten **la misma conexión y transacción**; fuera de una transacción usan el pool.

## Roles

| Acción | user | organizer | admin |
|---|---|---|---|
| Ver eventos (público) | ✅ | ✅ | ✅ |
| Crear evento | ❌ | ✅ | ✅ |
| Reservar, pagar y ver sus tickets | ✅ | ✅ | ✅ |
| Ver ticket ajeno | ❌ | ❌ | ✅ |
| Validar QR en puerta | ❌ | ✅ | ✅ |
| Listar usuarios y cambiar roles | ❌ | ❌ | ✅ |

El registro público siempre crea `user`.

## Endpoints (base `/api`)

🔒 = requiere `Authorization: Bearer <token>`

| Método | Ruta | Acceso | Descripción |
|---|---|---|---|
| GET | `/health` | Público | Estado |
| POST | `/auth/register` | Público | `nombre`, `email`, `password` → `201 { user, token }` |
| POST | `/auth/login` | Público | `email`, `password` → `200 { user, token }` |
| GET | `/users/me` | 🔒 | Perfil |
| GET | `/users` | 🔒 admin | Lista de usuarios |
| PATCH | `/users/:id/rol` | 🔒 admin | `{ "rol": "organizer" }` |
| GET | `/events` | Público | Filtros: `?ciudad=&titulo=&esLocal=` |
| GET | `/events/:id` | Público | Detalle con `stockDisponible` |
| POST | `/events` | 🔒 admin, organizer | Crea el evento (`201`) |
| POST | `/bookings` | 🔒 | `{ id_evento, cantidad }` (1–10) → `201` reserva `PENDING` |
| GET | `/bookings/me` | 🔒 | Mis reservas |
| POST | `/bookings/:id/pay` | 🔒 dueño | Pago simulado → `200 { booking, ticket }` |
| POST | `/bookings/:id/checkout` | 🔒 dueño | Checkout de Mercado Pago, o pago simulado/gratuito según configuración |
| GET | `/payments/bookings/:id` | 🔒 dueño | Estado de confirmación y referencia del pago |
| GET | `/payments/reviews` | 🔒 admin | Pagos que requieren revisión manual |
| POST | `/payments/webhooks/mercadopago` | Firma HMAC | Consulta y confirma el pago desde Mercado Pago; no usa sesión ni CAPTCHA |
| GET | `/tickets/me` | 🔒 | Mis tickets |
| GET | `/tickets/:id` | 🔒 dueño o admin | Detalle del ticket |
| POST | `/tickets/validate` | 🔒 admin, organizer | `{ codigoQR }` → ticket `USADO` |

Errores (formato único): `{ "success": false, "message": "...", "errors": [{ "field", "message" }] }`.
`400` validación · `401` sin token/credenciales · `403` sin permiso · `404` no existe · `409` conflicto (sin stock, reserva vencida o ya pagada, QR ya usado, email repetido) · `500` error interno.

## Datos de ejemplo (`npm run seed`)

Contraseña de todos: `Tickets2026`

| Email | Rol |
|---|---|
| `admin@tickets.io` | admin |
| `organizer@tickets.io` | organizer |
| `lucia@tickets.io`, `tomas@tickets.io` | user |

El seed **no borra nada**: inserta los usuarios cuyo email no existe y los eventos cuyo título no existe.

4 eventos, uno de ellos con solo 5 entradas para probar el control de stock y otro con `esLocal: false` (Buenos Aires).

## Pruebas manuales

[`requests.http`](requests.http) (extensión REST Client de VS Code) recorre todo el flujo: login → evento → reserva → pago → ticket → validación QR, más los casos de error. Ajusta `@base` al puerto de tu `.env`.

## Arquitectura

```
src/
├── app.ts / server.ts        # composición de dependencias y arranque
├── config/                   # env, pool de PostgreSQL y helper de transacciones
├── db/                       # migrador y fábrica de repositorios/transacciones
├── jobs/expiration.job.ts    # repone el stock de reservas vencidas
├── middlewares/              # auth, roles, validación (Zod), logger, errores
├── modules/{auth,user,event,booking,ticket}/
│                             # routes → controller → service → repository (SQL)
├── scripts/                  # migrate, migrate-from-mongo
└── seeds/seeder.ts
migrations/                   # 001_esquema_inicial.sql ...
tests/                        # npm test
```

Controllers manejan req/res (`try/catch` + `next(error)`); la lógica vive en los services y el acceso habitual a datos en los repositories. `PaymentService` coordina la transacción de confirmación y su registro de pagos. El SQL usa parámetros `$1, $2…`.

## Límites conocidos

- El pago es simulado por defecto. Con `PAYMENT_PROVIDER=mercadopago_test`, `/bookings/:id/pay` rechaza entradas con precio y solamente el webhook confirma el cobro. Configuración y límites: [`../docs/PAGOS.md`](../docs/PAGOS.md).
- `codigoQR` es el texto a codificar; la imagen del QR la genera el frontend.
- Los ids pasaron de ObjectId (24 hex) a UUID: los ids y tokens JWT de la versión MongoDB ya no valen (hay que volver a iniciar sesión).

## Pruebas automáticas

`npm test` levanta un **PostgreSQL temporal** (paquete `embedded-postgres`, se borra al terminar) y corre `tests/*.test.ts` con `node:test`: flujo completo, sobreventa con 20 compras simultáneas, pagos y lecturas de QR simultáneas, expiración concurrente, rollback ante fallas entre operaciones, validación de ids e importes, restricciones de la base, seed idempotente e importación desde MongoDB (incluida la devolución del stock de reservas omitidas). Para usar otra base: `TEST_DATABASE_URL` (su nombre debe contener `test`, porque se vacía).
