'use client'

import { useEffect, useState } from 'react'
import { api } from '@/hooks/use-api'
import { hoyEnChile } from '@/lib/cursos-campaign'
import { etiquetaVigenciaRecaudo, type VigenciaRecaudo } from '@/lib/vigencias-recaudo'
import type { VigenciaConExtensiones } from '@/services/vigencias-recaudo.service'
import { CAMPO } from './informes-ui'

const dm = (s: string) => s.slice(0, 10).split('-').reverse().slice(0, 2).join('/')
export const rangoVigencia = (v: Pick<VigenciaRecaudo, 'primerDia' | 'ultimoDia'>) => `${dm(v.primerDia)} – ${dm(v.ultimoDia)}`

/** Vigencias de Recaudos y la que contiene hoy (fecha de Chile). */
export function useVigencias() {
  const [vigencias, setVigencias] = useState<VigenciaConExtensiones[]>([])
  const [cargando, setCargando] = useState(true)
  useEffect(() => {
    let vivo = true
    api.get<{ vigencias: VigenciaConExtensiones[] }>('/api/postgres/recaudos/vigencias')
      .then(r => { if (vivo) setVigencias(r.vigencias) })
      .catch(() => { if (vivo) setVigencias([]) })
      .finally(() => { if (vivo) setCargando(false) })
    return () => { vivo = false }
  }, [])
  const hoy = hoyEnChile()
  // Vienen de la más reciente a la más antigua: la actual es la primera ya empezada.
  const actual = vigencias.find(v => v.primerDia <= hoy) ?? vigencias[0] ?? null
  return { vigencias, actual, cargando }
}

export default function SelectorVigencia({ vigencias, valor, cambiar, conFechas = true }: {
  vigencias: VigenciaRecaudo[]; valor: string; cambiar: (id: string) => void; conFechas?: boolean
}) {
  return (
    <label className="col-span-2 text-xs text-gray-600">
      Período
      <select value={valor} onChange={e => cambiar(e.target.value)} className={CAMPO}>
        {vigencias.map(v => (
          <option key={v._id} value={v._id}>{etiquetaVigenciaRecaudo(v)} ({rangoVigencia(v)})</option>
        ))}
        {conFechas && <option value="">Fechas libres…</option>}
      </select>
    </label>
  )
}
