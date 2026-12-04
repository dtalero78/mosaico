'use client'

/**
 * Notas Comercial del contrato: historial de notas inmutables (quién y cuándo) y, con el permiso
 * PERSON.INFO.NOTA_COMERCIAL_AGREGAR, cuadro para escribir una nueva. Fuente:
 * GET/POST /api/postgres/people/[id]/notas-comercial. Usado en la ficha y en el detalle del Libro.
 */

import { useEffect, useState } from 'react'
import { XMarkIcon, PencilSquareIcon } from '@heroicons/react/24/outline'
import toast from 'react-hot-toast'
import { api, handleApiError } from '@/hooks/use-api'
import { usePermissions } from '@/hooks/usePermissions'
import { PersonPermission } from '@/types/permissions'

interface Nota { id: string; fecha: string; texto: string; usuario: string | null; usuarioEmail: string | null }
interface Data { contrato: string | null; titularId: string; notas: Nota[] }

export default function NotasComercialModal({ personaId, onClose, onCambio }: {
  personaId: string; onClose: () => void; onCambio?: () => void
}) {
  const { hasPermission } = usePermissions()
  const puedeAgregar = hasPermission(PersonPermission.NOTA_COMERCIAL_AGREGAR as any)
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [texto, setTexto] = useState('')
  const [enviando, setEnviando] = useState(false)
  const url = `/api/postgres/people/${encodeURIComponent(personaId)}/notas-comercial`

  useEffect(() => {
    (async () => {
      try { setData(await api.get<Data>(url)) } catch (e) { handleApiError(e, 'No se pudieron cargar las notas') } finally { setLoading(false) }
    })()
  }, [url])
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const agregar = async () => {
    setEnviando(true)
    try {
      setData(await api.post<Data>(url, { texto }))
      setTexto('')
      toast.success('Nota agregada')
      onCambio?.()
    } catch (e) { handleApiError(e, 'No se pudo guardar la nota') } finally { setEnviando(false) }
  }

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/40 p-2 sm:p-6 text-left text-gray-900 normal-case font-normal" onClick={onClose}>
      <div className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 border-b border-gray-200 px-5 py-3">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold"><PencilSquareIcon className="h-5 w-5 text-sky-600" /> Notas Comercial</h2>
            <p className="text-xs text-gray-500">{data?.contrato ? `Contrato ${data.contrato} · ` : ''}{data ? `${data.notas.length} nota(s)` : 'Cargando…'}</p>
          </div>
          <button type="button" onClick={onClose} title="Cerrar (Esc)" className="rounded-md p-1.5 text-gray-500 hover:bg-gray-100"><XMarkIcon className="h-5 w-5" /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {puedeAgregar && (
            <div className="mb-4 rounded-lg border border-gray-200 p-3">
              <textarea value={texto} onChange={e => setTexto(e.target.value)} rows={3} maxLength={2000}
                placeholder="Escribe una nota comercial…" className="w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-sm" />
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-[11px] text-gray-400">Queda con tu nombre, fecha y hora; no se puede editar.</span>
                <button type="button" onClick={agregar} disabled={enviando || texto.trim().length < 3}
                  className="rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50">
                  {enviando ? 'Guardando…' : 'Agregar nota'}
                </button>
              </div>
            </div>
          )}
          {loading ? <p className="py-8 text-center text-sm italic text-gray-400">Cargando…</p>
            : !data?.notas.length ? <p className="py-8 text-center text-sm text-gray-500">Este contrato no tiene notas comerciales.</p>
            : <ul className="space-y-3">
                {data.notas.map(n => (
                  <li key={n.id} className="rounded-lg bg-sky-50 px-3 py-2 ring-1 ring-sky-100">
                    <p className="whitespace-pre-line text-sm text-gray-800">{n.texto}</p>
                    <p className="mt-1 text-xs text-gray-500">
                      {new Date(n.fecha).toLocaleString('es-CO', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      {n.usuario ? ` · ${n.usuario}` : ''}
                    </p>
                  </li>
                ))}
              </ul>}
        </div>
      </div>
    </div>
  )
}
