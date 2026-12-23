'use client'

import { useCallback, useEffect, useState } from 'react'
import DashboardLayout from '@/components/layout/DashboardLayout'
import { PermissionGuard } from '@/components/permissions'
import { ServicioPermission } from '@/types/permissions'
import { usePermissions } from '@/hooks/usePermissions'
import CrearTallerTemporadaModal from '@/components/servicio/CrearTallerTemporadaModal'
import { NOMBRE_DIA, vigenteDesde } from '@/lib/talleres-temporada'

/**
 * Servicio › Talleres temporada.
 * Lista los talleres de verano/invierno con sus horarios, salas, cupos y asistencia, y
 * permite abrir y cerrar salas y mover o retirar estudiantes. Los cambios rigen desde
 * el LUNES SIGUIENTE (hora de Chile): la semana en curso y la asistencia no se tocan.
 */

interface Sala { _id: string; numero: number; guiaId: string; guiaNombre: string | null; cupo: number; activa: boolean; cerradaDesde: string | null
  inscritos: number; sobrecupos: number; sobrecupo: boolean; agendadosPasados: number; asistieron: number }
interface Horario { _id: string; diaSemana: number; hora: string; tipo: string; tematica: string; cupo: number; eventosPorComenzar: number; salas: Sala[] }
interface Taller { _id: string; temporada: string; grupo: string; campaign: string; curso: string; salon: string; inicio: string; horarios: Horario[]; creadoPorNombre: string | null }
interface Inscrito { academicaId: string; salaId: string; sala: number; primerNombre: string; primerApellido: string; numeroId: string; sobrecupoAutorizadoPor: string | null }

const fmt = (d: string) => { const [y, m, dd] = d.slice(0, 10).split('-'); return `${dd}-${m}-${y}` }
const hoyChile = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date())

export default function TalleresTemporadaPage() {
  return (
    <DashboardLayout>
      <PermissionGuard permission={ServicioPermission.TALLERES_TEMPORADA_VER as any} showDefaultMessage>
        <Content />
      </PermissionGuard>
    </DashboardLayout>
  )
}

function Content() {
  const { hasPermission, isRole } = usePermissions()
  const admin = isRole('SUPER_ADMIN') || isRole('ADMIN')
  const puedeCrear = admin || hasPermission(ServicioPermission.TALLERES_TEMPORADA_CREAR as any)
  const puedeGestionar = admin || hasPermission(ServicioPermission.TALLERES_TEMPORADA_GESTIONAR as any)

  const [talleres, setTalleres] = useState<Taller[]>([])
  const [cargando, setCargando] = useState(true)
  const [msg, setMsg] = useState<string | null>(null)
  const [creando, setCreando] = useState(false)
  const [gestion, setGestion] = useState<{ taller: Taller; horario: Horario } | null>(null)
  const [abrir, setAbrir] = useState<{ horario: Horario } | null>(null)
  const [guias, setGuias] = useState<{ _id: string; nombreCompleto: string }[]>([])

  const cargar = useCallback(() => {
    setCargando(true)
    fetch('/api/postgres/servicio/talleres-temporada').then(r => r.json())
      .then(j => { if (j.error) throw new Error(j.error); setTalleres(j.talleres || []) })
      .catch(e => setMsg(e?.message || 'No se pudo cargar'))
      .finally(() => setCargando(false))
  }, [])
  useEffect(() => { cargar() }, [cargar])
  useEffect(() => {
    if (!puedeGestionar) return
    fetch('/api/postgres/servicio/talleres-temporada?opciones=1').then(r => r.json()).then(j => setGuias(j.opciones?.guias || [])).catch(() => {})
  }, [puedeGestionar])

  const post = (body: any) => fetch('/api/postgres/servicio/talleres-temporada/gestion', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then(r => r.json())

  const cerrarSala = async (s: Sala) => {
    if (!confirm(`¿Cerrar la sala ${s.numero}?\n\nRige desde el lunes ${fmt(vigenteDesde(hoyChile()))}. Solo se puede si no tiene estudiantes.`)) return
    const j = await post({ accion: 'cerrar-sala', salaId: s._id })
    if (j.error) { setMsg(j.error); return }
    setMsg(`Sala cerrada. Rige desde el ${fmt(j.vigenteDesde)}.`); cargar()
  }

  return (
    <div className="space-y-6">
      <div className="card flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">🌴 Talleres de temporada</h1>
          <p className="text-sm text-gray-500 mt-1">
            Talleres de verano e invierno con horarios fijos durante 4 semanas. El estudiante se inscribe al <strong>horario</strong>;
            aquí se gestionan sus <strong>salas</strong>. Los cambios rigen desde el lunes siguiente.
          </p>
        </div>
        {puedeCrear && <button className="btn-primary whitespace-nowrap" onClick={() => setCreando(true)}>+ Crear taller de temporada</button>}
      </div>

      {msg && <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2 whitespace-pre-line">{msg}</p>}
      {cargando && <p className="text-sm text-gray-500">Cargando…</p>}
      {!cargando && talleres.length === 0 && <div className="card text-sm text-gray-500">Aún no hay talleres de temporada.</div>}

      {talleres.map(t => (
        <div key={t._id} className="card">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <span className={`badge ${t.temporada === 'INVIERNO' ? 'bg-sky-100 text-sky-800' : 'bg-amber-100 text-amber-800'}`}>{t.temporada === 'INVIERNO' ? 'Invierno' : 'Verano'}</span>
            <h2 className="font-semibold text-gray-900">{t.curso}</h2>
            <span className="text-xs text-gray-500">Inicio {fmt(t.inicio)} · Campaña: {t.campaign} · Salón: {t.salon}</span>
          </div>
          <div className="overflow-x-auto mt-3">
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50"><tr className="text-left text-xs uppercase tracking-wide text-gray-500">
                <th className="px-3 py-2">Horario</th><th className="px-3 py-2">Tipo · Temática</th><th className="px-3 py-2">Por comenzar</th>
                <th className="px-3 py-2">Salas (guía · inscritos/cupo · asistencia)</th><th className="px-3 py-2"></th>
              </tr></thead>
              <tbody className="divide-y divide-gray-100">
                {t.horarios.map(h => (
                  <tr key={h._id} className="align-top">
                    <td className="px-3 py-2 whitespace-nowrap capitalize font-medium">{NOMBRE_DIA[h.diaSemana]} {h.hora}</td>
                    <td className="px-3 py-2"><span className="text-[11px] font-semibold bg-green-100 text-green-800 rounded-full px-2 py-0.5">{h.tipo}</span> {h.tematica}</td>
                    <td className="px-3 py-2">{h.eventosPorComenzar}</td>
                    <td className="px-3 py-2 space-y-1">
                      {h.salas.map(s => (
                        <div key={s._id} className={`flex flex-wrap items-center gap-2 ${s.activa ? '' : 'opacity-50'}`}>
                          <span className="font-medium">Sala {s.numero}</span>
                          <span>{s.guiaNombre || '—'}</span>
                          <span className={`badge ${s.sobrecupo ? 'bg-red-100 text-red-800' : 'bg-emerald-100 text-emerald-800'}`}>{s.inscritos}/{s.cupo}</span>
                          {s.sobrecupo && <span className="text-xs text-red-700">⚠ sobrecupo{s.sobrecupos ? ` (${s.sobrecupos} autorizado)` : ''}</span>}
                          <span className="text-xs text-gray-500">
                            {s.agendadosPasados ? `asistencia ${Math.round((s.asistieron / s.agendadosPasados) * 100)}% (${s.asistieron}/${s.agendadosPasados})` : 'sin clases dictadas'}
                          </span>
                          {!s.activa && <span className="text-xs text-gray-500">cerrada desde {s.cerradaDesde ? fmt(s.cerradaDesde) : '—'}</span>}
                          {puedeGestionar && s.activa && h.salas.filter(x => x.activa).length > 1 && (
                            <button className="text-xs text-red-600 hover:underline" onClick={() => cerrarSala(s)}>Cerrar sala</button>
                          )}
                        </div>
                      ))}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {puedeGestionar && (<>
                        <button className="text-xs px-2 py-1 border border-gray-300 rounded-lg hover:bg-gray-50 mr-1" onClick={() => setGestion({ taller: t, horario: h })}>Estudiantes</button>
                        <button className="text-xs px-2 py-1 border border-gray-300 rounded-lg hover:bg-gray-50" onClick={() => setAbrir({ horario: h })}>Abrir sala</button>
                      </>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}

      {creando && <CrearTallerTemporadaModal onClose={() => setCreando(false)} onCreado={() => { setCreando(false); setMsg('Taller de temporada creado.'); cargar() }} />}
      {gestion && <EstudiantesModal horario={gestion.horario} post={post} onClose={() => setGestion(null)} onHecho={(m) => { setGestion(null); setMsg(m); cargar() }} />}
      {abrir && <AbrirSalaModal horario={abrir.horario} guias={guias} post={post} onClose={() => setAbrir(null)} onHecho={(m) => { setAbrir(null); setMsg(m); cargar() }} />}
    </div>
  )
}

function Marco({ titulo, children, onClose }: { titulo: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/50" onClick={onClose} />
      <div className="relative bg-white rounded-xl shadow-xl w-full max-w-xl max-h-[88vh] overflow-y-auto p-6">
        <h3 className="text-lg font-semibold text-gray-900 mb-3">{titulo}</h3>
        {children}
      </div>
    </div>
  )
}

const Vigencia = () => (
  <p className="text-xs text-blue-800 bg-blue-50 border border-blue-200 rounded-lg p-2 mb-3">
    Este cambio rige desde el <strong>lunes {fmt(vigenteDesde(hoyChile()))}</strong>. La semana en curso y la asistencia ya registrada no cambian.
  </p>
)

function EstudiantesModal({ horario, post, onClose, onHecho }: { horario: Horario; post: (b: any) => Promise<any>; onClose: () => void; onHecho: (m: string) => void }) {
  const [ins, setIns] = useState<Inscrito[] | null>(null)
  const [sel, setSel] = useState<string[]>([])
  const [destino, setDestino] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [trabajando, setTrabajando] = useState(false)
  const salasActivas = horario.salas.filter(s => s.activa)

  useEffect(() => {
    fetch(`/api/postgres/servicio/talleres-temporada?inscritos=${horario._id}`).then(r => r.json())
      .then(j => setIns(j.inscritos || [])).catch(() => setError('No se pudieron cargar los inscritos'))
  }, [horario._id])

  const ejecutar = async (accion: 'mover' | 'retirar') => {
    if (!sel.length) return
    if (accion === 'mover' && !destino) { setError('Elige la sala de destino.'); return }
    if (!confirm(`¿${accion === 'mover' ? 'Mover' : 'Retirar'} ${sel.length} estudiante(s)?\n\nRige desde el lunes ${fmt(vigenteDesde(hoyChile()))}.`)) return
    setTrabajando(true); setError(null)
    const j = await post({ accion, horarioId: horario._id, salaId: destino, academicaIds: sel })
    setTrabajando(false)
    if (j.error) { setError(j.error); return }
    onHecho(accion === 'mover' ? `${j.movidos} estudiante(s) movidos. Rige desde el ${fmt(j.vigenteDesde)}.` : `${j.retirados} estudiante(s) retirados. Rige desde el ${fmt(j.vigenteDesde)}.`)
  }

  return (
    <Marco titulo={`Estudiantes · ${NOMBRE_DIA[horario.diaSemana]} ${horario.hora}`} onClose={onClose}>
      <Vigencia />
      {!ins ? <p className="text-sm text-gray-500">Cargando…</p> : ins.length === 0 ? <p className="text-sm text-gray-500">Sin inscritos.</p> : (
        <div className="border border-gray-200 rounded-lg max-h-64 overflow-y-auto divide-y divide-gray-100 text-sm">
          {ins.map(i => (
            <label key={i.academicaId} className="flex items-center gap-2 px-3 py-1.5">
              <input type="checkbox" checked={sel.includes(i.academicaId)} onChange={e => setSel(e.target.checked ? [...sel, i.academicaId] : sel.filter(x => x !== i.academicaId))} />
              <span className="flex-1">{i.primerApellido} {i.primerNombre} <span className="text-gray-400">· {i.numeroId}</span></span>
              <span className="text-xs text-gray-500">Sala {i.sala}</span>
            </label>
          ))}
        </div>
      )}
      <div className="mt-3">
        <label className="block text-sm font-medium text-gray-700 mb-1">Mover a la sala</label>
        <select className="input-field" value={destino} onChange={e => setDestino(e.target.value)}>
          <option value="">Elegir…</option>
          {salasActivas.map(s => <option key={s._id} value={s._id}>Sala {s.numero} · {s.guiaNombre} ({s.inscritos}/{s.cupo})</option>)}
        </select>
        <p className="text-[11px] text-gray-400 mt-1">Pasar a una sala llena exige el permiso de sobrecupo.</p>
      </div>
      {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-2 mt-3">{error}</p>}
      <div className="flex justify-between mt-4">
        <button className="btn-secondary" onClick={onClose}>Cerrar</button>
        <div className="flex gap-2">
          <button className="px-3 py-2 text-sm text-red-700 border border-red-300 rounded-md hover:bg-red-50 disabled:opacity-50" disabled={!sel.length || trabajando} onClick={() => ejecutar('retirar')}>Retirar del horario</button>
          <button className="btn-primary disabled:opacity-50" disabled={!sel.length || !destino || trabajando} onClick={() => ejecutar('mover')}>Mover</button>
        </div>
      </div>
    </Marco>
  )
}

function AbrirSalaModal({ horario, guias, post, onClose, onHecho }: {
  horario: Horario; guias: { _id: string; nombreCompleto: string }[]; post: (b: any) => Promise<any>; onClose: () => void; onHecho: (m: string) => void
}) {
  const [guiaId, setGuiaId] = useState('')
  const [cupo, setCupo] = useState('')
  const [ins, setIns] = useState<Inscrito[]>([])
  const [sel, setSel] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [trabajando, setTrabajando] = useState(false)

  useEffect(() => {
    fetch(`/api/postgres/servicio/talleres-temporada?inscritos=${horario._id}`).then(r => r.json()).then(j => setIns(j.inscritos || [])).catch(() => {})
  }, [horario._id])

  const abrirSala = async () => {
    setTrabajando(true); setError(null)
    const j = await post({ accion: 'abrir-sala', horarioId: horario._id, guiaId, cupo: Number(cupo), trasladar: sel })
    setTrabajando(false)
    if (j.error) { setError(j.error); return }
    onHecho(`Sala abierta (${j.trasladados} estudiante(s) trasladados). Rige desde el ${fmt(j.vigenteDesde)}.`)
  }

  return (
    <Marco titulo={`Abrir sala · ${NOMBRE_DIA[horario.diaSemana]} ${horario.hora}`} onClose={onClose}>
      <Vigencia />
      <p className="text-sm text-gray-600 mb-3">Crea otra sala a la misma hora, con otro guía (sin cruces) y su propio cupo.</p>
      <div className="grid grid-cols-3 gap-3">
        <div className="col-span-2">
          <label className="block text-sm font-medium text-gray-700 mb-1">Guía *</label>
          <select className="input-field" value={guiaId} onChange={e => setGuiaId(e.target.value)}>
            <option value="">Elegir…</option>{guias.map(g => <option key={g._id} value={g._id}>{g.nombreCompleto}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Cupo *</label>
          <input type="number" min={1} className="input-field" value={cupo} onChange={e => setCupo(e.target.value)} />
        </div>
      </div>
      {ins.length > 0 && (
        <div className="mt-3">
          <p className="text-sm font-medium text-gray-700 mb-1">Trasladar estudiantes a la nueva sala (opcional)</p>
          <div className="border border-gray-200 rounded-lg max-h-40 overflow-y-auto divide-y divide-gray-100 text-sm">
            {ins.map(i => (
              <label key={i.academicaId} className="flex items-center gap-2 px-3 py-1.5">
                <input type="checkbox" checked={sel.includes(i.academicaId)} onChange={e => setSel(e.target.checked ? [...sel, i.academicaId] : sel.filter(x => x !== i.academicaId))} />
                <span className="flex-1">{i.primerApellido} {i.primerNombre}</span><span className="text-xs text-gray-500">Sala {i.sala}</span>
              </label>
            ))}
          </div>
        </div>
      )}
      {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-2 mt-3">{error}</p>}
      <div className="flex justify-end gap-2 mt-4">
        <button className="btn-secondary" onClick={onClose}>Cancelar</button>
        <button className="btn-primary disabled:opacity-50" disabled={!guiaId || !Number(cupo) || trabajando} onClick={abrirSala}>{trabajando ? 'Abriendo…' : 'Abrir sala'}</button>
      </div>
    </Marco>
  )
}
