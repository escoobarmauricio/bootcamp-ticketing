# Bootcamp Ticketing

Proyecto final grupal del bootcamp: plataforma para **vender y reservar entradas de eventos** , con reservas temporales y control estricto de stock.

| Parte | Tecnología | Estado |
|---|---|---|
| Backend (`/backend`) | Node.js, TypeScript, Express 5, PostgreSQL (`pg`, migraciones SQL), JWT, bcrypt, Zod | Base funcionando |
| Frontend (`/frontend`) | Next.js 16, React 19, TypeScript, Tailwind CSS 4, Leaflet y QR | Integrado |

> **Resumen de avances, decisiones a discutir y tareas pendientes:** [`docs/PROGRESO.md`](docs/PROGRESO.md)

## Empezar en 5 pasos

1. **Clona el repositorio** y entra al backend:
   ```bash
   git clone https://github.com/escoobarmauricio/bootcamp-ticketing.git
   cd bootcamp-ticketing/backend
   npm install
   ```
2. **Ten PostgreSQL 13+ y una base vacía** (por ejemplo `tickets`). Sigue [`docs/POSTGRES.md`](docs/POSTGRES.md). Cada persona usa su propia base.
3. **Crea tu `.env`**: `cp .env.example .env` (en PowerShell: `Copy-Item .env.example .env`) y completa `DATABASE_URL` y `JWT_SECRET`. Ejemplo local: `DATABASE_URL=postgres://postgres:TU_CLAVE@127.0.0.1:5432/tickets`.
4. **Crea las tablas y carga datos de ejemplo**: `npm run db:migrate` y luego `npm run seed` (ninguno borra datos; se pueden repetir).
5. **Arranca la API**: `npm run dev` → `http://localhost:3000/api/health`.

Pruebas automáticas: `npm test` (levanta un PostgreSQL temporal propio; no toca tu base). ¿Venían de la versión con MongoDB? Para copiar esos datos: [`docs/MIGRAR-DESDE-MONGO.md`](docs/MIGRAR-DESDE-MONGO.md).

Para probar los endpoints usa `backend/requests.http` (extensión *REST Client* de VS Code). La documentación de la API está en [`backend/README.md`](backend/README.md).

## Abrir la aplicación web

Con la API funcionando, abre otra terminal desde la raíz del repositorio:

```powershell
cd frontend
npm ci
Copy-Item .env.example .env.local   # solo la primera vez
npm run dev
```

Abre **http://localhost:3001**. El frontend usa `API_URL=http://localhost:3000/api` para comunicarse con Express desde el servidor de Next.js. PostgreSQL sigue siendo la base de datos; no hace falta MongoDB ni configurar CORS para este frontend.

Después del seed, puedes ingresar con `lucia@tickets.io` (comprador), `organizer@tickets.io` (organizador) o `admin@tickets.io` (administrador), todos con contraseña `Tickets2026`.

Incluye cartelera con filtros, mapas, registro e ingreso, reserva con cuenta regresiva, pago simulado, tickets QR y panel de eventos, validación y usuarios. El checkout respeta el precio guardado al reservar y muestra los centavos. Guía y comandos de verificación: [`frontend/README.md`](frontend/README.md).

Frontend desarrollado por **Tomás Acosta**, incorporado desde [`tony9928-creator/Ticketing-app`](https://github.com/tony9928-creator/Ticketing-app/commit/08aab8c36fe9dd6b402f5cc3db6bcbc1f0614671), conservando la autoría del commit y adaptándolo a la API PostgreSQL del equipo.

## Protección contra bots

Turnstile verifica registro y reservas desde Express. Hay límites de intentos para registro, login y reservas, y un máximo de **3 reservas pendientes por usuario**, protegido frente a solicitudes simultáneas. Los controles se guardan en PostgreSQL.

Los `.env.example` usan claves de prueba para localhost: **no detectan bots reales**. En una instalación existente, agregar las variables nuevas y ejecutar `npm run db:migrate`. Para activar claves reales y configurar el alojamiento: [`docs/ANTIBOTS.md`](docs/ANTIBOTS.md). La API rechaza la configuración de prueba en producción.

## Pagos de prueba

El proyecto incluye Checkout Pro de Mercado Pago y confirmación por webhook firmado. Se activa únicamente con un vendedor de prueba; por defecto sigue disponible el pago simulado. Configuración, prueba desde localhost y casos que requieren revisión: [`docs/PAGOS.md`](docs/PAGOS.md).

## Trabajo en equipo

### Reglas básicas
- **No se trabaja directo en `main`.** Cada tarea va en su propia rama y entra por Pull Request.
- **Cada persona usa su propia base de datos** (la de su PC, o `tickets_tunombre` si usan un PostgreSQL compartido en la nube), así las pruebas manuales de uno no afectan a otro.
- **Nunca se sube el `.env`** (ya está en `.gitignore`). Las credenciales se comparten por un canal privado del equipo, jamás por el repositorio.
- Código en inglés donde ya lo está (nombres de archivos y clases) y mensajes de la API en español. Los campos de datos siguen el diseño del equipo (`titulo`, `fecha`, `id_usuario`…).

### Flujo para cada tarea
```bash
git checkout main
git pull                                # trae lo último del equipo
git checkout -b feature/nombre-corto    # ej: feature/editar-eventos
# ... programa, prueba con requests.http ...
npm run typecheck                       # debe terminar sin errores
npm test                                # pruebas automáticas
git add .
git commit -m "Agrega edición de eventos"
git push -u origin feature/nombre-corto
```
Después, en GitHub: **Compare & pull request** → describe qué cambió y cómo probarlo → pide revisión a un compañero → cuando lo aprueban, **Merge**. Si hay conflictos, `git pull origin main` en tu rama y resuélvelos antes de mergear.

### Para no pisarse
El backend está dividido en módulos (`backend/src/modules/{auth,user,event,booking,ticket}`). Conviene que cada persona tome un módulo o una tarea distinta. Si necesitas tocar algo compartido (`middlewares`, `config`, `app.ts`), avisa al equipo.

### Estructura
```
bootcamp-ticketing/
├── README.md
├── docs/
│   ├── POSTGRES.md            # instalar y configurar PostgreSQL
│   ├── MIGRAR-DESDE-MONGO.md  # copiar los datos de la versión anterior (MongoDB)
│   └── PROGRESO.md     # qué está hecho, decisiones a discutir y qué falta
├── frontend/           # aplicación web (ver frontend/README.md)
└── backend/
    ├── README.md       # documentación de la API y de las reglas de negocio
    ├── requests.http   # pruebas manuales de todos los endpoints
    ├── migrations/     # esquema de la base en archivos .sql numerados
    ├── tests/          # pruebas automáticas (npm test)
    └── src/            # app.ts, server.ts, config, db, jobs, middlewares, modules, scripts, seeds
```
