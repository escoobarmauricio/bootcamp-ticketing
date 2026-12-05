# Frontend — Ticketera

Interfaz web de la plataforma de entradas: cartelera, detalle con mapa, reserva y pago, tickets con QR y panel para organizadores y administradores.

**Stack:** Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS 4 · Leaflet + OpenStreetMap (mapas) · qrcode.react (QR) · @yudiel/react-qr-scanner (escáner). Todo gratuito y sin claves de API.

## Cómo levantarlo

Necesitás Node.js **20.9 o superior** y el **backend corriendo con PostgreSQL** (ver [`../backend/README.md`](../backend/README.md) y [`../docs/POSTGRES.md`](../docs/POSTGRES.md)).

```powershell
cd frontend
npm ci
Copy-Item .env.example .env.local   # solo la primera vez
npm run dev                         # http://localhost:3001
```

| Puerto | Qué corre |
|---|---|
| `3000` | API (backend) |
| `3001` | Este frontend |

Cuentas de prueba (después de `npm run seed` en el backend), contraseña `Tickets2026`:
`lucia@tickets.io` (comprador), `organizer@tickets.io` (organizador), `admin@tickets.io` (admin).

## Scripts

| Comando | Para qué |
|---|---|
| `npm run dev` | Desarrollo con recarga automática |
| `npm run build` | Compila para producción (también detecta errores) |
| `npm run start` | Sirve lo compilado |
| `npm run lint` | Revisa el código con ESLint |
| `npm run typecheck` | Revisa los tipos de TypeScript |

Registro y reserva incluyen Turnstile. Configurar `NEXT_PUBLIC_TURNSTILE_SITE_KEY` y `API_PROXY_SECRET` en `.env.local`; el secreto debe coincidir con el backend. Las claves de prueba incluidas no detectan bots. Para claves reales, IP del cliente y producción: [`../docs/ANTIBOTS.md`](../docs/ANTIBOTS.md).

El checkout admite Mercado Pago con cuentas de prueba. La vuelta desde el proveedor muestra el estado consultado en la API; el webhook confirma la compra y habilita el QR. El administrador puede ver pagos que requieren intervención en `/panel/pagos`. Configuración exclusivamente en el backend: [`../docs/PAGOS.md`](../docs/PAGOS.md).

## Verificación de la integración (5/12/2026)

- Backend: `npm run typecheck`, `npm run build` y las 59 pruebas de `npm test` aprobadas.
- Frontend: `npm run lint`, `npm run typecheck` y `npm run build` aprobados.
- Recorrido automatizado temporal en Edge sobre la versión compilada y una API con PostgreSQL de prueba: cartelera y filtros, login/registro, cookies `httpOnly`, permisos, reserva, vencimiento, precio reservado con centavos, pago, ticket QR, validación manual y rechazo del segundo ingreso, creación de eventos con mapa, cambio de roles y vista móvil. Las 15 comprobaciones pasaron sin errores de JavaScript.
- Pagos: 11 comprobaciones adicionales en Edge con PostgreSQL temporal y respuestas controladas del proveedor: redirección, retorno no confiable, actualización automática, rechazo, aprobación, duplicados, revisión administrativa y reembolso con QR cancelado. Sin errores de JavaScript.
- El 5/12/2026 se completó además una compra con cuentas y tarjeta de prueba reales del proveedor: aprobación, webhook automático, retorno y ticket QR válido en la copia local. Sin dinero real. La cámara física y el despliegue público quedan pendientes de verificación.

## Cómo está armado

**El navegador nunca llama directo a la API.** Las páginas son *Server Components* que piden los datos desde el servidor de Next, y los formularios usan *Server Actions*. Por eso:

- No hace falta configurar CORS en el backend.
- El JWT se guarda en una cookie `httpOnly`: el JavaScript de la página no puede leerlo.

```
Navegador ──► Next.js (3001) ──► API Express (3000) ──► PostgreSQL
               páginas + actions     lib/api.ts
```

```
src/
├── app/                      Rutas: cada carpeta es una URL
│   ├── layout.tsx            Estructura común (barra superior + pie)
│   ├── page.tsx              /                 Cartelera con filtros
│   ├── eventos/[id]/         /eventos/:id      Detalle, mapa, reservar
│   ├── login/ · registro/    Ingreso y registro
│   ├── reservas/[id]/        /reservas/:id     Checkout con cuenta regresiva
│   ├── mis-tickets/          Lista de entradas y detalle con QR
│   ├── panel/                Organizer/admin: crear evento, validar QR, usuarios
│   ├── salir/route.ts        Cierra la sesión vencida
│   ├── not-found.tsx · error.tsx   Pantallas de 404 y error
│   └── globals.css           Colores y tipografías (tokens de Tailwind)
├── actions/                  Server Actions: login, reservar, pagar, crear evento…
├── components/               Piezas de interfaz, agrupadas por tema
│   └── ui/                   Botones, campos, avisos reutilizables
├── lib/
│   ├── api.ts                Cliente HTTP hacia el backend (único lugar con fetch)
│   ├── data.ts               Lecturas que usan las páginas
│   ├── session.ts            Cookies de sesión
│   ├── types.ts              Tipos de los datos de la API
│   └── format.ts · config.ts Formato de precios/fechas y constantes
└── proxy.ts                  Manda al login si se entra a una ruta privada sin sesión
```

## Cosas a tener en cuenta (Next 16)

- `API_URL` se configura en `.env.local` y solo la usa el servidor de Next.js. El valor local es `http://localhost:3000/api`; si la API está en otro servidor, reemplazalo y reiniciá Next.js.
- Los ids UUID y el orden de coordenadas `[longitud, latitud]` se toman tal como los entrega la API. El checkout usa `reserva.precioUnitario`, guardado por PostgreSQL al reservar, y los importes admiten centavos.
- `npm run typecheck` genera primero los tipos de rutas: funciona también después de una instalación limpia, antes del primer `dev` o `build`.
- La compilación descarga las fuentes de Google con `next/font`: necesita acceso a internet. Los mapas usan teselas de OpenStreetMap y la cámara requiere `localhost` o HTTPS.

- **Cache Components está activado.** Todo lo que lee cookies, la URL (`params`, `searchParams`) o la API va dentro de un `<Suspense>` con un esqueleto de carga. Si te olvidás, `next dev` muestra un aviso en pantalla con la solución.
- **`middleware.ts` ahora se llama `proxy.ts`.**
- La documentación de la versión instalada está en `node_modules/next/dist/docs/`. Conviene consultarla antes que tutoriales viejos.
- Para agregar una página: creá `src/app/<ruta>/page.tsx`. Para leer datos, agregá una función en `lib/data.ts`. Para una acción (POST/PATCH), agregá una función en `actions/`.
