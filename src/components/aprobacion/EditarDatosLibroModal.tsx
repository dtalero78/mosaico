'use client'

import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { normalizeTelefono } from '@/lib/telefono-normalize'

type Campos = Record<string, string>
interface Benef extends Campos { id: string }

const NOMBRES: [string, string][] = [
  ['primerNombre', 'Primer nombre *'], ['segundoNombre', 'Segundo nombre'],
  ['primerApellido', 'Primer apellido'], ['segundoApellido', 'Segundo apellido'],
]
const TELEFONOS = new Set(['celular', 'telefonoRefUno', 'telefonoRefDos'])

/**
 * Modal "Editar datos" del detalle del Libro de Producción: nombres y contacto del
 * titular y de sus beneficiarios. Cédula, país, plan, pago y escala no se editan aquí.
 */
export default function EditarDatosLibroModal({ titularId, contrato, onClose, onGuardado }: {
  titularId: string
  contrato: string
  onClose: () => void
  onGuardado: () => void
}) {
  const [t, setT] = useState<Campos | null>(null)
  const [bs, setBs] = useState<Benef[]>([])
  const [motivo, setMotivo] = useState('')
  const [guardando, setGuardando] = useState(false)

  useEffect(() => {
    fetch(`/api/postgres/libro-produccion/${titularId}/datos`, { cache: 'no-store' })
      .then(r => r.json())
      .then(j => {
        if (!j?.success) throw new Error(j?.error || 'No se pudieron cargar los datos')
        setT(j.titular); setBs(j.beneficiarios || [])
      })
      .catch(e => { toast.error(e?.message || 'No se pudieron cargar los datos'); onClose() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [titularId])

  const val = (k: string, v: string) => (TELEFONOS.has(k) ? normalizeTelefono(v) : v)
  const setTit = (k: string, v: string) => setT(p => (p ? { ...p, [k]: val(k, v) } : p))
  const setBen = (i: number, k: string, v: string) => setBs(p => p.map((x, j) => (j === i ? { ...x, [k]: val(k, v) } : x)))

  const guardar = async () => {
    if (!t) return
    if (motivo.trim().length < 10) { toast.error('Escribe el motivo del cambio (mínimo 10 caracteres)'); return }
    setGuardando(true)
    try {
      const res = await fetch(`/api/postgres/libro-produccion/${titularId}/datos`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ titular: t, beneficiarios: bs, motivo }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok || !j?.success) throw new Error(j?.details || j?.error || `Error ${res.status}`)
      toast.success('Datos guardados')
      onGuardado()
    } catch (e: any) {
      toast.error(e?.message || 'No se pudo guardar', { duration: 7000 })
    } finally { setGuardando(false) }
  }

  // Se llama como función (no como <In/>) para que el input no se vuelva a montar en cada tecla.
  const In = (l: string, v: string, on: (v: string) => void, type = 'text') => (
    <label className="block min-w-0">
      <span className="block text-[11px] uppercase tracking-wide text-gray-500 mb-1">{l}</span>
      <input type={type} value={v ?? ''} onChange={e => on(e.target.value)}
        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
    </label>
  )

  return (
    <div className="fixed inset-0 z-[120] bg-black/50 flex items-start justify-center overflow-y-auto p-4" onClick={onClose}>
      <div className="w-full max-w-3xl bg-white rounded-xl shadow-2xl my-6" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3 border-b flex items-center justify-between">
          <div>
            <h3 className="text-lg font-semibold text-gray-900">Editar datos</h3>
            <p className="text-xs text-gray-500">Contrato {contrato}</p>
          </div>
          <button type="button" onClick={onClose} className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-6 w-6" /></button>
        </div>

        {!t ? (
          <div className="p-12 text-center text-sm text-gray-400">Cargando…</div>
        ) : (
          <div className="p-5 space-y-5">
            <section>
              <h4 className="text-sm font-semibold text-gray-800 mb-2">Titular</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {NOMBRES.map(([k, l]) => <div key={k}>{In(l, t[k], v => setTit(k, v))}</div>)}
                {In('Teléfono', t.celular, v => setTit('celular', v))}
                {In('Correo', t.email, v => setTit('email', v), 'email')}
                {In('Dirección', t.domicilio, v => setTit('domicilio', v))}
                {In('Ciudad', t.ciudad, v => setTit('ciudad', v))}
                <label className="block col-span-full">
                  <span className="block text-[11px] uppercase tracking-wide text-gray-500 mb-1">Observaciones contrato</span>
                  <textarea rows={2} value={t.observacionesContrato ?? ''} onChange={e => setTit('observacionesContrato', e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
                </label>
              </div>
            </section>

            <section>
              <h4 className="text-sm font-semibold text-gray-800 mb-2">Referencias</h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {In('Referencia 1', t.referenciaUno, v => setTit('referenciaUno', v))}
                {In('Teléfono', t.telefonoRefUno, v => setTit('telefonoRefUno', v))}
                {In('Parentesco', t.parentezcoRefUno, v => setTit('parentezcoRefUno', v))}
                {In('Referencia 2', t.referenciaDos, v => setTit('referenciaDos', v))}
                {In('Teléfono', t.telefonoRefDos, v => setTit('telefonoRefDos', v))}
                {In('Parentesco', t.parentezcoRefDos, v => setTit('parentezcoRefDos', v))}
              </div>
            </section>

            {bs.length > 0 && (
              <section>
                <h4 className="text-sm font-semibold text-gray-800 mb-2">Beneficiarios</h4>
                <div className="space-y-3">
                  {bs.map((b, i) => (
                    <div key={b.id} className="rounded-lg border border-gray-200 p-3">
                      <div className="text-sm font-medium text-gray-800 mb-2">
                        {[b.primerNombre, b.primerApellido].filter(Boolean).join(' ') || 'Beneficiario'}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {NOMBRES.map(([k, l]) => <div key={k}>{In(l, b[k], v => setBen(i, k, v))}</div>)}
                        {In('Teléfono', b.celular, v => setBen(i, 'celular', v))}
                        {In('Correo', b.email, v => setBen(i, 'email', v), 'email')}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <p className="text-xs text-gray-500">
              Los nombres, el teléfono y el correo se actualizan también en la ficha académica y en el acceso del alumno.
              Cédula, país y N.º de contrato no se editan (son llaves). El plan se corrige con «InfoFinanciera» en el detalle del contrato,
              el pago en Recaudos › Gestión › Ajustes y la escala con «Ajuste Escala».
            </p>

            <label className="block">
              <span className="block text-sm font-medium text-gray-700 mb-1">Motivo del cambio *</span>
              <textarea rows={2} value={motivo} onChange={e => setMotivo(e.target.value)} placeholder="Por qué se corrigen estos datos (mínimo 10 caracteres)"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
            </label>
          </div>
        )}

        <div className="px-5 py-3 border-t flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50">Cancelar</button>
          <button type="button" onClick={guardar} disabled={!t || guardando || motivo.trim().length < 10}
            className="px-4 py-2 text-sm bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50 font-medium">
            {guardando ? 'Guardando…' : 'Guardar cambios'}
          </button>
        </div>
      </div>
    </div>
  )
}
