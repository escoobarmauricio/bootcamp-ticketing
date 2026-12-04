export interface TurnstileConfig {
  mode: "test" | "live";
  secretKey: string;
  hostnames: string[];
}

export function readSecurityConfig(values: NodeJS.ProcessEnv) {
  const mode = values.TURNSTILE_MODE ?? "live";
  const secretKey = values.TURNSTILE_SECRET_KEY?.trim() ?? "";
  const hostnames = (values.TURNSTILE_HOSTNAMES ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  const proxySecret = values.API_PROXY_SECRET ?? "";
  const maxPendingBookings = Number(values.MAX_PENDING_BOOKINGS ?? 3);
  if (mode !== "live" && mode !== "test") throw new Error("TURNSTILE_MODE debe ser live o test");
  if (!secretKey) throw new Error("Falta TURNSTILE_SECRET_KEY (ver backend/.env.example)");
  if (mode === "live" && (!hostnames.length || /^[123]x0{10}/.test(secretKey))) {
    throw new Error("Turnstile live requiere una clave real y TURNSTILE_HOSTNAMES");
  }
  if (proxySecret.length < 32) throw new Error("API_PROXY_SECRET debe tener al menos 32 caracteres");
  if (values.NODE_ENV === "production" && (mode !== "live" || proxySecret === "desarrollo-local-cambiar-antes-de-publicar")) {
    throw new Error("Producción requiere Turnstile live y un API_PROXY_SECRET propio");
  }
  if (!Number.isInteger(maxPendingBookings) || maxPendingBookings < 1 || maxPendingBookings > 10) {
    throw new Error("MAX_PENDING_BOOKINGS debe ser un entero entre 1 y 10");
  }
  return { turnstile: { mode, secretKey, hostnames } as TurnstileConfig, proxySecret, maxPendingBookings };
}
