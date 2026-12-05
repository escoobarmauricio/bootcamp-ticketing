# Pagos y webhooks de Mercado Pago

La integración usa **Checkout Pro (Orders API), solamente con cuentas de prueba**. No hay un modo para cobrar dinero real. Sin configuración adicional, `PAYMENT_PROVIDER=simulated` conserva la demostración anterior.

## Activar las pruebas

1. Crear una aplicación de Checkout Pro con **API de Orders** en [Tus integraciones](https://www.mercadopago.com.ar/developers/panel/app). Obtener una cuenta vendedora de prueba y otra compradora de prueba, ambas argentinas.
2. Obtener el Access Token de la cuenta **vendedora de prueba** y su ID de usuario. El backend consulta `/users/me` y exige la etiqueta `test_user`; el prefijo del token por sí solo no garantiza que sea de pruebas.
3. En el entorno **Prueba**, configurar Webhooks para el evento **Order (Mercado Pago)**, copiar su firma secreta y definir una URL pública HTTPS que reciba las notificaciones.
4. Completar solamente `backend/.env`:

```dotenv
PAYMENT_PROVIDER=mercadopago_test
MP_ACCESS_TOKEN=TOKEN_DEL_VENDEDOR_DE_PRUEBA
MP_TEST_SELLER_ID=ID_DEL_VENDEDOR_DE_PRUEBA
MP_WEBHOOK_SECRET=FIRMA_SECRETA_DEL_PANEL
MP_WEBHOOK_URL=https://TU_HOST/api/payments/webhooks/mercadopago
MP_RETURN_BASE_URL=https://TU_FRONTEND
```

5. Ejecutar `npm run db:migrate` desde `backend` y reiniciar la API. No hace falta una Public Key en el frontend porque el botón redirige al `checkout_url` de Mercado Pago.
6. Reservar y pagar usando la cuenta compradora y las [tarjetas de prueba oficiales](https://www.mercadopago.com.ar/developers/es/docs/your-integrations/test/cards). Nunca usar una tarjeta personal para estas comprobaciones.

Las claves van en `.env`, nunca en GitHub ni en variables `NEXT_PUBLIC_`. Orders requiere el token `APP_USR-` del **usuario de prueba**. El backend comprueba la etiqueta `test_user`, el vendedor y el prefijo `ORDTST` de cada order; rechaza un `live_mode=true` cuando está presente.

## Probar desde localhost

Mercado Pago no puede llamar a `localhost`. Hace falta una dirección HTTPS pública estable durante la prueba.

Para desarrollo, `npm run payments:gateway` abre **127.0.0.1:3300** y permite únicamente:

- `POST /api/payments/webhooks/mercadopago`: reenvía el aviso y sus cabeceras de firma a la API local del puerto 3000. Sigue exigiendo firma válida.
- `GET /reservas/UUID`: devuelve al navegador a `http://localhost:3001/reservas/UUID?pago=retorno`.

Se puede apuntar un túnel HTTPS a ese puerto. Con este gateway, `MP_WEBHOOK_URL` usa el dominio del túnel más la ruta del webhook, y `MP_RETURN_BASE_URL` usa el dominio del túnel. Las demás rutas devuelven 404. No apunta el túnel directamente al frontend ni a toda la API.

Un túnel temporal cambia de dirección al reiniciarse: actualizar el panel y las variables, reiniciar la API y crear **una reserva nueva**. Las orders ya creadas conservan sus URLs anteriores. Al terminar, cerrar el túnel y el gateway.

## Flujo y garantías

1. Reservar descuenta stock durante 5 minutos, como antes. Crear el checkout no vuelve a descontarlo.
2. `POST /api/bookings/:id/checkout` toma precio y cantidad de la reserva, crea una referencia persistente y reutiliza la order ante solicitudes simultáneas. El POST a `/v1/orders` usa una clave de idempotencia estable.
3. Volver desde Mercado Pago **no acredita el pago**. La pantalla espera la confirmación del servidor y consulta el estado periódicamente.
4. El webhook del tópico `order` verifica HMAC SHA-256 con `x-signature`, `x-request-id` y `data.id`. Después consulta `GET /v1/orders/:id` en Mercado Pago; no confía en el estado enviado en el body del aviso.
5. Solo una order `processed` con detalle `accredited`, del vendedor de prueba configurado, en ARS, con importe total y total pagado exactos y dentro de plazo puede completar la reserva. Confirmación y emisión del ticket comparten una transacción; los reintentos no duplican el QR.
6. En modo Mercado Pago, el antiguo `/bookings/:id/pay` no confirma entradas con precio. Las gratuitas se confirman sin crear un cobro.

El checkout admite una cuota y excluye medios de pago diferidos porque no encajan con una reserva de 5 minutos. El webhook responde 200 después de guardar los cambios; los errores devuelven un estado de error para permitir el reintento del proveedor. El límite es de 300 avisos por minuto e IP, almacenado en PostgreSQL. Con el gateway local, los avisos comparten la IP del gateway.

En las pruebas del proveedor se observó que el simulador firma el ID original y los avisos automáticos lo normalizan a minúsculas. Se comprueban ambas variantes con HMAC y comparación en tiempo constante; la consulta autenticada a Orders verifica el recurso, vendedor, moneda e importe.

## Casos que requieren intervención

Pagos aprobados fuera de plazo, con importe/moneda incorrectos o segundos pagos de una reserva completada quedan en **`REVIEW_REQUIRED`**. No emiten una entrada ni recuperan stock vendido. La pantalla avisa al comprador y un administrador puede consultarlos en **Panel → Pagos por revisar** (`GET /api/payments/reviews`).

**No se implementan reembolsos automáticos.** Un administrador debe revisar esos casos en Mercado Pago y coordinar su resolución. Los webhooks de `refunded` o `charged_back` cancelan el QR de un pago previamente confirmado; no reponen stock automáticamente. Un reembolso parcial también cancela el QR confirmado y queda para revisión manual. Esta versión no está habilitada para cobros reales.

## Verificación

`npm test` usa una base PostgreSQL temporal y respuestas controladas de Mercado Pago: comprueba firmas, propiedad de reservas, importes, concurrencia, expiración, reintentos y rollback. Estas pruebas no reemplazan una compra completa con las cuentas y notificaciones de prueba reales del proveedor.

El 5/12/2026 pasaron las **59 pruebas** del backend, la compilación y ESLint del frontend. También se comprobó una compra completa con vendedor, comprador y tarjeta de prueba de Mercado Pago: aprobación, webhook automático con respuesta 200, retorno a localhost, reserva `COMPLETED` y entrada QR activa. No se movió dinero real. Los reembolsos se verificaron con respuestas controladas, no con una devolución en el proveedor.

Referencias: [notificaciones](https://www.mercadopago.com.ar/developers/es/docs/checkout-pro-orders/notifications), [cuentas de prueba](https://www.mercadopago.com.ar/developers/es/docs/your-integrations/test/accounts) y [crear orders](https://www.mercadopago.com.ar/developers/es/docs/checkout-pro-orders/create-order).
