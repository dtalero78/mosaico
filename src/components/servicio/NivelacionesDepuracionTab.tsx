'use client'

import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { fmtCorte, etiquetaDuracionNivelacion } from '@/lib/nivelacion-confirmacion'

interface Alumno {
  academicaId: string
  bookingId: string
  nombre: string
  numeroId: string | null
  curso: string | null
  salon: string | null
  fechaSolicitud: string | null
}
interface Evento {
  eventoId: string
  dia: string | null
  modulo: string | null
  leccion: string | null
  guia: string | null
  duracionMin: number | null
  motivo: 'VACIO' | 'SIN_CONFIRMAR'
  corte: string
  alumnos: Alumno[]
}

const fmtDia = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('es-CL', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'

/**
 * Depuración: eventos de nivelación que no se van a dictar — vacíos, o en los
 * que nadie confirmó al vencer el plazo (viernes 12:00 o el inicio). Cancelar
 * elimina el evento (al guía le queda «Suspendida») y cada alumno vuelve a
 * Solicitudes (si se marca) o pasa al Histórico como «Cancelada sin confirmar».
 */
export default function NivelacionesDepuracionTab({ onCount, onMoved, refreshKey = 0 }: {
  onCount?: (n: number) => void
  onMoved?: () => void
  refreshKey?: number
}) {
  const [eventos, setEventos] = useState<Evento[]>([])
  const [loading, setLoading] = useState(true)
  const [cancelando, setCancelando] = useState<Evento | null>(null)
  const [devolver, setDevolver] = useState<Set<string>>(new Set())
  const [motivo, setMotivo] = useState('')
  const [confirmo, setConfirmo] = useState(false)
  const [guardando, setGuardando] = useState(false)

  const fetchData = useCallback(async () => {
    setLoading(true)
    try {
      const r = await fetch('/api/postgres/reports/servicio/nivelaciones/depuracion', { cache: 'no-store' }).then(x => x.json())
      if (r.error) throw new Error(r.error)
      setEventos(r.eventos || [])
      onCount?.(r.eventos?.length || 0)
    } catch (e: any) {
      toast.error(e?.message || 'Error al cargar Depuración')
    } finally { setLoading(false) }
  }, [onCount])

  useEffect(() => { fetchData() }, [fetchData, refreshKey])

  const abrir = (ev: Evento) => {
    setCancelando(ev); setDevolver(new Set()); setMotivo(''); setConfirmo(false)
  }
  const toggle = (id: string) => setDevolver(prev => {
    const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n
  })

  const cancelar = async () => {
    if (!cancelando) return
    setGuardando(true)
    try {
      const r = await fetch('/api/postgres/reports/servicio/nivelaciones/depuracion/cancelar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventoId: cancelando.eventoId, devolver: Array.from(devolver), motivo }),
      }).then(x => x.json())
      if (r.error) throw new Error(r.error)
      toast.success(`Evento cancelado · ${r.devueltos} a Solicitudes · ${r.cancelados} al Histórico`)
      setCancelando(null)
      fetchData()
      onMoved?.()
    } catch (e: any) {
      toast.error(e?.message || 'No se pudo cancelar')
    } finally { setGuardando(false) }
  }

  return (
    <div>
      <p className="text-sm text-gray-500 mb-4">
        Eventos de nivelación <strong>sin inscritos</strong>, o en los que <strong>ningún alumno confirmó</strong> al
        vencer el plazo (viernes 12:00, hora de Chile, o el inicio si es antes). Mientras están aquí no aparecen
        en Pendientes ni en Confirmadas.
      </p>

      <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b border-gray-200">
            <tr>
              {['Evento', 'Lección', 'Guía', 'Motivo', 'Alumnos', ''].map(h => (
                <th key={h} className="px-3 py-2.5 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide whitespace-nowrap">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={6} className="px-3 py-10 text-center text-gray-400">Cargando…</td></tr>
            ) : !eventos.length ? (
              <tr><td colSpan={6} className="px-3 py-10 text-center text-gray-400">No hay eventos para depurar</td></tr>
            ) : eventos.map(ev => (
              <tr key={ev.eventoId} className="border-b border-gray-100 align-top hover:bg-gray-50">
                <td className="px-3 py-2 whitespace-nowrap">
                  <a href={`/sesion/${ev.eventoId}`} target="_blank" rel="noopener noreferrer"
                    className="text-primary-600 hover:underline font-medium">{fmtDia(ev.dia)}</a>
                  {ev.duracionMin ? <span className="block text-xs text-gray-400">{etiquetaDuracionNivelacion(ev.duracionMin)}</span> : null}
                </td>
                <td className="px-3 py-2 text-gray-700">{[ev.modulo, ev.leccion].filter(Boolean).join(' · ') || '—'}</td>
                <td className="px-3 py-2 text-gray-600 whitespace-nowrap">{ev.guia || '—'}</td>
                <td className="px-3 py-2">
                  {ev.motivo === 'VACIO' ? (
                    <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-semibold bg-gray-100 text-gray-600">Sin inscritos</span>
                  ) : (
                    <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-700"
                      title={`El plazo venció el ${fmtCorte(ev.corte)} (hora de Chile)`}>Nadie confirmó</span>
                  )}
                </td>
                <td className="px-3 py-2 text-gray-700">
                  {ev.alumnos.length ? ev.alumnos.map(a => (
                    <span key={a.academicaId} className="block text-xs">
                      <a href={`/student/${a.academicaId}`} target="_blank" rel="noopener noreferrer" className="hover:underline">{a.nombre}</a>
                      {a.curso ? <span className="text-gray-400"> · {a.curso}{a.salon ? ` ${a.salon}` : ''}</span> : null}
                    </span>
                  )) : <span className="text-gray-400">—</span>}
                </td>
                <td className="px-3 py-2 text-right">
                  <button type="button" onClick={() => abrir(ev)}
                    className="px-3 py-1.5 text-xs font-medium bg-red-600 text-white rounded-lg hover:bg-red-700">Cancelar evento</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {cancelando && (
        <div className="fixed inset-0 z-[120] bg-black/50 flex items-center justify-center p-4" onClick={() => !guardando && setCancelando(null)}>
          <div className="w-full max-w-lg bg-white rounded-xl shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="p-5 border-b">
              <h3 className="text-lg font-semibold text-gray-900">Cancelar evento de nivelación</h3>
              <p className="text-sm text-gray-500 mt-1">
                {fmtDia(cancelando.dia)} · {[cancelando.modulo, cancelando.leccion].filter(Boolean).join(' · ')} · {cancelando.guia || 'sin guía'}
              </p>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-sm text-gray-700">
                El evento se elimina del calendario y al guía le queda como <strong>Suspendida</strong>.
              </p>
              {cancelando.alumnos.length > 0 && (
                <div>
                  <p className="text-sm font-medium text-gray-700 mb-1">
                    Marca los alumnos que vuelven a <strong>Solicitudes</strong>; los demás pasan al Histórico como
                    «Cancelada sin confirmar» (su conteo baja 1 y se pueden recuperar desde ahí).
                  </p>
                  <div className="border rounded-lg divide-y max-h-56 overflow-y-auto">
                    {cancelando.alumnos.map(a => (
                      <label key={a.academicaId} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-gray-50">
                        <input type="checkbox" checked={devolver.has(a.academicaId)} onChange={() => toggle(a.academicaId)} />
                        <span className="flex-1">{a.nombre}</span>
                        <span className={`text-xs ${devolver.has(a.academicaId) ? 'text-amber-700' : 'text-gray-400'}`}>
                          {devolver.has(a.academicaId) ? '↩ a Solicitudes' : 'al Histórico'}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              <div>
                <label htmlFor="dep-motivo" className="block text-sm font-medium text-gray-700 mb-1">Motivo *</label>
                <textarea id="dep-motivo" value={motivo} onChange={e => setMotivo(e.target.value)} rows={3}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" placeholder="Por qué se cancela el evento" />
              </div>
              <label className="flex items-start gap-2 text-sm text-gray-700">
                <input type="checkbox" className="mt-0.5" checked={confirmo} onChange={e => setConfirmo(e.target.checked)} />
                Confirmo que se elimina el evento. No se puede deshacer.
              </label>
            </div>
            <div className="px-5 py-3 border-t flex justify-end gap-2">
              <button type="button" onClick={() => setCancelando(null)} disabled={guardando}
                className="px-4 py-2 text-sm border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50">Volver</button>
              <button type="button" onClick={cancelar} disabled={guardando || !confirmo || motivo.trim().length < 5}
                className="px-4 py-2 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50">
                {guardando ? 'Cancelando…' : 'Cancelar evento'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
