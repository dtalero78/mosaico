'use client'

import { Fragment, useEffect, useMemo, useState } from 'react'
import { exportToExcel } from '@/lib/export-excel'
import { hoyEnChile } from '@/lib/cursos-campaign'
import { TRAMOS, type Antiguedad } from '@/lib/informe-cartera'
import type { ContratoInforme } from '@/services/informe-cartera.service'
import {
  dinero, CAMPO, unicos, useInforme, Desplegable, BotonCsv, Tarjeta, EnlaceTitular, Tabla, SinFechaDeCorte,
} from './informes-ui'

type Fila = ContratoInforme & Antiguedad
type Dim = 'gestor' | 'filial' | 'plataforma' | 'segmento'
const DIMS: { key: Dim; label: string; vacio: string }[] = [
  { key: 'gestor', label: 'Gestor', vacio: 'Sin asignar' },
  { key: 'filial', label: 'Filial', vacio: 'Sin filial' },
  { key: 'plataforma', label: 'Plataforma', vacio: 'Sin plataforma' },
  { key: 'segmento', label: 'Estado', vacio: '' },
]

const sumar = (filas: Fila[]) => ({
  contratos: filas.length,
  tramos: TRAMOS.map((_t, i) => filas.reduce((a, f) => a + f.tramos[i], 0)),
  vencido: filas.reduce((a, f) => a + f.vencido, 0),
})

export default function InformeCartera() {
  const [corte, setCorte] = useState(() => hoyEnChile())
  const [pagos, setPagos] = useState<'todos' | 'verificados'>('todos')
  const [dim, setDim] = useState<Dim>('gestor')
  const [gestor, setGestor] = useState('')
  const [filial, setFilial] = useState('')
  const [plataforma, setPlataforma] = useState('')
  const [abierto, setAbierto] = useState<string | null>(null)
  const { datos, cargando } = useInforme<{ filas: Fila[]; sinDatos: ContratoInforme[]; soloPropios: boolean }>(
    corte ? `/api/postgres/recaudos/informes/cartera?corte=${corte}&pagos=${pagos}` : null)
  useEffect(() => { setAbierto(null) }, [corte, pagos, dim, gestor, filial, plataforma])

  const todas = useMemo(() => datos?.filas ?? [], [datos])
  const filtrar = <T extends ContratoInforme>(l: T[]) => l.filter(f =>
    (!gestor || (f.gestor || 'Sin asignar') === gestor) &&
    (!filial || (f.filial?.trim() || 'Sin filial') === filial) &&
    (!plataforma || (f.plataforma || 'Sin plataforma') === plataforma))
  const visibles = filtrar(todas)
  const total = sumar(visibles)
  const info = DIMS.find(d => d.key === dim)!

  const mapa = new Map<string, Fila[]>()
  for (const f of visibles) {
    const k = String(f[dim] ?? '').trim() || info.vacio
    const l = mapa.get(k)
    if (l) l.push(f); else mapa.set(k, [f])
  }
  const grupos = Array.from(mapa, ([nombre, lista]) => ({ nombre, lista, ...sumar(lista) })).sort((a, b) => b.vencido - a.vencido)

  const descargar = () => exportToExcel(visibles, [
    { header: 'Titular', accessor: f => f.titular },
    { header: 'Documento', accessor: f => f.documento },
    { header: 'Contrato', accessor: f => f.contrato },
    { header: 'Gestor', accessor: f => f.gestor || 'Sin asignar' },
    { header: 'Filial', accessor: f => f.filial },
    { header: 'Plataforma', accessor: f => f.plataforma },
    { header: 'Estado', accessor: f => f.segmento },
    ...TRAMOS.map((t, i) => ({ header: t, accessor: (f: Fila) => f.tramos[i] })),
    { header: 'Total vencido', accessor: f => f.vencido },
    { header: 'Cuotas vencidas', accessor: f => f.cuotasVencidas },
    { header: 'Días de la más antigua', accessor: f => f.diasMayor },
    { header: 'Revisar fecha de corte', accessor: f => (f.corteSospechoso ? 'Sí' : '') },
  ], `cartera_al_${corte}`, { separator: ';' })

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-gray-200 p-4 grid grid-cols-2 md:grid-cols-6 gap-3">
        <label className="text-xs text-gray-600">Fecha de corte
          <input type="date" value={corte} max={hoyEnChile()} onChange={e => setCorte(e.target.value)} className={CAMPO} />
        </label>
        <label className="text-xs text-gray-600">Pagos considerados
          <select value={pagos} onChange={e => setPagos(e.target.value as 'todos' | 'verificados')} className={CAMPO}>
            <option value="todos">Todos los registrados</option>
            <option value="verificados">Solo verificados</option>
          </select>
        </label>
        <label className="text-xs text-gray-600">Agrupar por
          <select value={dim} onChange={e => setDim(e.target.value as Dim)} className={CAMPO}>
            {DIMS.map(d => <option key={d.key} value={d.key}>{d.label}</option>)}
          </select>
        </label>
        {!datos?.soloPropios && <Desplegable etiqueta="Gestor" valor={gestor} cambiar={setGestor} lista={unicos(todas.map(f => f.gestor), 'Sin asignar')} todos="Todos" />}
        <Desplegable etiqueta="Filial" valor={filial} cambiar={setFilial} lista={unicos(todas.map(f => f.filial), 'Sin filial')} todos="Todas" />
        <Desplegable etiqueta="Plataforma" valor={plataforma} cambiar={setPlataforma} lista={unicos(todas.map(f => f.plataforma), 'Sin plataforma')} todos="Todas" />
      </div>

      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        <Tarjeta titulo="Total vencido" valor={dinero(total.vencido)} detalle={`${total.contratos} contrato(s)`} tono="rojo" />
        {TRAMOS.map((t, i) => <Tarjeta key={t} titulo={t} valor={dinero(total.tramos[i])} />)}
      </div>

      <div className="bg-white rounded-xl border border-gray-200">
        <div className="flex justify-between items-center p-4 border-b border-gray-100">
          <p className="text-sm text-gray-600">Deuda vencida por antigüedad</p>
          <BotonCsv onClick={descargar} disabled={!visibles.length}>CSV detalle</BotonCsv>
        </div>
        <Tabla columnas={[info.label, 'Contratos', ...TRAMOS, 'Total vencido']}>
          {!grupos.length && <tr><td colSpan={8} className="px-3 py-6 text-center text-gray-400">{cargando ? 'Cargando…' : 'No hay deuda vencida.'}</td></tr>}
          {grupos.map(g => (
            <Fragment key={g.nombre}>
              <tr className="border-t border-gray-100 hover:bg-gray-50 cursor-pointer" onClick={() => setAbierto(abierto === g.nombre ? null : g.nombre)}>
                <td className="px-3 py-2 font-medium">
                  <button type="button" aria-expanded={abierto === g.nombre} className="text-left">
                    <span className="inline-block w-4 text-gray-400">{abierto === g.nombre ? '▾' : '▸'}</span>{g.nombre}
                  </button>
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{g.contratos}</td>
                {g.tramos.map((v, i) => <td key={i} className="px-3 py-2 text-right tabular-nums">{v ? dinero(v) : '—'}</td>)}
                <td className="px-3 py-2 text-right tabular-nums font-semibold text-red-700">{dinero(g.vencido)}</td>
              </tr>
              {abierto === g.nombre && g.lista.map(f => (
                <tr key={f.titularId} className="bg-gray-50 text-xs border-t border-gray-100">
                  <td className="px-3 py-1.5 pl-8">
                    <EnlaceTitular id={f.titularId} nombre={f.titular} />
                    <span className="text-gray-500"> · {f.contrato} · {f.segmento}</span>
                    {f.corteSospechoso && <span className="ml-1 text-amber-700" title="La fecha de corte es anterior al contrato">⚠ corte</span>}
                  </td>
                  <td className="px-3 py-1.5 text-right">{f.cuotasVencidas} cuota(s) · {f.diasMayor} d</td>
                  {f.tramos.map((v, i) => <td key={i} className="px-3 py-1.5 text-right tabular-nums">{v ? dinero(v) : '—'}</td>)}
                  <td className="px-3 py-1.5 text-right tabular-nums">{dinero(f.vencido)}</td>
                </tr>
              ))}
            </Fragment>
          ))}
        </Tabla>
      </div>

      <SinFechaDeCorte lista={filtrar(datos?.sinDatos ?? [])} />
      <p className="text-xs text-gray-500">
        El gestor, el estado y el plan de cada contrato son los de hoy. Un pago hecho por fuera del sistema figura como deuda.
      </p>
    </div>
  )
}
