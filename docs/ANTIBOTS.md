# Protección contra bots

La verificación de Turnstile se pide al registrarse y al reservar. Express valida el token con Cloudflare antes de crear usuarios o descontar stock. En modo `live` también comprueba el dominio y la acción (`register` o `booking`). Un token se reclama de forma atómica en PostgreSQL para impedir reutilizaciones simultáneas.

El login, el registro y las reservas tienen límites persistentes en PostgreSQL. Reiniciar la API o levantar otra instancia no los reinicia. Las claves se guardan como hashes; los tokens completos no se almacenan.

| Operación | Límite |
|---|---|
| Registro | 10 intentos por IP cada hora |
| Login | 60 intentos por IP y 10 por cuenta cada 15 minutos |
| Reserva | 60 intentos por IP y 20 por usuario cada minuto |
| Reservas pendientes vigentes | 3 por usuario, sumando todos los eventos |

Los límites de intentos cuentan solicitudes válidas e inválidas. Un exceso devuelve `429` y `Retry-After`. El máximo de pendientes devuelve `409`; se puede volver a reservar después de pagar o de que venza una reserva. El bloqueo de la fila del usuario evita superar el máximo con solicitudes simultáneas. `MAX_PENDING_BOOKINGS` permite ajustar ese máximo entre 1 y 10.

## Desarrollo local

Los `.env.example` incluyen las claves públicas oficiales de prueba de Cloudflare. El widget muestra “Verificación en modo de prueba”. **Estas claves no detectan bots reales**; los límites de intentos y reservas sí siguen activos.

En una copia que ya tenía `.env`, agregar los valores nuevos sin reemplazar `DATABASE_URL` ni `JWT_SECRET`:

```dotenv
# backend/.env
TURNSTILE_MODE=test
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
TURNSTILE_HOSTNAMES=localhost,127.0.0.1
MAX_PENDING_BOOKINGS=3
API_PROXY_SECRET=desarrollo-local-cambiar-antes-de-publicar
```

```dotenv
# frontend/.env.local
NEXT_PUBLIC_TURNSTILE_SITE_KEY=1x00000000000000000000AA
API_PROXY_SECRET=desarrollo-local-cambiar-antes-de-publicar
TRUSTED_CLIENT_IP_HEADER=
```

Aplicar `npm run db:migrate` en `backend/` y reiniciar ambos servidores. El `API_PROXY_SECRET` debe coincidir en los dos archivos. En `requests.http`, `XXXX.DUMMY.TOKEN.XXXX` permite probar registro y reservas en modo de prueba. El backend consulta Siteverify también en este modo y requiere conexión a internet.

## Activar la protección real

1. Crear una cuenta en Cloudflare y un widget de Turnstile en modo **Managed**. Autorizar el dominio donde se publicará el frontend. Cloudflare recomienda separar las claves de producción de localhost.
2. Colocar la **site key pública** en `NEXT_PUBLIC_TURNSTILE_SITE_KEY` del frontend. Colocar la **secret key** solo en `TURNSTILE_SECRET_KEY` del backend.
3. Cambiar el backend a `TURNSTILE_MODE=live` y definir `TURNSTILE_HOSTNAMES` con los dominios autorizados, separados por comas y sin protocolo ni puerto.
4. Generar un secreto propio y guardarlo como `API_PROXY_SECRET` en ambos servidores:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

5. En el frontend, configurar `TRUSTED_CLIENT_IP_HEADER` con la cabecera de IP que el proveedor de alojamiento **sobrescribe con un valor confiable**. No habilitarla con una cabecera que el visitante pueda controlar. Consultar la documentación del alojamiento antes de elegirla.
6. Usar `NODE_ENV=production` en la API y reconstruir el frontend después de cambiar su clave pública.

Next.js envía la IP mediante `X-Ticketing-Client-IP`, acompañada de `X-Api-Proxy-Secret`. Express solo acepta esa IP si el secreto coincide; las solicitudes directas usan la dirección de su conexión. No se confía automáticamente en `X-Forwarded-For`. Esto evita agrupar a todos los compradores bajo la IP del servidor de Next.js o permitir que cualquiera falsifique su dirección.

La API rechaza el modo de prueba y el secreto de desarrollo cuando `NODE_ENV=production`. Las solicitudes fallan si Cloudflare no responde; nunca se omite la verificación por un error de red. La clave secreta y el secreto del proxy no deben usar el prefijo `NEXT_PUBLIC_`.

## Comprobaciones

- `backend`: `npm run typecheck`, `npm run build` y `npm test`.
- `frontend`: `npm run lint`, `npm run typecheck` y `npm run build`.
- Prueba manual: registrar una cuenta, reservar y pagar; enviar una reserva sin token desde REST Client debe fallar sin descontar stock.
- Las pruebas automáticas del backend simulan Siteverify, sin depender de internet. Cubren dominio/acción, falta de token, errores del proveedor, reutilización simultánea, falsificación de IP, límites compartidos entre instancias y reservas concurrentes.

Turnstile y estos límites reducen el abuso; no garantizan detener todas las redes de bots ni sustituyen los controles de compra que puedan añadirse al publicar.

Fuentes: [validación en el servidor](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/), [claves oficiales de prueba](https://developers.cloudflare.com/turnstile/troubleshooting/testing/), [widget](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/).
