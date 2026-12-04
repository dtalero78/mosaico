'use client'

/**
 * Subtotales de una lista de nivelaciones (Confirmaron · Confirmadas por Servicio ·
 * Sin confirmar · [Realizadas · No asistieron] · Total). Lo usan las pestañas de
 * Servicio › Nivelaciones para que todas cuenten igual.
 * Los de cierre (Realizadas / No asistieron) sólo aplican donde hay `estado`.
 */
interface FilaResumen {
  confirmadoEn?: string | null
  confirmadoPor?: string | null
  estado?: string | null
}

export default function ResumenNivelaciones({
  rows, conCierre = false, totalLabel = 'Total', className = '',
}: {
  rows: FilaResumen[]
  conCierre?: boolean
  totalLabel?: string
  className?: string
}) {
  const items = [
    { l: 'Confirmaron', n: rows.filter(r => r.confirmadoEn && r.confirmadoPor !== 'SERVICIO').length, c: 'text-green-700' },
    { l: 'Confirmadas por Servicio', n: rows.filter(r => r.confirmadoEn && r.confirmadoPor === 'SERVICIO').length, c: 'text-teal-700' },
    { l: 'Sin confirmar', n: rows.filter(r => !r.confirmadoEn).length, c: 'text-gray-700' },
    ...(conCierre ? [
      { l: 'Realizadas', n: rows.filter(r => r.estado === 'REALIZADA').length, c: 'text-green-700' },
      { l: 'No asistieron', n: rows.filter(r => (r.estado || '').startsWith('NO_ASISTIO')).length, c: 'text-red-700' },
    ] : []),
  ]
  return (
    <div className={`ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-500 ${className}`}>
      {items.map(s => (
        <span key={s.l}>{s.l}: <span className={`font-semibold ${s.c}`}>{s.n}</span></span>
      ))}
      <span>{totalLabel}: <span className="font-semibold text-gray-700">{rows.length}</span></span>
    </div>
  )
}
