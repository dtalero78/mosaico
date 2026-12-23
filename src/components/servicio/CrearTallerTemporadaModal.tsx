'use client'

import { useEffect, useMemo, useState } from 'react'
import { TIPOS_TALLER } from '@/lib/tipos-sesion'
import { NOMBRE_DIA, grupoDeCursos, horariosSugeridos } from '@/lib/talleres-temporada'

/**
 * Crear un taller de temporada. Los horarios sugeridos salen de lib/talleres-temporada
 * (por grupo de cursos) y se pueden editar o quitar antes de guardar. Nada se guarda
 * hasta ver la vista previa con todas las fechas y sin cruces de guía.
 */

interface Opciones {
  campanias: string[]
  cursos: { campaign: string; tipoCurso: string; salon: string | null }[]
  guias: { _id: string; nombreCompleto: string }[]
}
interface FilaHorario { key: string; diaSemana: number; hora: string; tipo: string; tematica: string; guiaId: string; cupo: string }
interface Plan {
  totalEventos: number; conflictos: string[]; avisos: string[]
  horarios: { diaSemana: number; hora: string; guiaNombre: string; fechas: { fecha: string; hora: string }[] }[]
}

const fmt = (d: string) => { const [y, m, dd] = d.split('-'); return `${dd}-${m}-${y}` }

function Lista({ titulo, todos, setTodos, etiquetaTodos, opciones, sel, setSel }: {
  titulo: string; todos: boolean; setTodos: (v: boolean) => void; etiquetaTodos: string
  opciones: string[]; sel: string[]; setSel: (v: string[]) => void
}) {
  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-1">{titulo} *</label>
      <div className="border border-gray-300 rounded-lg p-2 h-36 overflow-y-auto text-sm bg-white">
        {etiquetaTodos && (
          <label className="flex items-center gap-2 font-medium pb-1 mb-1 border-b border-gray-100">
            <input type="checkbox" checked={todos} onChange={e => { setTodos(e.target.checked); if (e.target.checked) setSel([]) }} /> {etiquetaTodos}
          </label>
        )}
        {opciones.map(o => (
          <label key={o} className={`flex items-center gap-2 py-0.5 ${todos ? 'text-gray-400' : ''}`}>
            <input type="checkbox" disabled={todos} checked={sel.includes(o)}
              onChange={e => setSel(e.target.checked ? [...sel, o] : sel.filter(x => x !== o))} /> {o}
          </label>
        ))}
      </div>
    </div>
  )
}

export default function CrearTallerTemporadaModal({ onClose, onCreado }: { onClose: () => void; onCreado: () => void }) {
  const [op, setOp] = useState<Opciones | null>(null)
  const [temporada, setTemporada] = useState<'VERANO' | 'INVIERNO'>('VERANO')
  const [todasCamp, setTodasCamp] = useState(false); const [camp, setCamp] = useState<string[]>([])
  const [cursos, setCursos] = useState<string[]>([])
  const [todosSal, setTodosSal] = useState(false); const [sal, setSal] = useState<string[]>([])
  const [inicio, setInicio] = useState('')
  const [filas, setFilas] = useState<FilaHorario[]>([])
  const [plan, setPlan] = useState<Plan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [trabajando, setTrabajando] = useState(false)

  useEffect(() => {
    fetch('/api/postgres/servicio/talleres-temporada?opciones=1').then(r => r.json())
      .then(j => { if (j.error) throw new Error(j.error); setOp(j.opciones) })
      .catch(e => setError(e?.message || 'No se pudieron cargar las opciones'))
  }, [])

  const grupo = useMemo(() => cursos.length ? grupoDeCursos(cursos) : null, [cursos])
  const grupoOk = grupo && 'grupo' in grupo ? grupo.grupo : null

  // Al quedar definido el grupo de cursos se proponen sus horarios sugeridos.
  useEffect(() => {
    if (!grupoOk) { setFilas([]); return }
    setFilas(horariosSugeridos(grupoOk).map((h, i) => ({
      key: `${h.diaSemana}-${h.hora}-${i}`, diaSemana: h.diaSemana, hora: h.hora, tipo: '', tematica: '', guiaId: '', cupo: '',
    })))
    setPlan(null)
  }, [grupoOk])

  const tiposCurso = useMemo(() => Array.from(new Set((op?.cursos || []).filter(c => todasCamp || camp.includes(c.campaign) || camp.length === 0).map(c => c.tipoCurso))), [op, todasCamp, camp])
  const salones = useMemo(() => Array.from(new Set((op?.cursos || [])
    .filter(c => (todasCamp || camp.length === 0 || camp.includes(c.campaign)) && (cursos.length === 0 || cursos.includes(c.tipoCurso)))
    .map(c => c.salon || '').filter(Boolean))).sort(), [op, todasCamp, camp, cursos])

  const cambiar = (key: string, patch: Partial<FilaHorario>) => { setFilas(p => p.map(f => f.key === key ? { ...f, ...patch } : f)); setPlan(null) }

  const body = () => ({
    temporada, todasCampanias: todasCamp, campanias: camp, cursos, todosSalones: todosSal, salones: sal, inicio,
    horarios: filas.map(f => ({ diaSemana: f.diaSemana, hora: f.hora, tipo: f.tipo, tematica: f.tematica, guiaId: f.guiaId, cupo: Number(f.cupo) })),
  })

  const verPrevia = async () => {
    setTrabajando(true); setError(null); setPlan(null)
    try {
      const j = await fetch('/api/postgres/servicio/talleres-temporada', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body(), preview: true }),
      }).then(r => r.json())
      if (j.error) throw new Error(j.error)
      setPlan(j.plan)
    } catch (e: any) { setError(e?.message || 'Error al calcular la vista previa') } finally { setTrabajando(false) }
  }

  const guardar = async () => {
    setTrabajando(true); setError(null)
    try {
      const j = await fetch('/api/postgres/servicio/talleres-temporada', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body()),
      }).then(r => r.json())
      if (j.error) throw new Error(j.error)
      onCreado()
    } catch (e: any) { setError(e?.message || 'Error al guardar') } finally { setTrabajando(false) }
  }

  const puedeGuardar = !!plan && plan.conflictos.length === 0 && !trabajando

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 overflow-y-auto">
      <div className="fixed inset-0 bg-black/50" onClick={() => !trabajando && onClose()} />
      <div className="relative bg-white rounded-xl shadow-xl w-full max-w-5xl p-6 my-6">
        <h3 className="text-lg font-semibold text-gray-900 mb-4">Crear taller de temporada</h3>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Temporada *</label>
            <select className="input-field" value={temporada} onChange={e => { setTemporada(e.target.value as any); setPlan(null) }}>
              <option value="VERANO">Verano</option><option value="INVIERNO">Invierno</option>
            </select>
            <label className="block text-sm font-medium text-gray-700 mb-1 mt-3">Fecha de inicio *</label>
            <input type="date" className="input-field" value={inicio} onChange={e => { setInicio(e.target.value); setPlan(null) }} />
          </div>
          <Lista titulo="Campaña(s)" todos={todasCamp} setTodos={v => { setTodasCamp(v); setPlan(null) }} etiquetaTodos="Todas las campañas"
            opciones={op?.campanias || []} sel={camp} setSel={v => { setCamp(v); setPlan(null) }} />
          <Lista titulo="Curso(s)" todos={false} setTodos={() => {}} etiquetaTodos=""
            opciones={tiposCurso} sel={cursos} setSel={v => { setCursos(v); setSal([]); setPlan(null) }} />
          <Lista titulo="Salón(es)" todos={todosSal} setTodos={v => { setTodosSal(v); setPlan(null) }} etiquetaTodos="Todos los salones"
            opciones={salones} sel={sal} setSel={v => { setSal(v); setPlan(null) }} />
        </div>
        {grupo && 'error' in grupo && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-2 mt-3">{grupo.error}</p>}

        {grupoOk && (
          <div className="mt-5">
            <h4 className="font-medium text-gray-900 mb-2">Horarios ({filas.length})</h4>
            <p className="text-xs text-gray-500 mb-2">Cada horario genera 4 eventos (uno por semana). Edita la hora o quita los que no apliquen. Tipo, temática, guía y cupo son obligatorios.</p>
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-gray-50"><tr className="text-left text-xs uppercase tracking-wide text-gray-500">
                  <th className="px-2 py-2">Día</th><th className="px-2 py-2">Hora (Chile)</th><th className="px-2 py-2">Tipo</th>
                  <th className="px-2 py-2">Temática</th><th className="px-2 py-2">Guía</th><th className="px-2 py-2">Cupo</th><th></th>
                </tr></thead>
                <tbody className="divide-y divide-gray-100">
                  {filas.map(f => (
                    <tr key={f.key}>
                      <td className="px-2 py-1 capitalize">{NOMBRE_DIA[f.diaSemana]}</td>
                      <td className="px-2 py-1"><input type="time" className="input-field !py-1" value={f.hora} onChange={e => cambiar(f.key, { hora: e.target.value })} /></td>
                      <td className="px-2 py-1">
                        <select className="input-field !py-1" value={f.tipo} onChange={e => cambiar(f.key, { tipo: e.target.value })}>
                          <option value="">Elegir…</option>{TIPOS_TALLER.map(t => <option key={t} value={t}>{t}</option>)}
                        </select>
                      </td>
                      <td className="px-2 py-1"><input className="input-field !py-1 min-w-[10rem]" value={f.tematica} onChange={e => cambiar(f.key, { tematica: e.target.value })} /></td>
                      <td className="px-2 py-1">
                        <select className="input-field !py-1" value={f.guiaId} onChange={e => cambiar(f.key, { guiaId: e.target.value })}>
                          <option value="">Elegir…</option>{(op?.guias || []).map(g => <option key={g._id} value={g._id}>{g.nombreCompleto}</option>)}
                        </select>
                      </td>
                      <td className="px-2 py-1"><input type="number" min={1} className="input-field !py-1 w-20" value={f.cupo} onChange={e => cambiar(f.key, { cupo: e.target.value })} /></td>
                      <td className="px-2 py-1"><button className="text-xs text-red-600 hover:underline" onClick={() => { setFilas(p => p.filter(x => x.key !== f.key)); setPlan(null) }}>Quitar</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-2 mt-4 whitespace-pre-line">{error}</p>}

        {plan && (
          <div className="mt-4 border border-gray-200 rounded-lg p-3">
            <p className="font-medium text-gray-900 mb-2">Vista previa: {plan.totalEventos} eventos</p>
            {plan.conflictos.length > 0 && (
              <div className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg p-2 mb-2">
                <p className="font-medium">No se puede guardar (cruces de guía):</p>
                <ul className="list-disc pl-5">{plan.conflictos.map((c, i) => <li key={i}>{c}</li>)}</ul>
              </div>
            )}
            {plan.avisos.map((a, i) => <p key={i} className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2 mb-2">⚠️ {a}</p>)}
            <div className="max-h-56 overflow-y-auto text-xs text-gray-700 space-y-1">
              {plan.horarios.map((h, i) => (
                <p key={i}><span className="font-medium capitalize">{NOMBRE_DIA[h.diaSemana]} {h.hora}</span> · {h.guiaNombre}: {h.fechas.map(x => fmt(x.fecha)).join(', ')}</p>
              ))}
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 mt-5">
          <button className="btn-secondary" onClick={onClose} disabled={trabajando}>Cancelar</button>
          <button className="btn-secondary disabled:opacity-50" onClick={verPrevia} disabled={trabajando || !grupoOk || !filas.length || !inicio}>
            {trabajando && !plan ? 'Calculando…' : 'Ver vista previa'}
          </button>
          <button className="btn-primary disabled:opacity-50" onClick={guardar} disabled={!puedeGuardar}>Crear taller</button>
        </div>
      </div>
    </div>
  )
}
