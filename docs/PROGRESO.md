# Estado del proyecto

_Última actualización: 4 de diciembre de 2026 (integración del frontend de Tomás)_

## En pocas palabras

El **backend ya funciona de punta a punta**: se pueden registrar usuarios, crear eventos, reservar entradas (bloqueando el stock 5 minutos), pagar (simulado) y recibir un ticket con código QR, que además se puede validar en la puerta del evento. Quedó probado con 24 pruebas automáticas, incluyendo compras simultáneas.

El frontend de Tomás está integrado en `frontend/`: Next.js con React, cartelera con filtros y mapas, registro/login, reservas con cuenta regresiva, pago simulado, tickets QR y panel para eventos, validación y usuarios. Se conecta a la API actual con PostgreSQL. Para abrirlo, ver el [README](../README.md#abrir-la-aplicación-web).

Protección contra abuso: Turnstile en registro y reservas, límites persistentes de intentos y máximo de 3 reservas pendientes por usuario. Localhost usa claves oficiales de prueba; la protección real del CAPTCHA requiere configurar las claves del equipo antes de publicar. Ver [ANTIBOTS.md](ANTIBOTS.md).

## Qué hay hecho

| Módulo | Qué permite |
|---|---|
| **Auth** | Registrarse (siempre como `user`) e iniciar sesión. Contraseñas con bcrypt y sesión con JWT. |
| **Usuarios** | Ver mi perfil; el admin lista usuarios y cambia roles (`user`, `admin`, `organizer`). |
| **Eventos** | Cartelera pública con filtros (`ciudad`, `titulo`, `esLocal`) y detalle. Solo `admin` y `organizer` crean eventos. Incluye ubicación con coordenadas para el mapa y `esLocal` para mostrar "Alojamiento y Transporte". |
| **Reservas** | Al reservar se **descuenta el stock** y se bloquea por 5 minutos. Si no se paga, la reserva **expira y el stock se repone** (una sola vez). |
| **Tickets** | Al pagar se emite el ticket con `codigoQR` único. `admin`/`organizer` pueden **validar** el QR en la puerta: cada código entra una sola vez. |

Extras: seed con datos de ejemplo, `requests.http` con todo el flujo, manejo de errores con formato único y logger de peticiones.

## Cómo está cuidado el stock (lo más delicado)

- El descuento de stock es **un único `UPDATE` condicional** en PostgreSQL, dentro de la misma transacción que crea la reserva: aunque 20 personas compren a la vez las últimas 5 entradas, ganan exactamente 5 y el stock nunca queda negativo.
- Pagar es también atómico: dos pagos simultáneos de la misma reserva emiten **un solo ticket**.
- Un job revisa cada 30 s las reservas vencidas y repone su stock; además se libera el stock vencido antes de cada reserva nueva.

## Decisiones para discutir en equipo

Estas decisiones las tomó una sola persona para avanzar rápido. **Conviene que el equipo las revise y las confirme o cambie**, idealmente antes de repartir tareas grandes (cuanto más código se escribe, más cuesta cambiar).

### 1. ¿Backend en TypeScript o en JavaScript?

**Qué pasó:** el servidor inicial del repo estaba en JavaScript. El PR #1 lo reemplazó por un backend en **TypeScript** y ya está en `main`. Se hizo como propuesta; **no es definitivo**.

| | TypeScript (estado actual) | JavaScript |
|---|---|---|
| A favor | Detecta errores antes de ejecutar (`npm run typecheck`), autocompletado muy útil, el código actual ya está escrito y probado así. | Más simple de aprender y leer; sin compilación ni archivos de tipos. |
| En contra | Curva de aprendizaje si no se conoce; un paso extra (`tsx`/`tsc`) y más sintaxis. | Habría que **convertir unos 50 archivos** (estimado: medio día de trabajo de una persona) y se pierden los chequeos de tipos. |

**Cómo decidir:** una charla corta en la que cada integrante diga si puede leer y escribir TypeScript con comodidad. Si la mayoría no, conviene evaluar volver a JavaScript **ahora**, antes de que se sumen más ramas. Si se elige JavaScript, una persona hace la conversión en su propia rama y el resto espera ese merge para empezar sus tareas.

### 2. ¿Dónde corre la base de datos en desarrollo?

**Decidido:** se migró de MongoDB a **PostgreSQL**. Propuesta: PostgreSQL **en la PC de cada integrante** (ver [`POSTGRES.md`](POSTGRES.md)); un PostgreSQL en la nube (Neon, Supabase…) para una base compartida o para publicar la API.

### 3. Pago simulado o real
Hoy `POST /api/bookings/:id/pay` simula un pago aprobado. Decidir si en la entrega final se integra una pasarela real (por ejemplo Mercado Pago) o se deja simulado.

### Registro de decisiones
Cuando el equipo decida, anótenlo aquí para que quede a la vista:

| # | Decisión | Resultado | Fecha |
|---|---|---|---|
| 1 | Lenguaje del backend | _pendiente_ | |
| 2 | Base de datos en desarrollo | PostgreSQL; cada integrante usa su propia base. | 10/11/2026 |
| 3 | Pago simulado o real | _pendiente_ | |

## Qué falta (backend) — ideas para repartir

| # | Tarea | Detalle |
|---|---|---|
| 1 | **CORS (solo si se agrega un cliente directo)** | El frontend actual llama a Express desde el servidor de Next.js y no necesita CORS. Evaluarlo si se agregan llamadas desde otro origen en el navegador. |
| 2 | Editar y eliminar eventos | `PATCH`/`DELETE /events/:id`. Definir si un `organizer` solo toca los suyos (habría que agregar el campo `organizador` al evento). |
| 3 | Cancelar una reserva pendiente | Que el usuario libere su stock antes de los 5 minutos. |
| 4 | Listados para organizer/admin | Reservas y tickets por evento, ventas totales. |
| 5 | Imagen del QR (opcional en la API) | El frontend ya dibuja el QR con `qrcode.react`. Un endpoint de imagen solo hace falta para otros clientes. |
| 6 | Pago real | Reemplazar el pago simulado por Mercado Pago (si el equipo lo decide). |
| 7 | ~~Tests automáticos~~ | Hecho: `npm test` (node:test + PostgreSQL temporal) cubre stock, pagos, expiración, QR, concurrencia y rollbacks. |
| 8 | Documentación interactiva | Swagger/OpenAPI en `/api/docs`. |
| 9 | Mejoras | Paginación en `/events`, `helmet` y límite de peticiones. |
| 10 | Despliegue | Publicar la API (Render, Railway…) y conectarla a una base de producción. |

Sugerencia de reparto: una persona por tarea, cada una en su rama (ver el flujo en el [README](../README.md#trabajo-en-equipo)). Las tareas 2, 3 y 4 tocan módulos distintos, así que casi no generan conflictos.

## Cómo probar lo que ya existe

1. Sigue "Empezar en 5 pasos" del [README](../README.md) (con PostgreSQL, ver [`POSTGRES.md`](POSTGRES.md)).
2. Abre `backend/requests.http` y ejecuta en orden: logins → eventos → reserva → pago → ticket → validar QR.
3. Usuarios del seed (contraseña de todos: `Tickets2026`): `admin@tickets.io`, `organizer@tickets.io`, `lucia@tickets.io`, `tomas@tickets.io`.

## Decisiones técnicas que conviene que el equipo conozca

- **Lenguaje:** el backend está en TypeScript; es una decisión abierta (ver [Decisiones para discutir en equipo](#decisiones-para-discutir-en-equipo)).
- Los datos de ejemplo se crean con fechas relativas a "hoy", así que los eventos siempre quedan a futuro.
- El pago es simulado: `POST /api/bookings/:id/pay` representa un pago aprobado.
- Las operaciones de varios pasos (stock + reserva, pago + ticket, expiración + devolución de stock) son transacciones de PostgreSQL: se guardan juntas o no se guarda ninguna.
- Los ids son UUID. Los datos de la versión MongoDB se copian con `npm run migrate:mongo` (ver [`MIGRAR-DESDE-MONGO.md`](MIGRAR-DESDE-MONGO.md)).
