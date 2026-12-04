'use client'

import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { PermissionGuard } from '@/components/permissions/PermissionGuard'
import { ServicioPermission } from '@/types/permissions'
import { exportToExcel } from '@/lib/export-excel'
import ConfirmacionCell from '@/components/servicio/ConfirmacionCell'
import ResumenNivelaciones from '@/components/servicio/ResumenNivelaciones'
import { usePermissions } from '@/hooks/usePermissions'
import { estadoConfirmacion } from '@/lib/nivelacion-confirmacion'
import CruceNivelacionModal, { esCruceNivelacion, type CruceNivelacionDetalle } from '@/components/common/CruceNivelacionModal'

interface Row {
  academicaId: string
  curso: string | null
  nombre: string
  numeroId: string | null
  salon: string | null
  modulo: string | null
  leccion: string | null
  tema: string | null
  guia: string | null
  guiaId: string | null
  conteo: number
  /** Cuándo la pidió el guía. */
  fechaSolicitud: string | null
  confirmadoEn: string | null
  confirmadoPor: string | null
  bookingId: string | null
  eventoId: string | null
  eventoDia: string | null
  yaPaso: boolean
}
interface Destino { eventoId: string; dia: string; titulo: string; guia: string | null; inscritos: number; cupo: number; libres: number | null; cabe: boolean }
interface Guia { id: string; nombre: string }

/**
 * Los cierres que Servicio puede aplicar desde aquí. "Sin cierre" NO está en la
 * lista porque no es un valor guardado: es la ausencia de cierre, que es lo que
 * significa estar en esta pestaña. Por eso el desplegable arranca siempre ahí y
 * elegir cualquier otra opción cierra la nivelación y la manda al histórico.
 */
const CIERRES: Array<{ value: string; label: string; cls: string }> = [
  { value: 'NO_ASISTIO_JUSTIFICO',   label: 'No asistió — justificó',   cls: 'bg-blue-100 text-blue-700 border-blue-300' },
  { value: 'NO_ASISTIO_NO_CONTESTO', label: 'No asistió — no contestó', cls: 'bg-red-100 text-red-700 border-red-300' },
]

/**
 * Nivelaciones ya agrupadas: tienen evento y esperan que se dicte y que el guía
 * marque la asistencia. Al cerrarse pasan al Histórico.
 */
export default function NivelacionesPendientesTab({ onCount, refreshKey = 0, onMoved }: {
  onCount?: (n: number) => void
  /** Cambia cuando otra pestaña mueve una nivelación: hay que recargar. */
  refreshKey?: number
  /** Cerrar una nivelación la manda al Histórico. */
  onMoved?: () => void
}) {
  const [curso, setCurso] = useState('')
  const [leccion, setLeccion] = useState('')
  const [guia, setGuia] = useState('')
  const [usuario, setUsuario] = useState('')
  /** Solo las que aún no se han confirmado (sin `confirmadoEn`). Filtro local, no recarga. */
  /** '' = todos; 'confirmada' | 'pendiente' (aún puede confirmar) | 'sin' (plazo vencido). */
  const [estado, setEstado] = useState('')

  const [allRows, setRows] = useState<Row[]>([])
  const [cursos, setCursos] = useState<string[]>([])
  const [lecciones, setLecciones] = useState<string[]>([])
  const [guias, setGuias] = useState<Guia[]>([])
  const [loading, setLoading] = useState(true)
  /** Fila que se está cerrando: dispara el modal de confirmación. */
  const [cerrando, setCerrando] = useState<{ row: Row; resultado: string } | null>(null)
  const [comentario, setComentario] = useState('')
  const [guardando, setGuardando] = useState(false)
  // Selección para sacar / trasladar (por agendamiento, no por alumno).
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [gestion, setGestion] = useState<null | 'sacar' | 'trasladar'>(null)
  const [motivoG, setMotivoG] = useState('')
  const [destinos, setDestinos] = useState<Destino[]>([])
  const [destinoId, setDestinoId] = useState('')
  const [cargandoDest, setCargandoDest] = useState(false)
  const [cruce, setCruce] = useState<CruceNivelacionDetalle | null>(null)
  const { hasPermission } = usePermissions()
  const canGestion = hasPermission(ServicioPermission.NIVELACIONES_GESTION)

  const fetchData = useCallback(async (f?: Record<string, string>) => {
    setLoading(true)
    try {
      const qs = new URLSearchParams()
      Object.entries(f || {}).forEach(([k, v]) => { if (v) qs.set(k, v) })
      const r = await fetch(`/api/postgres/reports/servicio/nivelaciones/pendientes?${qs}`, { cache: 'no-store' }).then(x => x.json())
      if (r.error) throw new Error(r.error)
      setRows(r.rows || [])
      setCursos(r.cursos || []); setLecciones(r.lecciones || []); setGuias(r.guias || [])
      onCount?.(r.rows?.length || 0)
    } catch (e: any) {
      toast.error(e?.message || 'Error al cargar')
    } finally {
      setLoading(false)
    }
  }, [onCount])

  useEffect(() => { fetchData() }, [fetchData])

  useEffect(() => {
    if (!refreshKey) return
    fetchData({ curso, leccion, guia })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])

  const aplicar = () => fetchData({ curso, leccion, guia, usuario })
  const borrar = () => { setCurso(''); setLeccion(''); setGuia(''); setUsuario(''); setEstado(''); fetchData() }
  // El contador de la pestaña (onCount) sigue siendo el total; esto solo acota la tabla.
  const estadoDe = (r: Row) => estadoConfirmacion({ fecha: r.fechaSolicitud, confirmadoEn: r.confirmadoEn }, new Date(), r.eventoDia)
  const rows = !estado ? allRows : allRows.filter(r => {
    const e = estadoDe(r)
    return estado === 'confirmada' ? e === 'confirmada' : estado === 'pendiente' ? e === 'abierta' : e === 'vencida'
  })
  const fmt = (iso: string | null) => iso
    ? new Date(iso).toLocaleString('es-CL', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—'
  // La fecha del evento lleva hora (hace falta para ir a la sesión); la de
  // solicitud no, así que ocupa lo justo.
  const fmtDia = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('es-CL') : '—'
  const exportar = () => {
    exportToExcel(rows, [
      { header: 'Curso', accessor: r => r.curso || '' },
      { header: 'Nombre', accessor: r => r.nombre || '' },
      { header: 'ID', accessor: r => r.numeroId || '' },
      { header: 'Salón', accessor: r => r.salon || '' },
      { header: 'Módulo', accessor: r => r.modulo || '' },
      { header: 'Lección', accessor: r => r.leccion || '' },
      { header: 'Guía', accessor: r => r.guia || '' },
      { header: 'Conteo', accessor: r => (r.conteo ?? '') },
      { header: 'Fecha asignada', accessor: r => fmt(r.eventoDia) },
      { header: 'Confirmación', accessor: r => (r.confirmadoEn ? (r.confirmadoPor === 'SERVICIO' ? 'Confirmada (Servicio)' : 'Confirmada') : 'Sin confirmar') },
      { header: 'Estado', accessor: r => (r.yaPaso ? 'Sin cierre — ya se dictó' : 'Sin cierre — programada') },
      { header: 'Fecha solicitud', accessor: r => fmtDia(r.fechaSolicitud) },
    ], 'nivelaciones-pendientes')
  }

  const confirmarCierre = async () => {
    if (!cerrando || !comentario.trim()) return
    setGuardando(true)
    try {
      const r = await fetch('/api/postgres/reports/servicio/nivelaciones/cerrar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          academicaId: cerrando.row.academicaId,
          eventoId: cerrando.row.eventoId,
          resultado: cerrando.resultado,
          comentario: comentario.trim(),
        }),
      }).then(x => x.json())
      if (r.error) throw new Error(r.error)
      toast.success(`Nivelación de ${r.nombre} cerrada · pasó al Histórico`)
      setCerrando(null); setComentario('')
      fetchData({ curso, leccion, guia })
      onMoved?.()   // ya está en el Histórico: esa pestaña también debe recargar
    } catch (e: any) {
      toast.error(e?.message || 'No se pudo cerrar la nivelación')
    } finally { setGuardando(false) }
  }

  // ── Sacar / trasladar ───────────────────────────────────────────────────────
  // Sólo las que aún no se dictan: una que ya pasó se gestiona con el cierre.
  const seleccionables = rows.filter(r => r.bookingId && !r.yaPaso)
  const alternar = (id: string) => setSel(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const todosMarcados = seleccionables.length > 0 && seleccionables.every(r => sel.has(r.bookingId as string))
  const marcarTodos = () => setSel(todosMarcados ? new Set() : new Set(seleccionables.map(r => r.bookingId as string)))
  const seleccionadas = allRows.filter(r => r.bookingId && sel.has(r.bookingId))

  const llamar = async (body: Record<string, any>) => {
    const r = await fetch('/api/postgres/reports/servicio/nivelaciones/reasignar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, bookingIds: seleccionadas.map(x => x.bookingId) }),
    })
    const j = await r.json().catch(() => ({}))
    return { ok: r.ok && !j.error, j }
  }
  const abrirGestion = async (tipo: 'sacar' | 'trasladar') => {
    setMotivoG(''); setDestinoId(''); setDestinos([]); setGestion(tipo)
    if (tipo === 'trasladar') {
      setCargandoDest(true)
      const { ok, j } = await llamar({ accion: 'destinos' })
      setCargandoDest(false)
      if (!ok) { toast.error(j.error || 'No se pudieron cargar los destinos'); setGestion(null); return }
      setDestinos(j.destinos || [])
    }
  }
  const ejecutarGestion = async (cancelarCruces = false) => {
    if (!gestion || !motivoG.trim()) return
    setGuardando(true)
    try {
      const { ok, j } = await llamar(gestion === 'sacar'
        ? { accion: 'sacar', motivo: motivoG.trim() }
        : { accion: 'trasladar', motivo: motivoG.trim(), destinoEventoId: destinoId, cancelarCruces })
      if (!ok) {
        if (esCruceNivelacion(j.detail)) { setCruce(j.detail); return }
        throw new Error(j.error || 'No se pudo completar')
      }
      toast.success(gestion === 'sacar'
        ? `${j.sacados} alumno(s) sacado(s) · vuelven a Agrupaciones con la etiqueta Reasignar`
        : `${j.trasladados} alumno(s) trasladado(s)`)
      setGestion(null); setCruce(null); setSel(new Set())
      fetchData({ curso, leccion, guia })
      onMoved?.()   // Agrupaciones también cambia
    } catch (e: any) {
      toast.error(e?.message || 'No se pudo completar')
    } finally { setGuardando(false) }
  }

  // Las que ya pasaron y siguen sin cerrarse son las que necesitan gestión.
  const vencidas = rows.filter(r => r.yaPaso).length

  return (
    <div>
      <div className="bg-white border border-gray-200 rounded-xl p-4 mb-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label htmlFor="pe-usuario" className="block text-xs font-medium text-gray-500 mb-1">Usuario</label>
            <input id="pe-usuario" type="text" value={usuario} onChange={e => setUsuario(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') aplicar() }}
              placeholder="Nombre o documento"
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
          </div>
          <div>
            <label htmlFor="pe-curso" className="block text-xs font-medium text-gray-500 mb-1">Curso</label>
            <select id="pe-curso" value={curso} onChange={e => setCurso(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
              <option value="">Todos</option>{cursos.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="pe-leccion" className="block text-xs font-medium text-gray-500 mb-1">Lección</label>
            <select id="pe-leccion" value={leccion} onChange={e => setLeccion(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
              <option value="">Todas</option>{lecciones.map(l => <option key={l} value={l}>{l}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="pe-estado" className="block text-xs font-medium text-gray-500 mb-1">Estado</label>
            <select id="pe-estado" value={estado} onChange={e => setEstado(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
              <option value="">Todos</option>
              <option value="confirmada">Confirmadas</option>
              <option value="pendiente">Pendiente</option>
              <option value="sin">Sin confirmar</option>
            </select>
          </div>
          <div>
            <label htmlFor="pe-guia" className="block text-xs font-medium text-gray-500 mb-1">Guía</label>
            <select id="pe-guia" value={guia} onChange={e => setGuia(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
              <option value="">Todos</option>{guias.map(g => <option key={g.id} value={g.id}>{g.nombre}</option>)}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 mt-4">
          <button type="button" onClick={aplicar} disabled={loading}
            className="px-4 py-2 text-sm bg-primary-600 text-white rounded-lg hover:bg-primary-700 disabled:opacity-50 font-medium">Aplicar filtros</button>
          <button type="button" onClick={borrar}
            className="px-3 py-2 text-sm border border-gray-300 rounded-lg text-gray-600 hover:bg-gray-50">Borrar filtros</button>
          <PermissionGuard permission={ServicioPermission.NIVELACIONES_EXPORTAR}>
            <button type="button" onClick={exportar} disabled={!rows.length}
              className="px-3 py-2 text-sm bg-green-100 text-green-700 rounded-lg hover:bg-green-200 disabled:opacity-50 font-medium">Exportar CSV</button>
          </PermissionGuard>
          <ResumenNivelaciones rows={rows} totalLabel="Agendadas" />
          {vencidas > 0 && (
            <span className="w-full text-right text-sm font-semibold text-amber-700">{vencidas} sin marcar asistencia</span>
          )}
        </div>
      </div>

      {canGestion && sel.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 mb-3 px-4 py-3 bg-orange-50 border border-orange-200 rounded-xl">
          <span className="text-sm font-semibold text-orange-800">{sel.size} seleccionado(s)</span>
          <button type="button" onClick={() => abrirGestion('sacar')}
            className="px-3 py-1.5 text-sm font-semibold text-white bg-red-600 rounded-lg hover:bg-red-700">Sacar de la nivelación</button>
          <button type="button" onClick={() => abrirGestion('trasladar')}
            className="px-3 py-1.5 text-sm font-semibold text-white bg-primary-600 rounded-lg hover:bg-primary-700">Trasladar a otra nivelación</button>
          <button type="button" onClick={() => setSel(new Set())} className="ml-auto text-sm text-gray-600 hover:underline">Limpiar selección</button>
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-gray-200 rounded-xl p-10 text-center text-gray-400">Cargando…</div>
      ) : rows.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl p-10 text-center text-gray-400">
          {estado && allRows.length > 0
            ? 'No hay nivelaciones con ese estado y estos filtros'
            : 'No hay nivelaciones agendadas esperando que se dicten'}
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b border-gray-200">
                <tr>
                  {canGestion && (
                    <th className="px-3 py-2.5 w-8">
                      <input type="checkbox" checked={todosMarcados} onChange={marcarTodos} disabled={!seleccionables.length}
                        aria-label="Marcar todos los que se pueden mover" title="Marcar todos los que aún no se dictan" />
                    </th>
                  )}
                  {['Fecha asignada', 'Curso', 'Nombre', 'Salón', 'Módulo · Lección', 'Guía', 'Conteo', 'Confirmación', 'Estado', 'Fecha solicitud'].map(h => (
                    <th key={h} className="px-3 py-2.5 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={`${r.academicaId}-${r.eventoId}`} className={`border-b border-gray-100 hover:bg-gray-50 ${r.yaPaso ? 'bg-amber-50/40' : ''}`}>
                    {canGestion && (
                      <td className="px-3 py-2">
                        {r.bookingId && !r.yaPaso ? (
                          <input type="checkbox" checked={sel.has(r.bookingId)} onChange={() => alternar(r.bookingId as string)}
                            aria-label={`Seleccionar ${r.nombre}`} />
                        ) : null}
                      </td>
                    )}
                    <td className="px-3 py-2 text-xs text-gray-600 whitespace-nowrap">{fmt(r.eventoDia)}</td>
                    <td className="px-3 py-2 text-gray-700 whitespace-nowrap">{r.curso || '—'}</td>
                    <td className="px-3 py-2 font-medium whitespace-nowrap">
                      <button type="button"
                        // Abre la ficha directamente en el modal "Detalles de la
                        // Clase" de ESTA nivelación: llegar a la ficha y tener que
                        // buscar la fila en el historial era el paso que sobraba.
                        onClick={() => window.open(
                          `/student/${r.academicaId}${r.eventoId ? `?clase=${encodeURIComponent(r.eventoId)}` : ''}`,
                          '_blank', 'noopener,noreferrer')}
                        className="text-primary-600 hover:text-primary-800 hover:underline"
                        title="Ver la nivelación en la ficha del beneficiario">
                        {r.nombre || '—'}
                      </button>
                    </td>
                    <td className="px-3 py-2 text-gray-600">{r.salon || '—'}</td>
                    <td className="px-3 py-2 text-gray-600">
                      {r.modulo && <span className="text-gray-400">{r.modulo} · </span>}
                      <span className="font-medium text-gray-800">{r.leccion || '—'}</span>
                      {r.tema && <span className="block text-xs text-gray-400 truncate max-w-[200px]" title={r.tema}>{r.tema}</span>}
                    </td>
                    <td className="px-3 py-2 text-gray-600 whitespace-nowrap">{r.guia || '—'}</td>
                    <td className="px-3 py-2">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-700">{r.conteo}</span>
                    </td>
                    <td className="px-3 py-2">
                      <ConfirmacionCell
                        academicaId={r.academicaId}
                        fechaSolicitud={r.fechaSolicitud}
                        fechaEvento={r.eventoDia}
                        confirmadoEn={r.confirmadoEn}
                        confirmadoPor={r.confirmadoPor}
                        puedeGestionar={canGestion}
                        onConfirmed={() => fetchData({ curso, leccion, guia })}
                      />
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {/* "Sin cierre" se pinta en dos tonos: ámbar si el evento ya
                          pasó (urge gestionarla) y gris si aún no toca. Sin esa
                          distinción se perdería la señal que hoy da la columna y
                          que alimenta el contador "N sin marcar asistencia". */}
                      <div className="flex items-center gap-1">
                        <select
                          value=""
                          disabled={!canGestion}
                          onChange={(e) => {
                            const v = e.target.value
                            if (!v) return
                            setComentario('')
                            setCerrando({ row: r, resultado: v })
                            e.target.value = ''
                          }}
                          title={canGestion ? 'Cerrar la nivelación' : 'Sin permiso para cerrar'}
                          className={`px-2 py-1 rounded-lg border text-xs font-semibold disabled:opacity-60 disabled:cursor-not-allowed ${
                            r.yaPaso ? 'bg-amber-100 text-amber-800 border-amber-300' : 'bg-gray-100 text-gray-600 border-gray-300'
                          }`}
                        >
                          <option value="">Sin cierre</option>
                          {CIERRES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                        </select>
                        {r.yaPaso && r.eventoId && (
                          <button type="button"
                            onClick={() => window.open(`/sesion/${r.eventoId}`, '_blank', 'noopener,noreferrer')}
                            title="Ir a la sesión para marcar la asistencia"
                            className="text-xs text-amber-700 hover:text-amber-900">↗</button>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-xs text-gray-500 whitespace-nowrap">{fmtDia(r.fechaSolicitud)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {gestion && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-auto p-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">
              {gestion === 'sacar' ? 'Sacar de la nivelación' : 'Trasladar a otra nivelación'}
            </h3>
            <ul className="text-sm text-gray-700 mb-3 list-disc pl-5">
              {seleccionadas.map(r => <li key={r.bookingId}><strong>{r.nombre}</strong> — {fmt(r.eventoDia)}</li>)}
            </ul>
            {gestion === 'sacar' ? (
              <p className="text-sm text-gray-600 mb-3">
                Se cancelará su agendamiento a esta nivelación y volverán a <strong>Agrupaciones</strong> con la
                etiqueta <strong>Reasignar</strong>. Su solicitud y su conteo no cambian.
              </p>
            ) : (
              <div className="mb-3">
                <label htmlFor="dest" className="block text-xs font-medium text-gray-600 mb-1">Nivelación de destino</label>
                {cargandoDest ? <p className="text-sm text-gray-400">Cargando…</p> : destinos.length === 0 ? (
                  <p className="text-sm text-amber-700">No hay otra nivelación futura de este curso a la que trasladarlos.</p>
                ) : (
                  <select id="dest" value={destinoId} onChange={e => setDestinoId(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
                    <option value="">Elige la nivelación…</option>
                    {destinos.map(d => (
                      <option key={d.eventoId} value={d.eventoId} disabled={!d.cabe}>
                        {fmt(d.dia)} · {d.titulo}{d.guia ? ` · ${d.guia}` : ''} · {d.inscritos}/{d.cupo || '∞'}{d.cabe ? '' : ' (sin cupo)'}
                      </option>
                    ))}
                  </select>
                )}
                <p className="text-xs text-gray-500 mt-1">Conservan su confirmación de asistencia.</p>
              </div>
            )}
            <label htmlFor="motivo-g" className="block text-xs font-medium text-gray-600 mb-1">Motivo (obligatorio)</label>
            <textarea id="motivo-g" value={motivoG} onChange={e => setMotivoG(e.target.value)} rows={3} maxLength={500}
              placeholder="Por qué se saca o se traslada" className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm mb-4" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setGestion(null)} disabled={guardando}
                className="px-4 py-2 text-sm font-semibold text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200">Cancelar</button>
              <button type="button" onClick={() => ejecutarGestion(false)}
                disabled={guardando || !motivoG.trim() || (gestion === 'trasladar' && !destinoId)}
                className={`px-4 py-2 text-sm font-semibold text-white rounded-lg disabled:opacity-50 ${gestion === 'sacar' ? 'bg-red-600 hover:bg-red-700' : 'bg-primary-600 hover:bg-primary-700'}`}>
                {guardando ? 'Guardando…' : gestion === 'sacar' ? 'Sacar' : 'Trasladar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {cruce && (
        <CruceNivelacionModal detalle={cruce} procesando={guardando}
          onCancel={() => setCruce(null)}
          onConfirm={() => { setCruce(null); ejecutarGestion(true) }} />
      )}

      {cerrando && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">Cerrar nivelación</h3>
            <p className="text-sm text-gray-700 mb-4">
              La nivelación de <strong>{cerrando.row.nombre}</strong> se cerrará como{' '}
              <strong>{CIERRES.find(c => c.value === cerrando.resultado)?.label}</strong>.
              Pasará al <strong>Histórico</strong>, su agendamiento quedará como no asistió y el
              usuario tendrá que solicitarla de nuevo.
            </p>
            <label htmlFor="niv-com" className="block text-xs font-medium text-gray-600 mb-1">
              Comentario (obligatorio)
            </label>
            <textarea id="niv-com" value={comentario} onChange={e => setComentario(e.target.value)}
              rows={3} maxLength={500} placeholder="Qué pasó con esta nivelación"
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm mb-4" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => { setCerrando(null); setComentario('') }}
                className="px-4 py-2 text-sm font-semibold text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200">
                Cancelar
              </button>
              <button type="button" onClick={confirmarCierre} disabled={!comentario.trim() || guardando}
                className="px-4 py-2 text-sm font-semibold text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-50">
                {guardando ? 'Cerrando…' : 'Cerrar y pasar al histórico'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
