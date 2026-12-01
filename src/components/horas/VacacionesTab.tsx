'use client'

/**
 * Pestaña «Vacaciones» de Asignación Horas Administrativas.
 * Fecha inicial (lunes) y final (domingo) → semanas completas. Cada semana vale tantas
 * horas como cursos tiene el guía (cursos × 2 h ÷ 2) y suspende la tabla automática.
 * Los bloques se crean al guardar (uno por guía y semana, viernes 08:00 de Chile).
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { TrashIcon } from '@heroicons/react/24/outline'
import { esLunes, esDomingo, semanasEntre } from '@/lib/horas-semanales'

interface Candidato { advisorId: string; guia: string; cursos: number; horasPorSemana: number }
interface Fila { grupoId: string; fechaInicio: string; fechaFin: string; advisorId: string; guia: string; cursos: number; horas: number; semana: string; id: string }

const hoy = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const fmt = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('es-CL', { day: '2-digit', month: 'short', year: 'numeric' })

export default function VacacionesTab() {
  const [inicio, setInicio] = useState('')
  const [fin, setFin] = useState('')
  const [candidatos, setCandidatos] = useState<Candidato[]>([])
  const [excluidos, setExcluidos] = useState<Set<string>>(new Set())
  const [confirmar, setConfirmar] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [filas, setFilas] = useState<Fila[]>([])
  const [quitar, setQuitar] = useState<{ grupoId: string; advisorId?: string; texto: string } | null>(null)

  const cargar = useCallback(async () => {
    try {
      const r = await fetch('/api/postgres/admin-events/vacaciones', { cache: 'no-store' })
      const j = await r.json(); if (!r.ok) throw new Error(j?.error)
      setFilas(j.items || [])
    } catch (e: any) { toast.error(e?.message || 'Error al cargar las vacaciones') }
  }, [])
  useEffect(() => { cargar() }, [cargar])

  const errorFechas = !inicio ? 'Elige la fecha inicial'
    : !esLunes(inicio) ? 'La fecha inicial debe ser un lunes'
    : !fin ? 'Elige la fecha final'
    : !esDomingo(fin) ? 'La fecha final debe ser un domingo'
    : fin < inicio ? 'La fecha final no puede ser anterior a la inicial'
    : inicio <= hoy() ? 'Las vacaciones deben empezar en una fecha futura' : null
  const semanas = !errorFechas ? semanasEntre(inicio, fin) : []

  useEffect(() => {
    if (!inicio || !esLunes(inicio)) { setCandidatos([]); return }
    fetch(`/api/postgres/admin-events/vacaciones?candidatos=${inicio}`, { cache: 'no-store' })
      .then(r => r.json()).then(j => { setCandidatos(j.items || []); setExcluidos(new Set()) }).catch(() => setCandidatos([]))
  }, [inicio])

  const seleccion = useMemo(() => candidatos.filter(c => !excluidos.has(c.advisorId)), [candidatos, excluidos])
  const totalHoras = seleccion.reduce((s, c) => s + c.horasPorSemana, 0) * semanas.length
  const toggle = (id: string) => setExcluidos(p => { const s = new Set(p); s.has(id) ? s.delete(id) : s.add(id); return s })

  const guardar = async () => {
    setGuardando(true)
    try {
      const r = await fetch('/api/postgres/admin-events/vacaciones', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fechaInicio: inicio, fechaFin: fin, advisorIds: seleccion.map(c => c.advisorId) }),
      })
      const j = await r.json(); if (!r.ok) throw new Error(j?.error || 'No se pudo guardar')
      toast.success(j.message || 'Vacaciones programadas')
      setConfirmar(false); setInicio(''); setFin(''); setCandidatos([]); await cargar()
    } catch (e: any) { toast.error(e?.message || 'Error'); setConfirmar(false) } finally { setGuardando(false) }
  }

  const ejecutarQuitar = async () => {
    if (!quitar) return
    try {
      const qs = new URLSearchParams({ grupoId: quitar.grupoId }); if (quitar.advisorId) qs.set('advisorId', quitar.advisorId)
      const r = await fetch(`/api/postgres/admin-events/vacaciones?${qs}`, { method: 'DELETE' })
      const j = await r.json(); if (!r.ok) throw new Error(j?.error || 'No se pudo quitar')
      toast.success(`Semanas quitadas: ${j.eliminadas}`); setQuitar(null); await cargar()
    } catch (e: any) { toast.error(e?.message || 'Error') }
  }

  // Programaciones agrupadas por grupo.
  const grupos = useMemo(() => {
    const m = new Map<string, Fila[]>(); filas.forEach(f => m.set(f.grupoId, [...(m.get(f.grupoId) || []), f])); return Array.from(m.entries())
  }, [filas])

  return (
    <div className="space-y-6">
      <div className="bg-white border border-gray-200 rounded-lg p-5 space-y-4">
        <p className="text-sm text-gray-600">
          Cada semana de vacaciones vale <b>tantas horas como cursos tiene el guía</b> (cursos × 2 h ÷ 2) y reemplaza la
          asignación automática por tabla de esa semana: no se exigen informes. Se crean al guardar, en el viernes de cada
          semana a las 08:00.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-xl">
          <div>
            <label className="block text-sm font-semibold text-gray-700 mb-1">Fecha inicial (lunes)</label>
            <input type="date" value={inicio} onChange={e => setInicio(e.target.value)} className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-sm font-semibold text-gray-700 mb-1">Fecha final (domingo)</label>
            <input type="date" value={fin} onChange={e => setFin(e.target.value)} className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm" />
          </div>
        </div>
        {errorFechas && (inicio || fin) && <p className="text-xs text-amber-700">{errorFechas}</p>}
        {semanas.length > 0 && <p className="text-sm text-gray-700"><b>{semanas.length}</b> semana(s) completa(s). Los cursos se cuentan a la semana del {fmt(inicio)}.</p>}

        {semanas.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm font-semibold text-gray-700">Guías que salen de vacaciones</span>
              <span className="text-xs text-gray-500">{seleccion.length} de {candidatos.length} · {totalHoras} h en total</span>
            </div>
            <div className="border border-gray-200 rounded-md max-h-72 overflow-y-auto divide-y divide-gray-100">
              {candidatos.length === 0 && <p className="p-3 text-sm text-gray-500">Ningún guía activo tiene cursos esa semana.</p>}
              {candidatos.map(c => (
                <label key={c.advisorId} className="flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-gray-50 cursor-pointer">
                  <input type="checkbox" checked={!excluidos.has(c.advisorId)} onChange={() => toggle(c.advisorId)} />
                  <span className="flex-1">{c.guia}</span>
                  <span className="text-xs text-gray-500">{c.cursos} curso(s) · {c.horasPorSemana} h/semana</span>
                </label>
              ))}
            </div>
            <p className="text-xs text-gray-500 mt-1">Los guías desmarcados siguen con la asignación automática normal.</p>
          </div>
        )}
        <button type="button" disabled={!!errorFechas || seleccion.length === 0 || guardando} onClick={() => setConfirmar(true)}
          className="px-4 py-2 rounded-md bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 disabled:opacity-50">
          Programar vacaciones
        </button>
      </div>

      <div className="bg-white border border-gray-200 rounded-lg">
        <div className="p-4 border-b text-sm font-semibold text-gray-700">Vacaciones programadas</div>
        {grupos.length === 0 && <p className="p-4 text-sm text-gray-500">No hay vacaciones programadas.</p>}
        {grupos.map(([grupoId, fs]) => {
          const h = hoy()
          const futuras = fs.filter(f => f.semana > h).length
          return (
            <div key={grupoId} className="border-b last:border-b-0">
              <div className="px-4 py-3 flex flex-wrap items-center gap-3 bg-gray-50">
                <b className="text-sm">{fmt(fs[0].fechaInicio)} → {fmt(fs[0].fechaFin)}</b>
                <span className="text-xs text-gray-500">{new Set(fs.map(f => f.advisorId)).size} guía(s) · {fs.reduce((s, f) => s + f.horas, 0)} h</span>
                {futuras > 0 && (
                  <button type="button" onClick={() => setQuitar({ grupoId, texto: `todas las semanas por venir de esta programación (${futuras} bloque(s))` })}
                    className="ml-auto inline-flex items-center gap-1 text-xs text-red-600 hover:text-red-800"><TrashIcon className="h-4 w-4" /> Quitar semanas por venir</button>
                )}
              </div>
              <table className="min-w-full text-sm">
                <tbody className="divide-y divide-gray-100">
                  {fs.map(f => (
                    <tr key={f.id}>
                      <td className="px-4 py-1.5">{f.guia}</td>
                      <td className="px-3 py-1.5 text-gray-600">semana del {fmt(f.semana)}</td>
                      <td className="px-3 py-1.5">{f.cursos} curso(s) → <b>{f.horas} h</b></td>
                      <td className="px-3 py-1.5 text-xs">{f.semana > h ? <span className="text-amber-700">por venir</span> : <span className="text-gray-400">ya empezó</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        })}
      </div>

      {confirmar && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg p-5 max-w-md w-full space-y-3">
            <h3 className="font-bold text-gray-900">Confirmar vacaciones</h3>
            <p className="text-sm text-gray-700">
              {seleccion.length} guía(s) · {semanas.length} semana(s) ({fmt(inicio)} → {fmt(fin)}) · <b>{totalHoras} h</b> en total.
              Se suspende la asignación automática por tabla para ellos en esas semanas.
            </p>
            <div className="flex justify-end gap-2">
              <button className="px-3 py-1.5 text-sm border rounded-md" onClick={() => setConfirmar(false)} disabled={guardando}>Cancelar</button>
              <button className="px-3 py-1.5 text-sm bg-emerald-600 text-white rounded-md disabled:opacity-50" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Confirmar'}</button>
            </div>
          </div>
        </div>
      )}
      {quitar && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg p-5 max-w-md w-full space-y-3">
            <h3 className="font-bold text-gray-900">Quitar vacaciones</h3>
            <p className="text-sm text-gray-700">Se quitarán {quitar.texto}. Las semanas que ya empezaron no se tocan, porque ya suman en el Control de Horas.</p>
            <div className="flex justify-end gap-2">
              <button className="px-3 py-1.5 text-sm border rounded-md" onClick={() => setQuitar(null)}>Cancelar</button>
              <button className="px-3 py-1.5 text-sm bg-red-600 text-white rounded-md" onClick={ejecutarQuitar}>Quitar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
