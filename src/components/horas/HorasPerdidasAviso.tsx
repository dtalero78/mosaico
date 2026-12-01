'use client'

/**
 * Aviso «horas perdidas por informes sin cerrar» del Control de Horas del guía.
 * Sólo se muestra si el rol tiene ACADEMICO.HORAS_ADMIN.VER_PERDIDAS: sin el permiso
 * el endpoint responde 403 y el componente no pinta nada.
 */
import { useEffect, useState } from 'react'

interface Semana { semana: string; horas: number; motivo: string | null; detalle: { salon: string; estado: string }[] }

export default function HorasPerdidasAviso({ advisorId, year, month }: { advisorId: string; year: number; month: number }) {
  const [items, setItems] = useState<Semana[]>([])
  useEffect(() => {
    if (!advisorId) return
    const pad = (n: number) => String(n).padStart(2, '0')
    const desde = `${year}-${pad(month)}-01`
    const hasta = `${year}-${pad(month)}-${pad(new Date(year, month, 0).getDate())}`
    let vivo = true
    fetch(`/api/postgres/guias/${encodeURIComponent(advisorId)}/horas-perdidas?desde=${desde}&hasta=${hasta}`, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (vivo) setItems(j?.items || []) })
      .catch(() => { if (vivo) setItems([]) })
    return () => { vivo = false }
  }, [advisorId, year, month])

  if (!items.length) return null
  const f = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('es-CL', { day: '2-digit', month: 'short' })
  return (
    <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
      <p className="font-semibold">Horas administrativas perdidas</p>
      <ul className="mt-1 space-y-1">
        {items.map(i => (
          <li key={i.semana}>
            Semana del {f(i.semana)}: {i.horas} h perdidas por informes académicos sin cerrar a tiempo
            {i.detalle?.length ? <> ({i.detalle.map(d => d.salon).join('; ')})</> : null}.
          </li>
        ))}
      </ul>
    </div>
  )
}
