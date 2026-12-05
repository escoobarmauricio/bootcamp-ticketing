"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import type { PaymentState } from "@/lib/types";
import { Alert } from "../ui/Alert";

export function PaymentNotice({ payment, returning }: { payment: PaymentState; returning: boolean }) {
  const router = useRouter();
  const waiting = payment.status === "PENDING" || (returning && !payment.status);
  useEffect(() => {
    if (!waiting) return;
    let attempts = 0;
    const timer = setInterval(() => { if (++attempts <= 30) router.refresh(); else clearInterval(timer); }, 10000);
    return () => clearInterval(timer);
  }, [waiting, router]);
  if (!payment.status && !returning) return null;
  if (payment.status === "CONFIRMED") return null;
  return (
    <div className="mb-4 space-y-3">
      <Alert tone={payment.status === "REJECTED" ? "error" : "info"}>
        {payment.status === "REVIEW_REQUIRED" ? "Recibimos un pago que requiere revisión. Contactá al organizador antes de volver a pagar."
          : payment.status === "REFUNDED" ? "Este pago fue devuelto o revertido."
          : payment.status === "REJECTED" ? "El pago no se aprobó. Podés reintentar si la reserva sigue vigente."
          : "Estamos esperando la confirmación del pago. Tu ticket aparecerá cuando la recibamos."}
        {payment.reference && <span className="mt-2 block break-all text-xs">Referencia: {payment.reference}</span>}
      </Alert>
      <button type="button" onClick={() => router.refresh()} className="text-sm font-semibold text-accent-strong hover:underline">Actualizar estado</button>
    </div>
  );
}
