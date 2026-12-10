'use client'

import { Fragment, useEffect, useMemo, useState } from 'react'
import { exportToExcel } from '@/lib/export-excel'
import { ALERTAS, type Alerta } from '@/lib/informe-auditoria'
import type { PagoAuditado, PagoEliminado } from '@/services/informe-auditoria.service'
import { dinero, fecha, CAMPO, unicos, useInforme, Desplegable, BotonCsv, Tarjeta, EnlaceTitular } from './informes-ui'

type Vista = 'sinVerificar' | 'sinFactura' | 'realizados' | 'titular' | 'eliminados'
const VISTAS: [Vista, string][] = [
  ['sinVerificar', 'Sin verificar'], ['sinFactura', 'Pendientes de factura'], ['realizados', 'Pagos realizados'],
  ['titular', 'Auditoría por titular'], ['eliminados', 'Pagos eliminados'],
]
const POR_PAGINA = 100

const cuotaDe = (p: PagoAuditado) => (p.concepto === 'Cuota' && p.numCuota ? `Cuota ${p.numCuota}` : p.concepto)
const verificacion = (p: PagoAuditado) =>
  !p.validado ? 'Sin verificar' : p.automatica ? 'Automática' : `${fecha(p.fechaValidacion)} · ${p.validadoPor || '—'}`

function porTitular(pagos: PagoAuditado[], eliminados: PagoEliminado[]) {
  const m = new Map<string, PagoAuditado[]>()
  for (const p of pagos) { const l = m.get(p.idPeople); if (l) l.push(p); else m.set(p.idPeople, [p]) }
  return Array.from(m, ([id, lista]) => {
    const verificados = lista.filter(p => p.validado)
    const suma = (l: PagoAuditado[]) => l.reduce((a, p) => a + p.monto, 0)
    return {
      id,
      titular: lista[0].titular,
      contrato: lista[0].contrato,
      lista,
      registrados: lista.length,
      montoRegistrado: suma(lista),
      verificados: verificados.length,
      montoVerificado: suma(verificados),
      diferencia: suma(lista) - suma(verificados),
      alertas: lista.reduce((a, p) => a + p.alertas.length, 0),
      eliminados: eliminados.filter(e => e.idPeople === id).length,
    }
  }).sort((a, b) => b.diferencia - a.diferencia || b.alertas - a.alertas)
}

function Pagos({ pagos }: { pagos: PagoAuditado[] }) {
  return (
    <table className="min-w-full text-xs">
      <thead className="bg-gray-50 uppercase text-gray-500">
        <tr>{['Titular', 'Fecha de pago', 'Concepto', 'Monto', 'Registrado', 'Verificado', 'Factura', 'Compr.', 'Alertas']
          .map(h => <th key={h} className="px-3 py-2 text-left">{h}</th>)}</tr>
      </thead>
      <tbody>
        {pagos.map(p => (
          <tr key={p.id} className="border-t border-gray-100 align-top">
            <td className="px-3 py-1.5"><EnlaceTitular id={p.idPeople} nombre={p.titular} /><div className="text-gray-500">{p.contrato}</div></td>
            <td className="px-3 py-1.5">{fecha(p.fechaPago)}</td>
            <td className="px-3 py-1.5">{cuotaDe(p)}</td>
            <td className="px-3 py-1.5 text-right tabular-nums">{dinero(p.monto)}</td>
            <td className="px-3 py-1.5">{fecha(p.creado)}<div className="text-gray-500">{p.registradoPor || '—'}</div></td>
            <td className={`px-3 py-1.5 ${p.validado ? '' : 'text-amber-700 font-semibold'}`}>{verificacion(p)}</td>
            <td className="px-3 py-1.5">{p.factura || '—'}</td>
            <td className="px-3 py-1.5">{p.comprobantes}</td>
            <td className="px-3 py-1.5">
              <div className="flex flex-wrap gap-1">
                {p.alertas.map(a => <span key={a} className="rounded-full bg-red-50 text-red-700 px-2 py-0.5">{ALERTAS[a]}</span>)}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export default function InformeAuditoria() {
  const [desde, setDesde] = useState('')
  const [hasta, setHasta] = useState('')
  const [gestor, setGestor] = useState('')
  const [buscar, setBuscar] = useState('')
  const [alerta, setAlerta] = useState<Alerta | ''>('')
  const [vista, setVista] = useState<Vista>('sinVerificar')
  const [pagina, setPagina] = useState(1)
  const [abierto, setAbierto] = useState<string | null>(null)
  const { datos, cargando } = useInforme<{ pagos: PagoAuditado[]; eliminados: PagoEliminado[]; soloPropios: boolean }>(
    `/api/postgres/recaudos/informes/auditoria?desde=${desde}&hasta=${hasta}`)
  useEffect(() => { setPagina(1); setAbierto(null) }, [desde, hasta, gestor, buscar, alerta, vista])

  const { pagos, eliminados } = useMemo(() => {
    const t = buscar.trim().toLowerCase()
    const coincide = (x: { titular: string; contrato: string | null; gestor: string | null }) =>
      (!t || `${x.titular} ${x.contrato ?? ''}`.toLowerCase().includes(t)) && (!gestor || (x.gestor || 'Sin gestor') === gestor)
    return {
      pagos: (datos?.pagos ?? []).filter(coincide),
      eliminados: (datos?.eliminados ?? []).filter(coincide),
    }
  }, [datos, buscar, gestor])

  const sinVerificar = pagos.filter(p => !p.validado)
  const sinFactura = pagos.filter(p => p.validado && !p.factura)
  const conAlerta = (l: PagoAuditado[]) => (alerta ? l.filter(p => p.alertas.includes(alerta)) : l)
  const lista = conAlerta(vista === 'sinVerificar' ? sinVerificar : vista === 'sinFactura' ? sinFactura : pagos)
  const titulares = vista === 'titular' ? porTitular(pagos, eliminados).filter(g => !alerta || g.lista.some(p => p.alertas.includes(alerta))) : []
  const filas = vista === 'titular' ? titulares.length : vista === 'eliminados' ? eliminados.length : lista.length
  const paginas = Math.max(1, Math.ceil(filas / POR_PAGINA))
  const corte = <T,>(l: T[]) => l.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA)
  const suma = (l: { monto: number }[]) => dinero(l.reduce((a, p) => a + p.monto, 0))

  const descargar = () => {
    const nombre = `auditoria_${vista}`
    if (vista === 'eliminados') {
      return exportToExcel(eliminados, [
        { header: 'Eliminado el', accessor: e => fecha(e.eliminadoEn) },
        { header: 'Eliminado por', accessor: e => e.eliminadoPor },
        { header: 'Motivo', accessor: e => e.motivo },
        { header: 'Titular', accessor: e => e.titular },
        { header: 'Contrato', accessor: e => e.contrato },
        { header: 'Gestor', accessor: e => e.gestor },
        { header: 'Fecha de pago', accessor: e => fecha(e.fechaPago) },
        { header: 'Cuota', accessor: e => e.numCuota },
        { header: 'Monto', accessor: e => e.monto },
        { header: 'Estaba verificado', accessor: e => (e.estabaVerificado ? 'Sí' : 'No') },
      ], nombre, { separator: ';' })
    }
    if (vista === 'titular') {
      return exportToExcel(titulares, [
        { header: 'Titular', accessor: g => g.titular },
        { header: 'Contrato', accessor: g => g.contrato },
        { header: 'Pagos registrados', accessor: g => g.registrados },
        { header: 'Monto registrado', accessor: g => g.montoRegistrado },
        { header: 'Pagos verificados', accessor: g => g.verificados },
        { header: 'Monto verificado', accessor: g => g.montoVerificado },
        { header: 'Diferencia', accessor: g => g.diferencia },
        { header: 'Alertas', accessor: g => g.alertas },
        { header: 'Pagos eliminados', accessor: g => g.eliminados },
      ], nombre, { separator: ';' })
    }
    return exportToExcel(lista, [
      { header: 'Titular', accessor: p => p.titular },
      { header: 'Contrato', accessor: p => p.contrato },
      { header: 'Gestor', accessor: p => p.gestor },
      { header: 'Fecha de pago', accessor: p => fecha(p.fechaPago) },
      { header: 'Concepto', accessor: cuotaDe },
      { header: 'Monto', accessor: p => p.monto },
      { header: 'Medio de pago', accessor: p => p.medioPago },
      { header: 'Referencia', accessor: p => p.referencia },
      { header: 'Registrado el', accessor: p => fecha(p.creado) },
      { header: 'Registrado por', accessor: p => p.registradoPor },
      { header: 'Verificación', accessor: verificacion },
      { header: 'Factura', accessor: p => p.factura },
      { header: 'Comprobantes', accessor: p => p.comprobantes },
      { header: 'Alertas', accessor: p => p.alertas.map(a => ALERTAS[a]).join(' | ') },
    ], nombre, { separator: ';' })
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-gray-200 p-4 grid grid-cols-2 md:grid-cols-5 gap-3">
        <label className="text-xs text-gray-600">Fecha de pago desde
          <input type="date" value={desde} onChange={e => setDesde(e.target.value)} className={CAMPO} />
        </label>
        <label className="text-xs text-gray-600">Hasta
          <input type="date" value={hasta} onChange={e => setHasta(e.target.value)} className={CAMPO} />
        </label>
        <label className="text-xs text-gray-600">Titular o contrato
          <input value={buscar} onChange={e => setBuscar(e.target.value)} className={CAMPO} />
        </label>
        {!datos?.soloPropios && <Desplegable etiqueta="Gestor" valor={gestor} cambiar={setGestor} lista={unicos(pagos.map(p => p.gestor).concat(gestor || []), 'Sin gestor')} todos="Todos" />}
        <label className="text-xs text-gray-600">Alerta
          <select value={alerta} onChange={e => setAlerta(e.target.value as Alerta | '')} disabled={vista === 'eliminados'} className={CAMPO}>
            <option value="">Todas / sin filtrar</option>
            {(Object.keys(ALERTAS) as Alerta[]).map(a => (
              <option key={a} value={a}>{ALERTAS[a]} ({pagos.filter(p => p.alertas.includes(a)).length})</option>
            ))}
          </select>
        </label>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Tarjeta titulo="Sin verificar" valor={String(sinVerificar.length)} detalle={suma(sinVerificar)} tono="ambar" />
        <Tarjeta titulo="Pendientes de factura" valor={String(sinFactura.length)} detalle={suma(sinFactura)} tono="morado" />
        <Tarjeta titulo="Pagos realizados" valor={String(pagos.length)} detalle={suma(pagos)} tono="verde" />
        <Tarjeta titulo="Pagos eliminados" valor={String(eliminados.length)} detalle={suma(eliminados)} tono="rojo" />
      </div>

      <div className="bg-white rounded-xl border border-gray-200">
        <div className="flex flex-wrap justify-between items-center gap-3 p-4 border-b border-gray-100">
          <div className="inline-flex flex-wrap rounded-lg border border-gray-200 p-1 text-sm">
            {VISTAS.map(([k, label]) => (
              <button key={k} type="button" onClick={() => setVista(k)}
                className={`px-3 py-1.5 rounded-md font-medium ${vista === k ? 'bg-purple-600 text-white' : 'text-gray-600 hover:bg-gray-50'}`}>
                {label}
              </button>
            ))}
          </div>
          <BotonCsv onClick={descargar} disabled={!filas}>CSV</BotonCsv>
        </div>

        <div className="overflow-x-auto">
          {cargando && <p className="p-8 text-center text-sm text-gray-400">Cargando…</p>}
          {!cargando && !filas && (
            <p className="p-8 text-center text-sm text-gray-400">
              {vista === 'eliminados' ? 'No hay pagos eliminados registrados.' : 'No hay pagos con estos filtros.'}
            </p>
          )}

          {!cargando && filas > 0 && (vista === 'sinVerificar' || vista === 'sinFactura' || vista === 'realizados') && <Pagos pagos={corte(lista)} />}

          {!cargando && filas > 0 && vista === 'titular' && (
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50 text-xs uppercase text-gray-500">
                <tr>{['Titular', 'Registrados', 'Monto registrado', 'Verificados', 'Monto verificado', 'Diferencia', 'Alertas', 'Eliminados']
                  .map((h, i) => <th key={h} className={`px-3 py-2 ${i ? 'text-right' : 'text-left'}`}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {corte(titulares).map(g => (
                  <Fragment key={g.id}>
                    <tr className="border-t border-gray-100 hover:bg-gray-50 cursor-pointer" onClick={() => setAbierto(abierto === g.id ? null : g.id)}>
                      <td className="px-3 py-2">
                        <button type="button" aria-expanded={abierto === g.id} className="text-left font-medium">
                          <span className="inline-block w-4 text-gray-400">{abierto === g.id ? '▾' : '▸'}</span>{g.titular}
                        </button>
                        <span className="text-xs text-gray-500"> · {g.contrato}</span>
                      </td>
                      <td className="px-3 py-2 text-right">{g.registrados}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{dinero(g.montoRegistrado)}</td>
                      <td className="px-3 py-2 text-right">{g.verificados}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{dinero(g.montoVerificado)}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${g.diferencia ? 'text-amber-700 font-semibold' : ''}`}>{dinero(g.diferencia)}</td>
                      <td className="px-3 py-2 text-right">{g.alertas || '—'}</td>
                      <td className={`px-3 py-2 text-right ${g.eliminados ? 'text-red-700 font-semibold' : ''}`}>{g.eliminados || '—'}</td>
                    </tr>
                    {abierto === g.id && <tr><td colSpan={8} className="bg-gray-50 p-3"><div className="bg-white rounded-lg border border-gray-200 overflow-x-auto"><Pagos pagos={g.lista} /></div></td></tr>}
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}

          {!cargando && filas > 0 && vista === 'eliminados' && (
            <table className="min-w-full text-xs">
              <thead className="bg-gray-50 uppercase text-gray-500">
                <tr>{['Eliminado', 'Titular', 'Fecha de pago', 'Cuota', 'Monto', 'Estaba verificado', 'Motivo']
                  .map(h => <th key={h} className="px-3 py-2 text-left">{h}</th>)}</tr>
              </thead>
              <tbody>
                {corte(eliminados).map(e => (
                  <tr key={e.id} className="border-t border-gray-100 align-top">
                    <td className="px-3 py-1.5">{fecha(e.eliminadoEn)}<div className="text-gray-500">{e.eliminadoPor || '—'}</div></td>
                    <td className="px-3 py-1.5"><EnlaceTitular id={e.idPeople} nombre={e.titular} /><div className="text-gray-500">{e.contrato}</div></td>
                    <td className="px-3 py-1.5">{fecha(e.fechaPago)}</td>
                    <td className="px-3 py-1.5">{e.numCuota ?? '—'}</td>
                    <td className="px-3 py-1.5 tabular-nums">{dinero(e.monto)}</td>
                    <td className="px-3 py-1.5">{e.estabaVerificado ? 'Sí' : 'No'}</td>
                    <td className="px-3 py-1.5">{e.motivo}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {paginas > 1 && (
          <div className="flex items-center justify-end gap-3 p-3 border-t border-gray-100 text-sm">
            <button type="button" disabled={pagina <= 1} onClick={() => setPagina(pagina - 1)} className="px-3 py-1 border rounded disabled:opacity-40">Anterior</button>
            <span className="text-gray-500">Página {pagina} de {paginas} · {filas} filas</span>
            <button type="button" disabled={pagina >= paginas} onClick={() => setPagina(pagina + 1)} className="px-3 py-1 border rounded disabled:opacity-40">Siguiente</button>
          </div>
        )}
      </div>
      <p className="text-xs text-gray-500">
        Una alerta señala algo para revisar, no prueba un error. Las eliminaciones y los cambios antes de verificar se
        registran desde que se publicó este informe.
      </p>
    </div>
  )
}
