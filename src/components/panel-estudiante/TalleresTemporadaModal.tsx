'use client'

import { useEffect, useState } from 'react'

/**
 * Panel del estudiante › "Talleres de Verano/Invierno".
 *
 * La inscripción es AL HORARIO (no fecha por fecha) y cubre todos sus eventos que
 * aún no han comenzado. Puede elegir todos o sólo algunos. La sala la asigna el
 * sistema. Las inscripciones siguen abiertas mientras al horario le quede algún
 * evento por comenzar.
 */

export interface HorarioTemporada {
  horarioId: string; temporada: 'VERANO' | 'INVIERNO'; dia: string; hora: string; tipo: string; tematica: string
  eventosPorComenzar: number; inscrito: boolean; lleno: boolean; guiaNombre: string | null
}

export const etiquetaTemporada = (t: string) => (t === 'INVIERNO' ? 'Invierno' : 'Verano')

export default function TalleresTemporadaModal({ temporada, horarios, onClose, onDone }: {
  temporada: 'VERANO' | 'INVIERNO'; horarios: HorarioTemporada[]; onClose: () => void; onDone: () => void
}) {
  const lista = horarios.filter(h => h.temporada === temporada)
  const [sel, setSel] = useState<string[]>([])
  const [enviando, setEnviando] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [listo, setListo] = useState<string | null>(null)

  useEffect(() => { setSel([]) }, [temporada])

  const disponibles = lista.filter(h => !h.inscrito && !h.lleno)
  const toggle = (id: string) => setSel(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id])

  const inscribir = async () => {
    setEnviando(true); setError(null)
    try {
      const j = await fetch('/api/postgres/panel-estudiante/talleres-temporada', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ horarioIds: sel }),
      }).then(r => r.json())
      if (j.error) throw new Error(j.error)
      setListo(`Quedaste inscrito en ${j.inscritos} horario(s): ${j.agendamientos} clase(s) agendadas.`)
      onDone()
    } catch (e: any) { setError(e?.message || 'No se pudo inscribir') } finally { setEnviando(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/50" onClick={onClose} />
      <div className="relative bg-white rounded-xl shadow-xl w-full max-w-xl max-h-[88vh] overflow-y-auto p-6">
        <h3 className="text-lg font-semibold text-gray-900">Talleres de {etiquetaTemporada(temporada)}</h3>
        <p className="text-sm text-gray-600 mt-1 mb-4">
          Elige los horarios en los que quieres participar. La inscripción es al <strong>horario</strong> y cubre todas sus
          clases que aún no han comenzado.
        </p>

        {listo ? (
          <div className="space-y-4">
            <p className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-3">✅ {listo}</p>
            <div className="flex justify-end"><button className="btn-primary" onClick={onClose}>Cerrar</button></div>
          </div>
        ) : (
          <>
            <div className="space-y-2">
              {lista.map(h => {
                const bloqueado = h.inscrito || h.lleno
                return (
                  <label key={h.horarioId}
                    className={`flex items-start gap-3 border rounded-lg p-3 ${bloqueado ? 'bg-gray-50 border-gray-200' : 'border-gray-300 cursor-pointer hover:border-primary-400'}`}>
                    <input type="checkbox" className="mt-1" disabled={bloqueado} checked={sel.includes(h.horarioId)} onChange={() => toggle(h.horarioId)} />
                    <div className="flex-1 text-sm">
                      <p className="font-medium text-gray-900 capitalize">{h.dia} · {h.hora}
                        <span className="ml-2 text-[11px] font-semibold bg-green-100 text-green-800 rounded-full px-2 py-0.5 normal-case">{h.tipo}</span>
                      </p>
                      <p className="text-gray-700">{h.tematica}</p>
                      <p className="text-xs text-gray-500">
                        {h.guiaNombre ? `Guía: ${h.guiaNombre}` : 'Guía por asignar'} · {h.eventosPorComenzar} clase(s) por comenzar
                      </p>
                      {h.inscrito && <p className="text-xs font-medium text-emerald-700 mt-1">Ya estás inscrito en este horario</p>}
                      {!h.inscrito && h.lleno && <p className="text-xs font-medium text-red-600 mt-1">Horario lleno — consulta con el Área Académica</p>}
                    </div>
                  </label>
                )
              })}
              {lista.length === 0 && <p className="text-sm text-gray-500">No hay horarios disponibles.</p>}
            </div>
            {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-2 mt-3">{error}</p>}
            <div className="flex justify-between items-center mt-4">
              <button className="text-xs text-primary-700 underline disabled:opacity-40" disabled={!disponibles.length}
                onClick={() => setSel(sel.length === disponibles.length ? [] : disponibles.map(h => h.horarioId))}>
                {sel.length === disponibles.length && disponibles.length > 0 ? 'Quitar todos' : 'Elegir todos'}
              </button>
              <div className="flex gap-2">
                <button className="btn-secondary" onClick={onClose} disabled={enviando}>Cancelar</button>
                <button className="btn-primary disabled:opacity-50" disabled={!sel.length || enviando} onClick={inscribir}>
                  {enviando ? 'Inscribiendo…' : `Inscribirme${sel.length ? ` (${sel.length})` : ''}`}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
