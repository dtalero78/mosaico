'use client'

import { useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { exportToExcel } from '@/lib/export-excel'

/**
 * Reporte Académico › pestaña «Cursos»: lista los informes semanales (salón × semana)
 * con su estado y permite cerrarlos en DEFINITIVO, todos o algunos.
 * El cierre es por salón y semana: cerrar un renglón cierra el informe de todos sus alumnos.
 */

type Row = {
  campaign: string; curso: string; salon: string; semanaInicio: string
  guiaNombre: string | null; sesiones: number; alumnos: number; notasGuardadas: number
  estado: 'BORRADOR' | 'CERRADO_GUIA' | 'DEFINITIVO'
  cerradoAdminPor: string | null; cerradoMasivo: boolean | null
}
type Opcion = { campaign: string; curso: string; salon: string | null }

const TZ = 'America/Santiago'
const hoy = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date())
/** Lunes de hace 3 semanas: así abre con el último mes de informes. */
const desdeDefault = () => {
  const d = new Date(hoy() + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) - 21)
  return d.toISOString().slice(0, 10)
}
const llave = (r: Pick<Row, 'campaign' | 'curso' | 'salon' | 'semanaInicio'>) => `${r.campaign}|${r.curso}|${r.salon}|${r.semanaInicio}`
const fmtSemana = (lunes: string) => {
  const ini = new Date(lunes + 'T12:00:00Z')
  const fin = new Date(ini.getTime() + 6 * 86400000)
  const f = (d: Date) => d.toLocaleDateString('es', { day: '2-digit', month: 'short', timeZone: 'UTC' })
  return `${f(ini)} – ${f(fin)}`
}
const ESTADO_META: Record<string, { label: string; cls: string }> = {
  SIN_EMPEZAR: { label: 'Sin empezar', cls: 'bg-red-100 text-red-700' },
  BORRADOR: { label: 'Borrador', cls: 'bg-amber-100 text-amber-800' },
  CERRADO_GUIA: { label: 'Cerrado por guía', cls: 'bg-blue-100 text-blue-700' },
  DEFINITIVO: { label: 'Definitivo', cls: 'bg-emerald-100 text-emerald-700' },
}
const estadoVisible = (r: Row) => (r.estado === 'BORRADOR' && !r.notasGuardadas ? 'SIN_EMPEZAR' : r.estado)

export default function ReporteAcademicoCursosTab() {
  const [f, setF] = useState({ campaign: '', curso: '', salon: '', startDate: desdeDefault(), endDate: hoy(), estado: 'ABIERTOS' })
  const [rows, setRows] = useState<Row[]>([])
  const [opciones, setOpciones] = useState<Opcion[]>([])
  const [truncado, setTruncado] = useState(false)
  const [loading, setLoading] = useState(false)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [modal, setModal] = useState<{ masivo: boolean; enviando: boolean } | null>(null)

  const load = async (filtros = f) => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({ startDate: filtros.startDate, endDate: filtros.endDate })
      if (filtros.campaign) qs.set('campaign', filtros.campaign)
      if (filtros.curso) qs.set('curso', filtros.curso)
      if (filtros.salon) qs.set('salon', filtros.salon)
      const r = await fetch(`/api/postgres/reports/academico/reporte-academico/cursos?${qs}`, { cache: 'no-store' })
      const j = await r.json()
      if (!r.ok || !j?.success) throw new Error(j?.error || `Error ${r.status}`)
      setRows(j.rows); setOpciones(j.opciones || []); setTruncado(!!j.truncado); setSel(new Set())
    } catch (e: any) {
      toast.error(e?.message || 'No se pudo cargar'); setRows([])
    } finally { setLoading(false) }
  }
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Filtros en cascada: campaña → curso → salón.
  const campaigns = useMemo(() => Array.from(new Set(opciones.map(o => o.campaign))).sort().reverse(), [opciones])
  const cursos = useMemo(() => Array.from(new Set(opciones.filter(o => !f.campaign || o.campaign === f.campaign).map(o => o.curso))).sort(), [opciones, f.campaign])
  const salones = useMemo(() => Array.from(new Set(opciones
    .filter(o => (!f.campaign || o.campaign === f.campaign) && (!f.curso || o.curso === f.curso))
    .map(o => o.salon).filter(Boolean) as string[])).sort(), [opciones, f.campaign, f.curso])

  const visibles = useMemo(() => rows.filter(r =>
    f.estado === 'TODOS' ? true : f.estado === 'ABIERTOS' ? r.estado !== 'DEFINITIVO' : estadoVisible(r) === f.estado), [rows, f.estado])
  const seleccionables = visibles.filter(r => r.estado !== 'DEFINITIVO')
  const nSel = seleccionables.filter(r => sel.has(llave(r))).length
  const alumnosSel = seleccionables.filter(r => sel.has(llave(r))).reduce((a, r) => a + (r.alumnos || 0), 0)

  const toggle = (k: string) => setSel(p => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n })
  const toggleTodos = () => setSel(p => {
    const n = new Set(p)
    if (nSel === seleccionables.length) seleccionables.forEach(r => n.delete(llave(r)))
    else seleccionables.forEach(r => n.add(llave(r)))
    return n
  })

  const cerrar = async () => {
    if (!modal) return
    const items = seleccionables.filter(r => sel.has(llave(r)))
      .map(r => ({ campaign: r.campaign, curso: r.curso, salon: r.salon, semanaInicio: r.semanaInicio }))
    setModal({ ...modal, enviando: true })
    try {
      const r = await fetch('/api/postgres/reports/academico/reporte-academico/cursos', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items, masivo: modal.masivo }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j?.success) throw new Error(j?.details || j?.error || `Error ${r.status}`)
      toast.success(`${j.cerrados} informe(s) cerrados en definitivo` + (j.omitidos ? ` · ${j.omitidos} ya lo estaban` : ''))
      setModal(null)
      await load()
    } catch (e: any) {
      toast.error(e?.message || 'No se pudo cerrar', { duration: 7000 })
      setModal(m => (m ? { ...m, enviando: false } : m))
    }
  }

  const exportar = () => exportToExcel(visibles.map(r => ({ ...r, semana: fmtSemana(r.semanaInicio), estadoTxt: ESTADO_META[estadoVisible(r)].label })), [
    { key: 'semana', header: 'Semana' }, { key: 'campaign', header: 'Campaña' }, { key: 'curso', header: 'Curso' },
    { key: 'salon', header: 'Salón' }, { key: 'guiaNombre', header: 'Guía' }, { key: 'alumnos', header: 'Alumnos' },
    { key: 'sesiones', header: 'Sesiones' }, { key: 'notasGuardadas', header: 'Valoraciones guardadas' }, { key: 'estadoTxt', header: 'Estado' },
  ] as any, 'reporte_academico_cursos')

  const inp = 'border border-gray-300 rounded-lg px-3 py-2 text-sm'
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 bg-white border border-gray-200 rounded-xl p-4 shadow-sm">
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-500 uppercase">Campaña
          <select value={f.campaign} onChange={e => setF({ ...f, campaign: e.target.value, curso: '', salon: '' })} className={`${inp} min-w-[170px] normal-case`}>
            <option value="">Todas</option>{campaigns.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-500 uppercase">Curso
          <select value={f.curso} onChange={e => setF({ ...f, curso: e.target.value, salon: '' })} className={`${inp} min-w-[130px] normal-case`}>
            <option value="">Todos</option>{cursos.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-500 uppercase">Salón
          <select value={f.salon} onChange={e => setF({ ...f, salon: e.target.value })} className={`${inp} min-w-[90px] normal-case`}>
            <option value="">Todos</option>{salones.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-500 uppercase">Semana desde
          <input type="date" value={f.startDate} onChange={e => setF({ ...f, startDate: e.target.value })} className={inp} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-500 uppercase">Hasta
          <input type="date" value={f.endDate} onChange={e => setF({ ...f, endDate: e.target.value })} className={inp} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-500 uppercase">Estado
          <select value={f.estado} onChange={e => setF({ ...f, estado: e.target.value })} className={`${inp} normal-case`}>
            <option value="ABIERTOS">Sin cierre definitivo</option>
            <option value="SIN_EMPEZAR">Sin empezar</option>
            <option value="BORRADOR">Borrador</option>
            <option value="CERRADO_GUIA">Cerrado por guía</option>
            <option value="DEFINITIVO">Definitivo</option>
            <option value="TODOS">Todos</option>
          </select>
        </label>
        <button type="button" onClick={() => load()} disabled={loading}
          className="px-4 py-2 rounded-lg bg-purple-700 text-white text-sm font-medium hover:bg-purple-800 disabled:opacity-50">
          {loading ? 'Cargando…' : 'Aplicar'}
        </button>
        <button type="button" onClick={exportar} disabled={!visibles.length}
          className="px-4 py-2 rounded-lg border border-gray-300 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50">Exportar CSV</button>
      </div>

      {truncado && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-sm text-amber-900">
          Hay más informes de los que se muestran: acota la campaña o las fechas.
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-gray-600">
          <b>{visibles.length}</b> informe(s) · cada renglón es el informe de un salón en una semana; cerrarlo lo cierra para todos sus alumnos.
        </p>
        {nSel > 0 && (
          <div className="flex items-center gap-2">
            <span className="text-sm text-gray-700"><b>{nSel}</b> seleccionado(s) · {alumnosSel} alumno(s)</span>
            <button type="button" onClick={() => setSel(new Set())} className="px-3 py-1.5 text-sm border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50">Limpiar</button>
            <button type="button" onClick={() => setModal({ masivo: false, enviando: false })}
              className="px-3 py-1.5 text-sm bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 font-medium">
              ✅ Cerrar informes ({nSel})
            </button>
          </div>
        )}
      </div>

      <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
        {loading ? <p className="p-8 text-center text-sm text-gray-400">Cargando…</p> : !visibles.length ? (
          <p className="p-8 text-center text-sm text-gray-500">No hay informes con estos filtros.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr className="text-xs text-gray-500 uppercase">
                <th className="px-3 py-2 w-10">
                  <input type="checkbox" aria-label="Marcar todos" title="Marcar todos los visibles sin cierre definitivo"
                    disabled={!seleccionables.length}
                    checked={seleccionables.length > 0 && nSel === seleccionables.length}
                    ref={el => { if (el) el.indeterminate = nSel > 0 && nSel < seleccionables.length }}
                    onChange={toggleTodos} className="h-4 w-4 rounded border-gray-300 text-emerald-600" />
                </th>
                <th className="text-left font-medium px-3 py-2">Semana</th>
                <th className="text-left font-medium px-3 py-2">Campaña · Curso · Salón</th>
                <th className="text-left font-medium px-3 py-2">Guía</th>
                <th className="text-center font-medium px-3 py-2">Alumnos</th>
                <th className="text-center font-medium px-3 py-2">Sesiones</th>
                <th className="text-center font-medium px-3 py-2">Valoraciones</th>
                <th className="text-left font-medium px-3 py-2">Estado</th>
              </tr>
            </thead>
            <tbody>
              {visibles.map(r => {
                const k = llave(r); const ev = estadoVisible(r); const def = r.estado === 'DEFINITIVO'
                const href = `/dashboard/academic/reporte-academico?${new URLSearchParams({ campaign: r.campaign, curso: r.curso, salon: r.salon, startDate: r.semanaInicio, endDate: r.semanaInicio })}`
                return (
                  <tr key={k} className="border-b border-gray-50 last:border-0 hover:bg-gray-50">
                    <td className="px-3 py-2">
                      <input type="checkbox" aria-label="Seleccionar informe" disabled={def}
                        checked={!def && sel.has(k)} onChange={() => toggle(k)} className="h-4 w-4 rounded border-gray-300 text-emerald-600 disabled:opacity-30" />
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{fmtSemana(r.semanaInicio)}</td>
                    <td className="px-3 py-2">
                      <a href={href} target="_blank" rel="noopener noreferrer" className="text-purple-700 hover:underline">
                        {r.campaign} · {r.curso} · Salón {r.salon}
                      </a>
                    </td>
                    <td className="px-3 py-2 text-gray-700">{r.guiaNombre || '—'}</td>
                    <td className="px-3 py-2 text-center">{r.alumnos}</td>
                    <td className="px-3 py-2 text-center">{r.sesiones}</td>
                    <td className="px-3 py-2 text-center">{r.notasGuardadas}</td>
                    <td className="px-3 py-2">
                      <span className={`inline-flex text-xs font-medium px-2 py-0.5 rounded-full ${ESTADO_META[ev].cls}`}>{ESTADO_META[ev].label}</span>
                      {def && r.cerradoMasivo && <span className="ml-1 text-[11px] text-gray-500">(en bloque)</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {modal && (
        <div className="fixed inset-0 z-[120] bg-black/50 flex items-center justify-center p-4" onClick={() => !modal.enviando && setModal(null)}>
          <div className="w-full max-w-lg bg-white rounded-xl shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-3 border-b"><h3 className="text-lg font-semibold text-gray-900">Cerrar {nSel} informe(s) en definitivo</h3></div>
            <div className="p-5 space-y-3 text-sm text-gray-700">
              <p>Afecta a <b>{alumnosSel}</b> alumno(s). Es lo mismo que «Guardar informe»: el informe ya <b>no se podrá modificar</b> y queda listo para enviarse a los apoderados.</p>
              <p className="text-gray-500">Los criterios y valoraciones guardados no cambian; lo que esté vacío queda vacío.</p>
              <label className="flex items-start gap-2 rounded-lg border border-gray-200 p-3">
                <input type="checkbox" checked={modal.masivo} onChange={e => setModal({ ...modal, masivo: e.target.checked })} className="mt-0.5 h-4 w-4" />
                <span><b>Cierre administrativo</b> — no cuenta como incumplimiento del guía en Gestión Coordinación
                  (por ejemplo, salones sin alumnos definidos). Si no se marca, cuenta como «cerrado por Coordinación».</span>
              </label>
            </div>
            <div className="px-5 py-3 border-t flex justify-end gap-2">
              <button type="button" disabled={modal.enviando} onClick={() => setModal(null)} className="px-4 py-2 text-sm border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50">Cancelar</button>
              <button type="button" onClick={cerrar} disabled={modal.enviando}
                className="px-4 py-2 text-sm bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50 font-medium">
                {modal.enviando ? 'Cerrando…' : 'Cerrar informes'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
