'use client'

import { useEffect, useState } from 'react'
import { plazosSemana, fmtCorte, enChile } from '@/lib/nivelacion-confirmacion'

/** Minutos entre dos `'YYYY-MM-DDTHH:mm'` del mismo huso (Chile). */
const minutosEntre = (a: string, b: string) =>
  Math.round((Date.parse(`${b}:00Z`) - Date.parse(`${a}:00Z`)) / 60000)

const fmtFalta = (min: number) => {
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60
  return [d ? `${d} d` : '', h ? `${h} h` : '', !d ? `${m} min` : ''].filter(Boolean).join(' ')
}

/**
 * Aviso fijo de los plazos de la semana de Nivelaciones (ciclo sábado → viernes,
 * hora de Chile): hasta cuándo solicita el guía, adiciona Servicio y confirma el
 * alumno, y cuánto falta para el próximo corte. Se refresca cada minuto.
 */
export default function PlazosNivelacionBanner() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(t)
  }, [])

  const p = plazosSemana(now)
  const ahora = enChile(now)
  const cortes = [
    { label: 'Solicitar (guía)', corte: p.solicitar },
    { label: 'Adicionar (Servicio)', corte: p.adicionar },
    { label: 'Confirmar asistencia', corte: p.confirmar },
  ]
  const proximo = [...cortes, { label: 'Reapertura', corte: p.reapertura }].find(c => ahora < c.corte)

  return (
    <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <span className="font-semibold text-amber-800">⏰ Plazos de la semana (hora de Chile)</span>
        {cortes.map(c => {
          const abierto = ahora < c.corte
          return (
            <span key={c.label} className="inline-flex items-center gap-1.5">
              <span className={`h-2 w-2 rounded-full ${abierto ? 'bg-green-500' : 'bg-red-500'}`} />
              <span className="text-gray-700">{c.label}:</span>
              <strong className={abierto ? 'text-gray-900' : 'text-red-700 line-through'}>{fmtCorte(c.corte)}</strong>
            </span>
          )
        })}
        {proximo && (
          <span className="ml-auto text-amber-800">
            {proximo.label === 'Reapertura' ? 'Se reabre en' : `Cierra «${proximo.label}» en`}{' '}
            <strong>{fmtFalta(Math.max(0, minutosEntre(ahora, proximo.corte)))}</strong>
          </span>
        )}
      </div>
    </div>
  )
}
