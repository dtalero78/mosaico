'use client'

import { useEffect, useMemo, useState } from 'react'
import { exportToExcel } from '@/lib/export-excel'
import { PermissionGuard } from '@/components/permissions'
import { RecaudosPermission } from '@/types/permissions'
import { etiquetaVigenciaRecaudo } from '@/lib/vigencias-recaudo'
import type { FilaGestor } from '@/services/informe-cartera.service'
import type { VigenciaConExtensiones } from '@/services/vigencias-recaudo.service'
import SelectorVigencia, { useVigencias } from './SelectorVigencia'
import { dinero, fecha, CAMPO, useInforme, BotonCsv } from './informes-ui'

interface Respuesta { vigencia: VigenciaConExtensiones; hasta: string; maxDia: number | string; filas: FilaGestor[]; soloPropios: boolean }

interface Calculo { esperado: number; cobrado: number; porVerificar: number; pendiente: number; pct: number | null }
const calc = (b: { esperado: number; verificado: number; porVerificar: number }): Calculo => ({
  esperado: b.esperado, cobrado: b.verificado, porVerificar: b.porVerificar,
  pendiente: Math.max(0, b.esperado - b.verificado - b.porVerificar),
  pct: b.esperado > 0 ? (b.verificado / b.esperado) * 100 : null,
})
const suma = (lista: { esperado: number; verificado: number; porVerificar: number }[]) =>
  lista.reduce((a, b) => ({ esperado: a.esperado + b.esperado, verificado: a.verificado + b.verificado, porVerificar: a.porVerificar + b.porVerificar }),
    { esperado: 0, verificado: 0, porVerificar: 0 })
const pct = (n: number | null) => (n === null ? '—' : `${n.toFixed(n % 1 === 0 ? 0 : 1)}%`)

/** Color del porcentaje: cuánto del corte se lleva cobrado. */
const tono = (n: number | null) => (n === null ? 'text-gray-400' : n >= 90 ? 'text-emerald-700' : n >= 60 ? 'text-amber-700' : 'text-red-600')

function Celdas({ c }: { c: Calculo }) {
  return (
    <>
      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{dinero(c.esperado)}</td>
      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-emerald-700">
        {dinero(c.cobrado)}
        {c.porVerificar > 0 && <span className="block text-[11px] text-amber-700">+{dinero(c.porVerificar)} por verificar</span>}
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-amber-700">{dinero(c.pendiente)}</td>
      <td className={`whitespace-nowrap px-3 py-2 text-right tabular-nums font-semibold ${tono(c.pct)}`}>{pct(c.pct)}</td>
    </>
  )
}

export default function GestionPorGestor() {
  const { vigencias, actual, cargando: cargandoVig } = useVigencias()
  const [vigenciaSel, setVigenciaSel] = useState<string | undefined>(undefined)
  const vigenciaId = vigenciaSel ?? actual?._id ?? ''
  // '' = la que el servidor decida (hoy dentro de la vigencia).
  const [hasta, setHasta] = useState('')
  useEffect(() => { setHasta('') }, [vigenciaId])

  const url = cargandoVig || !vigenciaId ? null
    : `/api/postgres/recaudos/vigencias/gestion?vigenciaId=${vigenciaId}${hasta ? `&hasta=${hasta}` : ''}`
  const { datos, cargando } = useInforme<Respuesta>(url)

  const filas = useMemo(() => (datos?.filas ?? []).map(f => ({
    f, obl: calc(f.obligatorio), opc: calc(f.opcional), tot: calc(suma([f.obligatorio, f.opcional])),
  })), [datos])
  const total = useMemo(() => {
    const todas = datos?.filas ?? []
    return {
      cuentas: todas.reduce((a, f) => a + f.cuentas, 0),
      obl: calc(suma(todas.map(f => f.obligatorio))), opc: calc(suma(todas.map(f => f.opcional))),
      tot: calc(suma(todas.flatMap(f => [f.obligatorio, f.opcional]))),
    }
  }, [datos])

  const v = datos?.vigencia
  const descargar = () => exportToExcel(filas, [
    { header: 'Gestor', accessor: x => x.f.gestor },
    { header: 'Cuentas', accessor: x => x.f.cuentas },
    ...(['obl', 'opc', 'tot'] as const).flatMap(k => {
      const n = k === 'obl' ? 'Obligatorio' : k === 'opc' ? 'Opcional' : 'Total'
      return [
        { header: `${n} esperado`, accessor: (x: typeof filas[number]) => x[k].esperado },
        { header: `${n} cobrado verificado`, accessor: (x: typeof filas[number]) => x[k].cobrado },
        { header: `${n} por verificar`, accessor: (x: typeof filas[number]) => x[k].porVerificar },
        { header: `${n} pendiente`, accessor: (x: typeof filas[number]) => x[k].pendiente },
        { header: `${n} % cumplimiento`, accessor: (x: typeof filas[number]) => (x[k].pct === null ? '' : Math.round(x[k].pct! * 10) / 10) },
      ]
    }),
  ], `gestion_por_gestor_${v ? v.primerDia : ''}_hasta_${datos?.hasta ?? ''}`, { separator: ';' })

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 rounded-xl border border-gray-200 bg-white p-4 md:grid-cols-4">
        <SelectorVigencia vigencias={vigencias} valor={vigenciaId} cambiar={setVigenciaSel} conFechas={false} />
        <label className="text-xs text-gray-600">Cobrado hasta el
          <input type="date" className={CAMPO} value={hasta || datos?.hasta || ''}
            min={v?.primerDia} max={datos ? String(datos.maxDia).slice(0, 10) : undefined}
            onChange={e => setHasta(e.target.value)} />
        </label>
        {hasta && (
          <div className="flex items-end">
            <button type="button" onClick={() => setHasta('')}
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50">Volver a hoy</button>
          </div>
        )}
      </div>

      <p className="text-xs text-gray-500">
        {v && <>Corte {etiquetaVigenciaRecaudo(v)}: del {fecha(v.primerDia)} al {fecha(v.ultimoDia)}. </>}
        Se cuentan los pagos con fecha de pago hasta el {datos ? fecha(datos.hasta) : '…'}; el porcentaje es lo cobrado
        verificado frente a todo lo que debía recaudarse en el corte. <strong>Obligatorio</strong>: cuotas que vencen en el corte.
        {' '}<strong>Opcional</strong>: primera cuota de contratos creados desde el {v ? fecha(v.opcionalDesde) : '…'}.
        {' '}Cada gestor con extensión cuenta pagos hasta su último día ampliado. No incluye el atraso de cortes anteriores ni
        los casos especiales (prejurídico, penalidad, OnHold, finalizados).
      </p>

      <div className="rounded-xl border border-gray-200 bg-white">
        <div className="flex items-center justify-between border-b border-gray-100 p-4">
          <p className="text-sm text-gray-600">{datos?.soloPropios ? 'Tu gestión' : `${filas.length} gestor(es)`}</p>
          <PermissionGuard permission={RecaudosPermission.INFORMES_EXPORTAR}>
            <BotonCsv onClick={descargar} disabled={!filas.length}>CSV</BotonCsv>
          </PermissionGuard>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th rowSpan={2} className="px-3 py-2 text-left align-bottom">Gestor</th>
                <th rowSpan={2} className="px-3 py-2 text-right align-bottom">Cuentas</th>
                <th colSpan={4} className="border-l border-gray-200 px-3 py-1 text-center">Obligatorio</th>
                <th colSpan={4} className="border-l border-gray-200 px-3 py-1 text-center">Opcional</th>
                <th colSpan={4} className="border-l border-gray-200 px-3 py-1 text-center">Total</th>
              </tr>
              <tr>
                {[0, 1, 2].flatMap(g => ['Esperado', 'Cobrado', 'Pendiente', '%'].map((h, i) => (
                  <th key={g + h} className={`px-3 py-1 text-right ${i === 0 ? 'border-l border-gray-200' : ''}`}>{h}</th>
                )))}
              </tr>
            </thead>
            <tbody>
              {cargando && <tr><td colSpan={14} className="px-3 py-8 text-center text-gray-400">Cargando…</td></tr>}
              {!cargando && !filas.length && <tr><td colSpan={14} className="px-3 py-8 text-center text-gray-400">No hay gestores en tu alcance.</td></tr>}
              {!cargando && filas.map(({ f, obl, opc, tot }) => (
                <tr key={f.gestorId || 'sin'} className="border-t border-gray-100">
                  <td className="whitespace-nowrap px-3 py-2 font-medium text-gray-900">{f.gestor}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{f.cuentas}</td>
                  <Celdas c={obl} /><Celdas c={opc} /><Celdas c={tot} />
                </tr>
              ))}
            </tbody>
            {!cargando && filas.length > 1 && (
              <tfoot className="border-t-2 border-gray-200 bg-gray-50 font-semibold">
                <tr>
                  <td className="px-3 py-2">Total de los gestores</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{total.cuentas}</td>
                  <Celdas c={total.obl} /><Celdas c={total.opc} /><Celdas c={total.tot} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  )
}
