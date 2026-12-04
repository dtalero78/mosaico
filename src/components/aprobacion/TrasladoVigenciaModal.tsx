'use client'

import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { api, handleApiError } from '@/hooks/use-api'

type Destino = 'anterior' | 'siguiente' | 'original'
interface Plan { titularId: string; contrato: string; actual: string | null; hacia: string | null; error: string | null }

const DESTINOS: { v: Destino; t: string; ayuda: string }[] = [
  { v: 'anterior', t: 'Al mes anterior', ayuda: 'Cae en la última semana del mes anterior a su creación (p. ej. se amplió el plazo de entrega del cierre).' },
  { v: 'siguiente', t: 'Al mes siguiente', ayuda: 'Cae en la misma semana en que se creó (si ese mes tiene menos semanas, en la última). P. ej. devolución.' },
  { v: 'original', t: 'Devolver a su vigencia original', ayuda: 'Quita el traslado: vuelve al mes y semana de su creación.' },
]
const RAPIDOS = ['Ampliación del plazo de entrega del cierre', 'Devolución del contrato', 'Otro: ']

/**
 * «Mover de vigencia» del Libro de Producción (permiso APROBACION.LIBRO_PRODUCCION.TRASLADAR_VIGENCIA).
 * Muestra el plan por contrato (vista previa del servidor) y pide motivo obligatorio.
 */
export default function TrasladoVigenciaModal({ titularIds, onClose, onDone }: {
  titularIds: string[]; onClose: () => void; onDone: () => void
}) {
  const [destino, setDestino] = useState<Destino>('anterior')
  const [planes, setPlanes] = useState<Plan[] | null>(null)
  const [motivo, setMotivo] = useState('')
  const [enviando, setEnviando] = useState(false)

  useEffect(() => {
    let vivo = true
    setPlanes(null)
    api.post<{ planes: Plan[] }>('/api/postgres/libro-produccion/traslado-vigencia', { titularIds, destino, preview: true })
      .then(d => { if (vivo) setPlanes(d.planes) })
      .catch(e => { if (vivo) { setPlanes([]); handleApiError(e, 'No se pudo calcular el traslado') } })
    return () => { vivo = false }
  }, [titularIds, destino])

  const validos = (planes || []).filter(p => !p.error)
  const guardar = async () => {
    setEnviando(true)
    try {
      const d = await api.post<{ trasladados: Plan[]; omitidos: Plan[] }>('/api/postgres/libro-produccion/traslado-vigencia', { titularIds, destino, motivo })
      toast.success(`${d.trasladados.length} contrato(s) ${destino === 'original' ? 'devuelto(s) a su vigencia' : 'trasladado(s)'}`)
      if (d.omitidos.length) toast.error(`Sin cambio: ${d.omitidos.map(o => `${o.contrato} — ${o.error}`).join('; ')}`, { duration: 9000 })
      onDone()
    } catch (e) { handleApiError(e, 'No se pudo trasladar') } finally { setEnviando(false) }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        <div className="flex shrink-0 items-start justify-between gap-4 border-b px-6 py-4">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Mover de vigencia</h2>
            <p className="text-xs text-gray-500">{titularIds.length} contrato(s) · solo a la vigencia contigua a la de su creación</p>
          </div>
          <button type="button" onClick={onClose} title="Cerrar" className="text-gray-400 hover:text-gray-700"><XMarkIcon className="h-5 w-5" /></button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
          <div className="space-y-2">
            {DESTINOS.map(d => (
              <label key={d.v} className={`flex cursor-pointer gap-2 rounded-lg border p-2.5 text-sm ${destino === d.v ? 'border-indigo-400 bg-indigo-50' : 'border-gray-200 hover:bg-gray-50'}`}>
                <input type="radio" name="destino" checked={destino === d.v} onChange={() => setDestino(d.v)} className="mt-0.5 accent-indigo-600" />
                <span><b className="text-gray-800">{d.t}</b><span className="block text-xs text-gray-500">{d.ayuda}</span></span>
              </label>
            ))}
          </div>

          <div className="rounded-lg border border-gray-200">
            <table className="w-full text-xs">
              <thead className="bg-gray-50 text-gray-600">
                <tr><th className="px-2 py-1.5 text-left">Contrato</th><th className="px-2 py-1.5 text-left">Está en</th><th className="px-2 py-1.5 text-left">Pasa a</th></tr>
              </thead>
              <tbody>
                {planes === null ? (
                  <tr><td colSpan={3} className="p-4 text-center text-gray-400 italic">Calculando…</td></tr>
                ) : planes.map(p => (
                  <tr key={p.titularId} className="border-t border-gray-100">
                    <td className="px-2 py-1.5 font-medium text-gray-800">{p.contrato}</td>
                    <td className="px-2 py-1.5 text-gray-600">{p.actual || '—'}</td>
                    <td className={`px-2 py-1.5 ${p.error ? 'text-red-600' : 'font-semibold text-indigo-700'}`}>{p.error || p.hacia}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <label className="block text-xs text-gray-600">
            <span className="mb-1 block">Motivo * <span className="text-gray-400">(mínimo 10 caracteres; queda en el Seguimiento)</span></span>
            <div className="mb-1.5 flex flex-wrap gap-1.5">
              {RAPIDOS.map(t => (
                <button key={t} type="button" onClick={() => setMotivo(t)}
                  className="rounded-full border border-gray-300 bg-white px-2.5 py-0.5 text-[11px] text-gray-700 hover:bg-gray-50">{t.replace(': ', '')}</button>
              ))}
            </div>
            <textarea value={motivo} onChange={e => setMotivo(e.target.value)} rows={2}
              className="w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-sm" placeholder="Ej.: se amplió el plazo de entrega del cierre de noviembre" />
          </label>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t bg-white px-6 py-4">
          <span className="text-xs text-gray-500">{planes ? `${validos.length} de ${planes.length} se moverán` : ''}</span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} disabled={enviando} className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm text-gray-700 hover:bg-gray-50">Cancelar</button>
            <button type="button" onClick={guardar} disabled={enviando || !validos.length || motivo.trim().length < 10}
              className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
              {enviando ? 'Moviendo…' : destino === 'original' ? 'Devolver' : 'Mover'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
