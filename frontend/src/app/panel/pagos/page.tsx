import { Suspense } from "react";
import { api } from "@/lib/api";
import { requireUser } from "@/lib/data";
import { SinPermiso } from "@/components/ui/EmptyState";
import { formatPrecio } from "@/lib/format";

export default function PagosPage() {
  return <div className="mx-auto max-w-5xl px-4 py-10"><h1 className="font-display text-3xl font-bold">Pagos por revisar</h1><Suspense fallback={<p>Cargando pagos…</p>}><Pagos /></Suspense></div>;
}

async function Pagos() {
  if (!await requireUser("/panel/pagos", ["admin"])) return <SinPermiso />;
  const rows = await api<{ payment_id: string; id_reserva: string; motivo: string; monto: string; moneda: string }[]>("/payments/reviews", { auth: true });
  return <div className="mt-6 space-y-4">
    <p className="text-sm text-muted">Estos pagos requieren revisión. Revisá cada operación en Mercado Pago y coordiná su devolución cuando corresponda.</p>
    {!rows.length && <p>No hay pagos por revisar.</p>}
    {rows.map(row => <article key={row.payment_id} className="rounded-xl border border-line bg-card p-4">
      <p className="font-semibold">Pago {row.payment_id} · {formatPrecio(Number(row.monto))} ({row.moneda})</p>
      <p>{row.motivo}</p><p className="break-all text-xs text-muted">Reserva: {row.id_reserva}</p>
    </article>)}
  </div>;
}
