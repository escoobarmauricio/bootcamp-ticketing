import "dotenv/config";
import { createServer, request } from "node:http";
import { UUID_REGEX } from "../utils/validation";

export function createPaymentGateway(apiBase = "http://127.0.0.1:3000/api", frontendBase = "http://localhost:3001") {
  for (const base of [apiBase, frontendBase]) {
    const url = new URL(base);
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("El gateway de prueba solo admite servidores locales");
  }
  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const id = url.pathname.startsWith("/reservas/") ? url.pathname.slice("/reservas/".length) : "";
    if (req.method === "GET" && UUID_REGEX.test(id)) {
      const back = new URL(`/reservas/${id}`, frontendBase);
      back.searchParams.set("pago", "retorno");
      res.writeHead(302, { Location: back.toString(), "Cache-Control": "no-store" }); res.end(); return;
    }
    if (req.method !== "POST" || url.pathname !== "/api/payments/webhooks/mercadopago") {
      res.writeHead(404); res.end(); return;
    }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    for (const name of ["x-signature", "x-request-id"]) if (typeof req.headers[name] === "string") headers[name] = req.headers[name];
    const upstream = request(new URL(`${apiBase}/payments/webhooks/mercadopago${url.search}`), { method: "POST", headers, timeout: 15000 }, reply => {
      if (res.headersSent) { reply.resume(); return; }
      res.writeHead(reply.statusCode ?? 502, { "Content-Type": "application/json" }); reply.pipe(res);
    });
    let bytes = 0;
    req.on("data", chunk => { bytes += chunk.length; if (bytes > 65536 && !res.headersSent) { res.writeHead(413); res.end(); upstream.destroy(); } });
    req.on("aborted", () => upstream.destroy());
    upstream.on("timeout", () => upstream.destroy());
    upstream.on("error", () => { if (!res.headersSent) { res.writeHead(502); res.end(); } });
    req.pipe(upstream);
  });
}

if (require.main === module) {
  const server = createPaymentGateway();
  server.listen(3300, "127.0.0.1", () => console.log("Gateway de webhooks de prueba: http://127.0.0.1:3300"));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close());
}
