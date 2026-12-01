'use client'

/**
 * Pestaña «Asignación automática»: lo que decidió el proceso del lunes (00:30 de Chile)
 * para cada guía en una semana. «Simular» calcula la semana sin escribir nada.
 */
import { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { sumarDias } from '@/lib/horas-semanales'

const lunesActual = () => {
  const d = new Date(); const dow = (d.getDay() + 6) % 7; d.setDate(d.getDate() - dow)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const COLOR: Record<string, string> = {
  ASIGNADAS: 'bg-emerald-100 text-emerald-800', PERDIDAS: 'bg-red-100 text-red-800',
  VACACIONES: 'bg-sky-100 text-sky-800', YA_PROCESADA: 'bg-gray-100 text-gray-600',
}
const ROTULO: Record<string, string> = { ASIGNADAS: 'Asignadas', PERDIDAS: 'Perdidas — faltan informes', VACACIONES: 'Vacaciones', YA_PROCESADA: 'Ya procesada' }

export default function AsignacionAutomaticaTab() {
  const [semana, setSemana] = useState(sumarDias(lunesActual(), -7))
  const [items, setItems] = useState<any[]>([])
  const [simulado, setSimulado] = useState(false)
  const [cargando, setCargando] = useState(false)

  const cargar = useCallback(async (simular: boolean) => {
    setCargando(true)
    try {
      const r = await fetch(`/api/postgres/admin-events/asignacion-automatica?semana=${semana}${simular ? '&simular=1' : ''}`, { cache: 'no-store' })
      const j = await r.json(); if (!r.ok) throw new Error(j?.error || 'Error')
      setItems(j.items || []); setSimulado(!!j.simulado)
    } catch (e: any) { toast.error(e?.message || 'Error'); setItems([]) } finally { setCargando(false) }
  }, [semana])
  useEffect(() => { cargar(false) }, [cargar])

  const asig = items.filter(i => i.resultado === 'ASIGNADAS')
  const perd = items.filter(i => i.resultado === 'PERDIDAS')
  return (
    <div className="space-y-4">
      <div className="bg-white border border-gray-200 rounded-lg p-4 flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-xs text-gray-600 mb-1">Semana (lunes)</label>
          <input type="date" value={semana} onChange={e => setSemana(e.target.value)} className="border border-gray-300 rounded-md px-2 py-1.5 text-sm" />
        </div>
        <button className="px-3 py-1.5 text-sm border rounded-md hover:bg-gray-50" onClick={() => cargar(false)}>Ver lo registrado</button>
        <button className="px-3 py-1.5 text-sm border border-amber-400 text-amber-800 rounded-md hover:bg-amber-50" onClick={() => cargar(true)}>Simular (no escribe)</button>
        <p className="ml-auto text-sm text-gray-700">
          {simulado && <span className="text-amber-700 font-semibold mr-2">SIMULACIÓN</span>}
          Asignadas: <b>{asig.length}</b> ({asig.reduce((s, i) => s + (i.horas || 0), 0)} h) · Perdidas: <b>{perd.length}</b> ({perd.reduce((s, i) => s + (i.horas || 0), 0)} h)
        </p>
      </div>
      <p className="text-xs text-gray-500">
        El proceso corre los lunes a las 00:30 (Chile) y evalúa la semana anterior. Quien no cerró todos sus informes
        académicos hasta el domingo 23:59 pierde esa semana, aunque después los cierre o autorice Coordinación.
      </p>
      <div className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="bg-gray-50 text-xs uppercase text-gray-500">
            <tr><th className="px-3 py-2 text-left">Guía</th><th className="px-3 py-2 text-left">Cursos</th><th className="px-3 py-2 text-left">Horas</th><th className="px-3 py-2 text-left">Resultado</th><th className="px-3 py-2 text-left">Detalle</th></tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {cargando && <tr><td colSpan={5} className="px-3 py-6 text-center text-gray-500">Cargando…</td></tr>}
            {!cargando && items.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-gray-500">Sin resultados registrados para esta semana.</td></tr>}
            {!cargando && items.map((i, k) => (
              <tr key={k}>
                <td className="px-3 py-2 font-medium">{i.guia}</td>
                <td className="px-3 py-2">{i.cursos}</td>
                <td className="px-3 py-2">{i.horas}</td>
                <td className="px-3 py-2"><span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${COLOR[i.resultado] || ''}`}>{ROTULO[i.resultado] || i.resultado}</span></td>
                <td className="px-3 py-2 text-xs text-gray-600">
                  {(i.detalle || []).map((d: any, n: number) => <div key={n}>{d.salon} — {d.estado === 'SIN_CERRAR' ? 'sin cerrar' : 'cerrado tarde'}</div>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
