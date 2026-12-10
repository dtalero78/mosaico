'use client'

/** Piezas compartidas por los informes de Recaudos. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, handleApiError } from '@/hooks/use-api'
import { PermissionGuard } from '@/components/permissions'
import { RecaudosPermission } from '@/types/permissions'

export const dinero = (n: number) => '$ ' + new Intl.NumberFormat('es-CL', { maximumFractionDigits: 0 }).format(n)
export const fecha = (s: string | null) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '—')
export const CAMPO = 'mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white'

export const unicos = (lista: (string | null)[], vacio: string) =>
  Array.from(new Set(lista.map(v => v?.trim() || vacio))).sort((a, b) => a.localeCompare(b, 'es'))

/** Consulta que se repite al cambiar la URL; sólo pinta la última pedida. */
export function useInforme<T>(url: string | null) {
  const [datos, setDatos] = useState<T | null>(null)
  const [cargando, setCargando] = useState(true)
  const pedido = useRef(0)
  const cargar = useCallback(async () => {
    if (!url) return
    const n = ++pedido.current
    setCargando(true)
    try {
      const r = await api.get<T>(url)
      if (n === pedido.current) setDatos(r)
    } catch (e) {
      if (n === pedido.current) { setDatos(null); handleApiError(e) }
    } finally {
      if (n === pedido.current) setCargando(false)
    }
  }, [url])
  useEffect(() => { cargar() }, [cargar])
  return { datos, cargando }
}

export function Desplegable({ etiqueta, valor, cambiar, lista, todos }: {
  etiqueta: string; valor: string; cambiar: (v: string) => void; lista: string[]; todos: string
}) {
  return (
    <label className="text-xs text-gray-600">
      {etiqueta}
      <select value={valor} onChange={e => cambiar(e.target.value)} className={CAMPO}>
        <option value="">{todos}</option>
        {lista.map(o => <option key={o} value={o}>{o}</option>)}
      </select>
    </label>
  )
}

export function BotonCsv({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <PermissionGuard permission={RecaudosPermission.INFORMES_EXPORTAR}>
      <button type="button" onClick={onClick} disabled={disabled}
        className="px-3 py-2 text-sm font-medium text-white bg-green-600 rounded-lg hover:bg-green-700 disabled:opacity-40">
        {children}
      </button>
    </PermissionGuard>
  )
}

const TONOS = {
  verde: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  ambar: 'border-amber-200 bg-amber-50 text-amber-900',
  morado: 'border-purple-200 bg-purple-50 text-purple-900',
  rojo: 'border-red-200 bg-red-50 text-red-900',
  gris: 'border-gray-200 bg-white text-gray-900',
}

export function Tarjeta({ titulo, valor, detalle, tono = 'gris' }: {
  titulo: string; valor: string; detalle?: string; tono?: keyof typeof TONOS
}) {
  return (
    <div className={`rounded-xl border p-4 ${TONOS[tono]}`}>
      <p className="text-xs font-semibold uppercase opacity-70">{titulo}</p>
      <p className="text-2xl font-bold">{valor}</p>
      {detalle && <p className="text-xs opacity-80">{detalle}</p>}
    </div>
  )
}

export function EnlaceTitular({ id, nombre }: { id: string | null; nombre: string }) {
  if (!id) return <span>{nombre || '—'}</span>
  return (
    <a href={`/person/${id}?tab=financiera`} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
      {nombre || '—'}
    </a>
  )
}

export function Tabla({ columnas, children }: { columnas: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead className="bg-gray-50 text-xs uppercase text-gray-500">
          <tr>{columnas.map((c, i) => <th key={c} className={`px-3 py-2 ${i ? 'text-right' : 'text-left'}`}>{c}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

/** Contratos con deuda a los que no se les puede armar el calendario. */
export function SinFechaDeCorte({ lista }: { lista: { titularId: string; titular: string; contrato: string; gestor: string | null }[] }) {
  if (!lista.length) return null
  return (
    <details className="bg-white rounded-xl border border-amber-200 p-4">
      <summary className="cursor-pointer text-sm font-semibold text-amber-800">
        Sin fecha de corte o sin plan de cuotas: {lista.length} contrato(s) que no entran en el cálculo
      </summary>
      <ul className="mt-3 max-h-64 overflow-auto text-sm space-y-1">
        {lista.map(c => (
          <li key={c.titularId}>
            <EnlaceTitular id={c.titularId} nombre={c.titular} />
            <span className="text-gray-500"> · {c.contrato} · {c.gestor || 'Sin asignar'}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}
