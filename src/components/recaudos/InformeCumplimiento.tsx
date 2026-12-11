'use client'

import { Fragment, useEffect, useMemo, useState } from 'react'
import { exportToExcel } from '@/lib/export-excel'
import { hoyEnChile } from '@/lib/cursos-campaign'
import SelectorVigencia, { useVigencias, rangoVigencia } from './SelectorVigencia'
import { etiquetaVigenciaRecaudo } from '@/lib/vigencias-recaudo'
import { SEGMENTOS_ESPECIALES, type Cumplimiento } from '@/lib/informe-cartera'
import type { ContratoInforme } from '@/services/informe-cartera.service'
import {
  dinero, CAMPO, unicos, useInforme, Desplegable, BotonCsv, Tarjeta, EnlaceTitular, Tabla, SinFechaDeCorte,
} from './informes-ui'

type Fila = ContratoInforme & Cumplimiento
type Dim = 'gestor' | 'filial' | 'plataforma'
const DIMS: { key: Dim; label: string; vacio: string }[] = [
  { key: 'gestor', label: 'Gestor', vacio: 'Sin asignar' },
  { key: 'filial', label: 'Filial', vacio: 'Sin filial' },
  { key: 'plataforma', label: 'Plataforma', vacio: 'Sin plataforma' },
]
const COLUMNAS = ['Contratos', 'Cuotas del mes', 'Cobrado verificado', 'Por verificar', '% del mes',
  'Atraso anterior', 'Recuperado verificado', 'Por verificar (atraso)']

function sumar(filas: Fila[]) {
  const t = { mesEsperado: 0, mesVerificado: 0, mesPorVerificar: 0, atrasoEsperado: 0, atrasoVerificado: 0, atrasoPorVerificar: 0 }
  for (const f of filas) for (const k of Object.keys(t) as (keyof typeof t)[]) t[k] += f[k]
  return { ...t, contratos: filas.length }
}
const pct = (parte: number, todo: number) => (todo > 0 ? `${Math.round((parte / todo) * 100)}%` : '—')

export default function InformeCumplimiento() {
  const { vigencias, actual, cargando: cargandoVig } = useVigencias()
  const [vigenciaSel, setVigenciaSel] = useState<string | undefined>(undefined)
  const vigenciaId = vigenciaSel ?? actual?._id ?? ''
  const vigencia = vigencias.find(v => v._id === vigenciaId) ?? null
  const [mes, setMes] = useState(() => hoyEnChile().slice(0, 7))
  const [dim, setDim] = useState<Dim>('gestor')
  const [gestor, setGestor] = useState('')
  const [filial, setFilial] = useState('')
  const [plataforma, setPlataforma] = useState('')
  const [abierto, setAbierto] = useState<string | null>(null)
  const { datos, cargando } = useInforme<{ filas: Fila[]; sinDatos: ContratoInforme[]; soloPropios: boolean }>(
    cargandoVig ? null
      : vigencia ? `/api/postgres/recaudos/informes/cumplimiento?vigenciaId=${vigencia._id}`
      : mes ? `/api/postgres/recaudos/informes/cumplimiento?mes=${mes}` : null)
  useEffect(() => { setAbierto(null) }, [mes, dim, gestor, filial, plataforma, vigenciaId])

  const todas = useMemo(() => datos?.filas ?? [], [datos])
  const filtrar = <T extends ContratoInforme>(l: T[]) => l.filter(f =>
    (!gestor || (f.gestor || 'Sin asignar') === gestor) &&
    (!filial || (f.filial?.trim() || 'Sin filial') === filial) &&
    (!plataforma || (f.plataforma || 'Sin plataforma') === plataforma))
  const visibles = filtrar(todas)
  const normales = visibles.filter(f => f.segmento === 'Normal')
  const total = sumar(normales)
  const info = DIMS.find(d => d.key === dim)!

  const agrupar = (filas: Fila[], clave: (f: Fila) => string) => {
    const m = new Map<string, Fila[]>()
    for (const f of filas) { const k = clave(f); const l = m.get(k); if (l) l.push(f); else m.set(k, [f]) }
    return Array.from(m, ([nombre, lista]) => ({ nombre, lista, ...sumar(lista) }))
  }
  const grupos = agrupar(normales, f => f[dim]?.trim() || info.vacio).sort((a, b) => b.mesEsperado - a.mesEsperado)
  const especiales = agrupar(visibles.filter(f => f.segmento !== 'Normal'), f => f.segmento)
    .sort((a, b) => SEGMENTOS_ESPECIALES.indexOf(a.nombre as any) - SEGMENTOS_ESPECIALES.indexOf(b.nombre as any))

  const descargar = () => exportToExcel(visibles, [
    { header: 'Titular', accessor: f => f.titular },
    { header: 'Documento', accessor: f => f.documento },
    { header: 'Contrato', accessor: f => f.contrato },
    { header: 'Gestor', accessor: f => f.gestor || 'Sin asignar' },
    { header: 'Filial', accessor: f => f.filial },
    { header: 'Plataforma', accessor: f => f.plataforma },
    { header: 'Estado', accessor: f => f.segmento },
    { header: 'Cuotas del mes', accessor: f => f.mesEsperado },
    { header: 'Cobrado verificado', accessor: f => f.mesVerificado },
    { header: 'Cobrado por verificar', accessor: f => f.mesPorVerificar },
    { header: 'Atraso anterior', accessor: f => f.atrasoEsperado },
    { header: 'Recuperado verificado', accessor: f => f.atrasoVerificado },
    { header: 'Recuperado por verificar', accessor: f => f.atrasoPorVerificar },
    { header: 'Revisar fecha de corte', accessor: f => (f.corteSospechoso ? 'Sí' : '') },
  ], `cumplimiento_${vigencia ? vigencia.primerDia + '_' + vigencia.ultimoDia : mes}`, { separator: ';' })

  const tablaDe = (titulo: string, lista: ReturnType<typeof agrupar>, prefijo: string) => (
    <Tabla columnas={[titulo, ...COLUMNAS]}>
      {!lista.length && <tr><td colSpan={9} className="px-3 py-6 text-center text-gray-400">{cargando ? 'Cargando…' : 'Sin contratos.'}</td></tr>}
      {lista.map(g => {
        const k = prefijo + g.nombre
        return (
          <Fragment key={k}>
            <tr className="border-t border-gray-100 hover:bg-gray-50 cursor-pointer" onClick={() => setAbierto(abierto === k ? null : k)}>
              <td className="px-3 py-2 font-medium">
                <button type="button" aria-expanded={abierto === k} className="text-left">
                  <span className="inline-block w-4 text-gray-400">{abierto === k ? '▾' : '▸'}</span>{g.nombre}
                </button>
              </td>
              {[g.contratos, dinero(g.mesEsperado), dinero(g.mesVerificado), dinero(g.mesPorVerificar),
                pct(g.mesVerificado, g.mesEsperado), dinero(g.atrasoEsperado), dinero(g.atrasoVerificado), dinero(g.atrasoPorVerificar)]
                .map((v, i) => <td key={i} className="px-3 py-2 text-right tabular-nums">{v}</td>)}
            </tr>
            {abierto === k && g.lista.map(f => (
              <tr key={f.titularId} className="bg-gray-50 text-xs border-t border-gray-100">
                <td className="px-3 py-1.5 pl-8">
                  <EnlaceTitular id={f.titularId} nombre={f.titular} />
                  <span className="text-gray-500"> · {f.contrato}</span>
                  {f.corteSospechoso && <span className="ml-1 text-amber-700" title="La fecha de corte es anterior al contrato">⚠ corte</span>}
                </td>
                {['', dinero(f.mesEsperado), dinero(f.mesVerificado), dinero(f.mesPorVerificar), pct(f.mesVerificado, f.mesEsperado),
                  dinero(f.atrasoEsperado), dinero(f.atrasoVerificado), dinero(f.atrasoPorVerificar)]
                  .map((v, i) => <td key={i} className="px-3 py-1.5 text-right tabular-nums">{v}</td>)}
              </tr>
            ))}
          </Fragment>
        )
      })}
    </Tabla>
  )

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-gray-200 p-4 grid grid-cols-2 md:grid-cols-5 gap-3">
        <SelectorVigencia vigencias={vigencias} valor={vigenciaId} cambiar={setVigenciaSel} conFechas={false} />
        {!vigencia && (
          <label className="text-xs text-gray-600">Mes
            <input type="month" value={mes} onChange={e => setMes(e.target.value)} className={CAMPO} />
          </label>
        )}
        <label className="text-xs text-gray-600">Agrupar por
          <select value={dim} onChange={e => setDim(e.target.value as Dim)} className={CAMPO}>
            {DIMS.map(d => <option key={d.key} value={d.key}>{d.label}</option>)}
          </select>
        </label>
        {!datos?.soloPropios && <Desplegable etiqueta="Gestor" valor={gestor} cambiar={setGestor} lista={unicos(todas.map(f => f.gestor), 'Sin asignar')} todos="Todos" />}
        <Desplegable etiqueta="Filial" valor={filial} cambiar={setFilial} lista={unicos(todas.map(f => f.filial), 'Sin filial')} todos="Todas" />
        <Desplegable etiqueta="Plataforma" valor={plataforma} cambiar={setPlataforma} lista={unicos(todas.map(f => f.plataforma), 'Sin plataforma')} todos="Todas" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <Tarjeta titulo="Cuotas del mes" valor={dinero(total.mesEsperado)} detalle={`${total.contratos} contrato(s) en cartera normal`} tono="morado" />
        <Tarjeta titulo="Cumplimiento del mes" valor={pct(total.mesVerificado, total.mesEsperado)} detalle={`${dinero(total.mesVerificado)} verificado`} tono="verde" />
        <Tarjeta titulo="Por verificar" valor={dinero(total.mesPorVerificar)} detalle="Cuotas del mes ya registradas" tono="ambar" />
        <Tarjeta titulo="Atraso anterior" valor={dinero(total.atrasoEsperado)} detalle={`Recuperado verificado: ${dinero(total.atrasoVerificado)}`} tono="rojo" />
      </div>

      <div className="bg-white rounded-xl border border-gray-200">
        <div className="flex justify-between items-center p-4 border-b border-gray-100">
          <p className="text-sm text-gray-600">Cartera normal</p>
          <BotonCsv onClick={descargar} disabled={!visibles.length}>CSV detalle</BotonCsv>
        </div>
        {tablaDe(info.label, grupos, 'g:')}
      </div>

      <div className="bg-white rounded-xl border border-gray-200">
        <p className="p-4 border-b border-gray-100 text-sm text-gray-600">Casos especiales — no entran en el porcentaje</p>
        {tablaDe('Estado', especiales, 'e:')}
      </div>

      {vigencia && (
        <p className="text-xs text-gray-500">
          Vigencia {etiquetaVigenciaRecaudo(vigencia)} ({rangoVigencia(vigencia)}).
          {vigencia.extensiones.length > 0 && <> Cada gestor con extensión cuenta los pagos hasta su último día ampliado.</>}
          {' '}Un contrato creado desde el {vigencia.opcionalDesde.slice(0, 10).split('-').reverse().join('/')} no debe su primera cuota en esta vigencia.
        </p>
      )}
      <SinFechaDeCorte lista={filtrar(datos?.sinDatos ?? [])} />
      <p className="text-xs text-gray-500">
        El gestor, el estado y el plan de cada contrato son los de hoy, también al mirar un mes pasado.
        Un pago hecho por fuera del sistema figura como deuda.
      </p>
    </div>
  )
}
