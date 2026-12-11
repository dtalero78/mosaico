'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, handleApiError } from '@/hooks/use-api'
import { PermissionGuard } from '@/components/permissions'
import { RecaudosPermission } from '@/types/permissions'
import { exportToExcel } from '@/lib/export-excel'
import { hoyEnChile } from '@/lib/cursos-campaign'
import SelectorVigencia, { useVigencias, rangoVigencia } from './SelectorVigencia'
import { etiquetaVigenciaRecaudo } from '@/lib/vigencias-recaudo'
import {
  agrupar, grupoDe, totalizar, cuentasPorGestor, DIMENSIONES, LINEA_INSCRIPCIONES,
  type Dimension, type FilaRecaudo, type CuentaAsignada, type Grupo,
} from '@/lib/informe-recaudo'

const dinero = (n: number) => '$ ' + new Intl.NumberFormat('es-CL', { maximumFractionDigits: 0 }).format(n)
const fecha = (s: string | null) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '—')
const estadoDe = (f: FilaRecaudo) => (!f.validado ? 'Por verificar' : f.automatica ? 'Verificación automática' : 'Verificado')

function mesEnCurso() {
  const [a, m] = hoyEnChile().split('-').map(Number)
  const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate()
  const mm = String(m).padStart(2, '0')
  return { desde: `${a}-${mm}-01`, hasta: `${a}-${mm}-${ultimo}` }
}

export default function InformeRecaudo() {
  const inicial = useMemo(mesEnCurso, [])
  const { vigencias, actual, cargando: cargandoVigencias } = useVigencias()
  // undefined = todavía no se decidió; '' = fechas libres.
  const [vigenciaSel, setVigenciaSel] = useState<string | undefined>(undefined)
  const vigenciaId = vigenciaSel ?? actual?._id ?? ''
  const vigencia = vigencias.find(v => v._id === vigenciaId) ?? null
  const [desde, setDesde] = useState(inicial.desde)
  const [hasta, setHasta] = useState(inicial.hasta)
  const [por, setPor] = useState<'pago' | 'verificacion'>('pago')
  const [gestor, setGestor] = useState('')
  const [filial, setFilial] = useState('')
  const [plataforma, setPlataforma] = useState('')
  const [dim, setDim] = useState<Dimension>('gestor')
  const [abierto, setAbierto] = useState<string | null>(null)
  const [filas, setFilas] = useState<FilaRecaudo[]>([])
  const [asignadas, setAsignadas] = useState<CuentaAsignada[]>([])
  const [soloPropios, setSoloPropios] = useState(false)
  const [cargando, setCargando] = useState(true)
  // Sólo pinta la última consulta pedida.
  const pedido = useRef(0)

  const cargar = useCallback(async () => {
    if (cargandoVigencias) return
    const d = vigencia ? vigencia.primerDia : desde
    const h = vigencia ? vigencia.ultimoDia : hasta
    if (!d || !h) return
    const n = ++pedido.current
    setCargando(true)
    try {
      const q = new URLSearchParams({ desde: d, hasta: h, por })
      if (vigencia) q.set('vigenciaId', vigencia._id)
      const r = await api.get<{ filas: FilaRecaudo[]; soloPropios: boolean; asignadas: CuentaAsignada[] }>(`/api/postgres/recaudos/informes/recaudo?${q}`)
      if (n !== pedido.current) return
      setFilas(r.filas)
      setAsignadas(r.asignadas || [])
      setSoloPropios(r.soloPropios)
    } catch (e) {
      if (n === pedido.current) { setFilas([]); handleApiError(e) }
    } finally {
      if (n === pedido.current) setCargando(false)
    }
  }, [desde, hasta, por, vigencia, cargandoVigencias])

  useEffect(() => { cargar() }, [cargar])
  useEffect(() => { setAbierto(null) }, [dim, desde, hasta, por, gestor, filial, plataforma, vigenciaId])

  const opciones = useMemo(() => {
    const unicas = (d: Dimension) => Array.from(new Set(filas.map(f => grupoDe(f, d)))).sort((a, b) => a.localeCompare(b, 'es'))
    return {
      gestor: unicas('gestor').filter(g => g !== LINEA_INSCRIPCIONES),
      filial: unicas('filial'),
      plataforma: unicas('plataforma'),
    }
  }, [filas])

  const visibles = useMemo(() => filas.filter(f =>
    (!gestor || grupoDe(f, 'gestor') === gestor) &&
    (!filial || grupoDe(f, 'filial') === filial) &&
    (!plataforma || grupoDe(f, 'plataforma') === plataforma)
  ), [filas, gestor, filial, plataforma])

  const totales = useMemo(() => totalizar(visibles), [visibles])
  /**
   * Cuentas por gestor. "Pagó" lo calcula el servidor sobre el titular (sin importar
   * qué gestor registró el pago) y con la extensión de su gestor; aquí sólo se
   * respetan filial y plataforma.
   */
  const cuentas = useMemo(() => {
    if (dim !== 'gestor') return null
    return cuentasPorGestor(asignadas, { filial, plataforma })
  }, [dim, asignadas, filial, plataforma])

  /** Gestores con cuentas pero sin pagos en el período: son los que más pendientes tienen. */
  const grupos = useMemo(() => {
    const g: Grupo[] = agrupar(visibles, dim)
    if (dim !== 'gestor' || !cuentas) return g
    const hay = new Set(g.map(x => x.nombre))
    const vacios: Grupo[] = Array.from(cuentas.keys())
      .filter(n => !hay.has(n) && (!gestor || gestor === n))
      .map(nombre => ({ nombre, filas: [], pagos: 0, verificado: 0, porVerificar: 0, total: 0, automatico: 0, descuento: 0 }))
    if (!vacios.length) return g
    const linea = g.filter(x => x.nombre === LINEA_INSCRIPCIONES)
    return [...g.filter(x => x.nombre !== LINEA_INSCRIPCIONES), ...vacios.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')), ...linea]
  }, [visibles, dim, cuentas, gestor])
  const etiquetaDim = DIMENSIONES.find(d => d.key === dim)!.label
  const archivo = `${vigencia ? vigencia.primerDia : desde}_${vigencia ? vigencia.ultimoDia : hasta}_por_fecha_de_${por}`

  const descargarResumen = () => exportToExcel(grupos, [
    { header: etiquetaDim, accessor: g => g.nombre },
    ...(cuentas ? [
      { header: 'Cuentas asignadas', accessor: (g: Grupo) => cuentas.get(g.nombre)?.asignadas ?? '' },
      { header: 'Pagas', accessor: (g: Grupo) => cuentas.get(g.nombre)?.pagas ?? '' },
      { header: 'Pendientes', accessor: (g: Grupo) => cuentas.get(g.nombre)?.pendientes ?? '' },
      { header: 'Opcionales sin pagar', accessor: (g: Grupo) => cuentas.get(g.nombre)?.opcionales ?? '' },
    ] : []),
    { header: 'Pagos', accessor: g => g.pagos },
    { header: 'Verificado', accessor: g => g.verificado },
    { header: 'Por verificar', accessor: g => g.porVerificar },
    { header: 'Total registrado', accessor: g => g.total },
    { header: 'Del verificado, automático', accessor: g => g.automatico },
    { header: 'Descuento', accessor: g => g.descuento },
  ], `recaudo_resumen_${archivo}`, { separator: ';' })

  const descargarDetalle = () => exportToExcel(visibles, [
    { header: 'Titular', accessor: f => f.titular },
    { header: 'Documento', accessor: f => f.documento },
    { header: 'Contrato', accessor: f => f.contrato },
    { header: 'Fecha de pago', accessor: f => fecha(f.fechaPago) },
    { header: 'Fecha de verificación', accessor: f => (f.validado ? fecha(f.fechaValidacion) : '') },
    { header: 'Concepto', accessor: f => f.concepto },
    { header: 'Cuota', accessor: f => f.numCuota },
    { header: 'Monto', accessor: f => f.monto },
    { header: 'Descuento', accessor: f => f.descuento },
    { header: 'Medio de pago', accessor: f => f.medioPago },
    { header: 'Banco', accessor: f => f.banco },
    { header: 'Gestor', accessor: f => grupoDe(f, 'gestor') },
    { header: 'Filial', accessor: f => f.filial },
    { header: 'Plataforma', accessor: f => f.plataforma },
    { header: 'Estado', accessor: estadoDe },
  ], `recaudo_detalle_${archivo}`, { separator: ';' })

  const campo = 'mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white'
  const desplegable = (etiqueta: string, valor: string, cambiar: (v: string) => void, lista: string[], todos: string) => (
    <label className="text-xs text-gray-600">
      {etiqueta}
      <select value={valor} onChange={e => cambiar(e.target.value)} className={campo}>
        <option value="">{todos}</option>
        {lista.map(o => <option key={o} value={o}>{o}</option>)}
      </select>
    </label>
  )

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-gray-200 p-4 grid grid-cols-2 md:grid-cols-3 xl:grid-cols-8 gap-3">
        <SelectorVigencia vigencias={vigencias} valor={vigenciaId} cambiar={setVigenciaSel} />
        <label className="text-xs text-gray-600">
          Desde
          <input type="date" value={vigencia ? vigencia.primerDia : desde} disabled={!!vigencia}
            onChange={e => setDesde(e.target.value)} className={campo} />
        </label>
        <label className="text-xs text-gray-600">
          Hasta
          <input type="date" value={vigencia ? vigencia.ultimoDia : hasta} disabled={!!vigencia}
            onChange={e => setHasta(e.target.value)} className={campo} />
        </label>
        <label className="text-xs text-gray-600">
          Ver por
          <select value={por} onChange={e => setPor(e.target.value as 'pago' | 'verificacion')} className={campo}>
            <option value="pago">Fecha de pago</option>
            <option value="verificacion">Fecha de verificación</option>
          </select>
        </label>
        {!soloPropios && desplegable('Gestor', gestor, setGestor, opciones.gestor, 'Todos')}
        {desplegable('Filial', filial, setFilial, opciones.filial, 'Todas')}
        {desplegable('Plataforma', plataforma, setPlataforma, opciones.plataforma, 'Todas')}
      </div>

      {vigencia && (
        <p className="text-xs text-gray-500">
          Vigencia {etiquetaVigenciaRecaudo(vigencia)}: del {rangoVigencia(vigencia).replace(' – ', ' (00:00) al ')} (24:00).
          {vigencia.extensiones.length > 0 && (
            <> Cobro extendido: {vigencia.extensiones.map(e => `${e.gestorNombre || 'gestor'} hasta el ${e.ultimoDia.slice(0, 10).split('-').reverse().join('/')}`).join(' · ')}.</>
          )}
        </p>
      )}
      {soloPropios && (
        <p className="text-sm text-gray-500">Ves solo los pagos de cuota registrados a tu nombre.</p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
          <p className="text-xs font-semibold uppercase text-emerald-700">Verificado</p>
          <p className="text-2xl font-bold text-emerald-900">{dinero(totales.verificado)}</p>
          {totales.automatico > 0 && (
            <p className="text-xs text-emerald-800">Incluye {dinero(totales.automatico)} de verificación automática</p>
          )}
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
          <p className="text-xs font-semibold uppercase text-amber-700">Por verificar</p>
          <p className="text-2xl font-bold text-amber-900">{por === 'verificacion' ? '—' : dinero(totales.porVerificar)}</p>
          {por === 'verificacion' && <p className="text-xs text-amber-800">No tiene fecha de verificación</p>}
        </div>
        <div className="rounded-xl border border-purple-200 bg-purple-50 p-4">
          <p className="text-xs font-semibold uppercase text-purple-700">Total registrado</p>
          <p className="text-2xl font-bold text-purple-900">{dinero(totales.total)}</p>
          <p className="text-xs text-purple-800">
            {totales.pagos} pago(s){totales.descuento > 0 ? ` · descuentos aparte: ${dinero(totales.descuento)}` : ''}
          </p>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-gray-200">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-gray-100">
          <label className="text-sm text-gray-600 flex items-center gap-2">
            Agrupar por
            <select value={dim} onChange={e => setDim(e.target.value as Dimension)}
              className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm bg-white">
              {DIMENSIONES.map(d => <option key={d.key} value={d.key}>{d.label}</option>)}
            </select>
          </label>
          <PermissionGuard permission={RecaudosPermission.INFORMES_EXPORTAR}>
            <div className="flex gap-2">
              <button type="button" onClick={descargarResumen} disabled={!grupos.length}
                className="px-3 py-2 text-sm font-medium text-white bg-green-600 rounded-lg hover:bg-green-700 disabled:opacity-40">
                CSV resumen
              </button>
              <button type="button" onClick={descargarDetalle} disabled={!visibles.length}
                className="px-3 py-2 text-sm font-medium text-green-700 border border-green-600 rounded-lg hover:bg-green-50 disabled:opacity-40">
                CSV detalle
              </button>
            </div>
          </PermissionGuard>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="px-4 py-2 text-left">{etiquetaDim}</th>
                {cuentas && <th className="px-4 py-2 text-right" title="Cuentas asignadas que registraron al menos una cuota en el período">Pagas</th>}
                {cuentas && <th className="px-4 py-2 text-right" title="Cuentas asignadas sin ninguna cuota registrada en el período">Pendientes</th>}
                <th className="px-4 py-2 text-right">Pagos</th>
                <th className="px-4 py-2 text-right">Verificado</th>
                <th className="px-4 py-2 text-right">Por verificar</th>
                <th className="px-4 py-2 text-right">Total registrado</th>
                <th className="px-4 py-2 text-right">Descuento</th>
              </tr>
            </thead>
            <tbody>
              {cargando && <tr><td colSpan={8} className="px-4 py-8 text-center text-gray-400">Cargando…</td></tr>}
              {!cargando && !grupos.length && (
                <tr><td colSpan={8} className="px-4 py-8 text-center text-gray-400">No hay pagos en el período.</td></tr>
              )}
              {!cargando && grupos.map(g => (
                <Fragment key={g.nombre}>
                  <tr className="border-t border-gray-100 hover:bg-gray-50 cursor-pointer"
                    onClick={() => setAbierto(abierto === g.nombre ? null : g.nombre)}>
                    <td className="px-4 py-2 font-medium text-gray-900">
                      <button type="button" aria-expanded={abierto === g.nombre} className="text-left">
                        <span className="inline-block w-4 text-gray-400">{abierto === g.nombre ? '▾' : '▸'}</span>
                        {g.nombre}
                        {cuentas?.get(g.nombre) && (
                          <span className="block pl-4 text-xs font-normal text-gray-500">
                            {cuentas.get(g.nombre)!.asignadas} cuenta{cuentas.get(g.nombre)!.asignadas === 1 ? '' : 's'} asignada{cuentas.get(g.nombre)!.asignadas === 1 ? '' : 's'}
                          </span>
                        )}
                      </button>
                    </td>
                    {cuentas && (
                      <td className="px-4 py-2 text-right tabular-nums text-emerald-700">{cuentas.get(g.nombre)?.pagas ?? '—'}</td>
                    )}
                    {cuentas && (
                      <td className="px-4 py-2 text-right tabular-nums text-amber-700 font-semibold">
                        {cuentas.get(g.nombre)?.pendientes ?? '—'}
                        {!!cuentas.get(g.nombre)?.opcionales && (
                          <span className="block text-[11px] font-normal text-gray-500" title="Contratos nuevos creados en la ventana opcional de la vigencia: todavía no les toca pagar">
                            +{cuentas.get(g.nombre)!.opcionales} opcionales
                          </span>
                        )}
                      </td>
                    )}
                    <td className="px-4 py-2 text-right tabular-nums">{g.pagos}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-emerald-700 font-semibold">{dinero(g.verificado)}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-amber-700">{dinero(g.porVerificar)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{dinero(g.total)}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-gray-500">{g.descuento ? dinero(g.descuento) : '—'}</td>
                  </tr>
                  {abierto === g.nombre && (
                    <tr>
                      <td colSpan={8} className="bg-gray-50 px-4 py-3">
                        <div className="max-h-96 overflow-auto rounded-lg border border-gray-200 bg-white">
                          <table className="min-w-full text-xs">
                            <thead className="bg-gray-100 text-gray-500 sticky top-0">
                              <tr>
                                {['Titular', 'Contrato', 'Fecha de pago', 'Verificado el', 'Concepto', 'Monto', 'Medio de pago', 'Estado']
                                  .map(h => <th key={h} className="px-3 py-2 text-left">{h}</th>)}
                              </tr>
                            </thead>
                            <tbody>
                              {g.filas.map(f => (
                                <tr key={f.id} className="border-t border-gray-100">
                                  <td className="px-3 py-1.5">
                                    <a href={`/person/${f.idPeople}?tab=financiera`} target="_blank" rel="noopener noreferrer"
                                      className="text-blue-600 hover:underline">{f.titular || '—'}</a>
                                  </td>
                                  <td className="px-3 py-1.5 whitespace-nowrap">{f.contrato || '—'}</td>
                                  <td className="px-3 py-1.5">{fecha(f.fechaPago)}</td>
                                  <td className="px-3 py-1.5">{f.validado ? fecha(f.fechaValidacion) : '—'}</td>
                                  <td className="px-3 py-1.5">{f.concepto === 'Cuota' && f.numCuota ? `Cuota ${f.numCuota}` : f.concepto}</td>
                                  <td className="px-3 py-1.5 text-right tabular-nums">{dinero(f.monto)}</td>
                                  <td className="px-3 py-1.5">{f.medioPago?.trim() || '—'}</td>
                                  <td className={`px-3 py-1.5 whitespace-nowrap ${f.validado ? 'text-emerald-700' : 'text-amber-700'}`}>{estadoDe(f)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
