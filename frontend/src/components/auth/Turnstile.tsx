"use client";

import Script from "next/script";
import { useEffect, useRef, useState } from "react";
import type { FormState } from "@/lib/types";

interface TurnstileApi {
  render(element: HTMLElement, options: {
    sitekey: string; action: string; size: "flexible"; language: "es"; "response-field": false;
    callback(token: string): void; "expired-callback"(): void; "error-callback"(): boolean;
  }): string;
  remove(id: string): void;
}

declare global { interface Window { turnstile?: TurnstileApi } }

const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";
const testKey = /^[123]x0{10}/.test(siteKey);

export function Turnstile({ action, token, onToken, resetKey }: {
  action: "register" | "booking"; token: string; onToken(token: string): void; resetKey: FormState;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!ready || !container.current || !window.turnstile || !siteKey) return;
    const turnstile = window.turnstile;
    onToken("");
    const id = turnstile.render(container.current, {
      sitekey: siteKey, action, size: "flexible", language: "es", "response-field": false,
      callback: (value) => { setError(""); onToken(value); },
      "expired-callback": () => onToken(""),
      "error-callback": () => { onToken(""); setError("No se pudo completar la verificación. Reintentando…"); return true; },
    });
    return () => { turnstile.remove(id); };
  }, [ready, action, onToken, resetKey]);

  if (!siteKey) return <p role="alert" className="text-sm text-danger">La verificación de seguridad no está configurada.</p>;

  return (
    <div className="min-w-0 space-y-2">
      <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" strategy="afterInteractive"
        onReady={() => setReady(true)}
        onError={() => { onToken(""); setError("No se pudo cargar la verificación. Revisá la conexión y recargá la página."); }} />
      <div ref={container} />
      <input type="hidden" name="captchaToken" value={token} />
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {testKey && <p className="text-xs text-muted">Verificación en modo de prueba.</p>}
    </div>
  );
}
