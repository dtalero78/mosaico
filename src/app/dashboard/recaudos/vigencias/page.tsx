'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import DashboardLayout from '@/components/layout/DashboardLayout'
import { PermissionGuard } from '@/components/permissions'
import { usePermissions } from '@/hooks/usePermissions'
import { api, handleApiError } from '@/hooks/use-api'
import { RecaudosPermission } from '@/types/permissions'
import { hoyEnChile } from '@/lib/cursos-campaign'
import { etiquetaVigenciaRecaudo, type ReglaVigencia } from '@/lib/vigencias-recaudo'
import type { VigenciaConExtensiones } from '@/services/vigencias-recaudo.service'
import toast from 'react-hot-toast'
import GestionPorGestor from '@/components/recaudos/GestionPorGestor'

const fmt = (s: string) => s.slice(0, 10).split('-').reverse().join('/')
const CAMPO = 'mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white'

interface Datos { vigencias: VigenciaConExtensiones[]; regla: ReglaVigencia; gestores: { _id: string; nombre: string }[] }

export default function VigenciasRecaudosPage() {
  const { hasPermission } = usePermissions()
  const puedeGestionar = hasPermission(RecaudosPermission.VIGENCIAS_GESTIONAR)
  const puedeExtender = hasPermission(RecaudosPermission.VIGENCIAS_EXTENDER)
  const hoy = hoyEnChile()
  const [pestana, setPestana] = useState<'plazos' | 'gestor'>('plazos')
  const [anio, setAnio] = useState(Number(hoy.slice(0, 4)))
  const [datos, setDatos] = useState<Datos | null>(null)
  const [cargando, setCargando] = useState(true)
  const [editando, setEditando] = useState<VigenciaConExtensiones | null>(null)
  const [fechas, setFechas] = useState({ primerDia: '', ultimoDia: '', opcionalDesde: '' })
  const [extendiendo, setExtendiendo] = useState<VigenciaConExtensiones | null>(null)
  const [ext, setExt] = useState<{ gestorIds: string[]; ultimoDia: string; motivo: string }>({ gestorIds: [], ultimoDia: '', motivo: '' })
  const [regla, setRegla] = useState<ReglaVigencia | null>(null)
  const [guardando, setGuardando] = useState(false)

  const cargar = useCallback(async () => {
    setCargando(true)
    try {
      const r = await api.get<Datos>(`/api/postgres/recaudos/vigencias?anio=${anio}`)
      setDatos(r); setRegla(r.regla)
    } catch (e) { handleApiError(e) } finally { setCargando(false) }
  }, [anio])
  useEffect(() => { cargar() }, [cargar])

  const vigencias = useMemo(() => [...(datos?.vigencias ?? [])].sort((a, b) => a.mes - b.mes), [datos])

  const accion = async (fn: () => Promise<unknown>, ok: string) => {
    setGuardando(true)
    try { await fn(); toast.success(ok); await cargar(); return true }
    catch (e) { handleApiError(e); return false }
    finally { setGuardando(false) }
  }

  const abrirEditar = (v: VigenciaConExtensiones) => {
    setEditando(v); setFechas({ primerDia: v.primerDia, ultimoDia: v.ultimoDia, opcionalDesde: v.opcionalDesde })
  }
  const abrirExtender = (v: VigenciaConExtensiones, gestorId = '') => {
    const previa = v.extensiones.find(e => e.gestorId === gestorId)
    setExtendiendo(v)
    setExt({ gestorIds: gestorId ? [gestorId] : [], ultimoDia: previa?.ultimoDia ?? '', motivo: previa?.motivo ?? '' })
  }

  const reglaCambio = regla && datos && JSON.stringify(regla) !== JSON.stringify(datos.regla)

  return (
    <DashboardLayout>
      <PermissionGuard permission={RecaudosPermission.VIGENCIAS_VER} showDefaultMessage>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Vigencias de cobro</h1>
            <p className="text-sm text-gray-500">
              Período en que cada gestor cobra. Empieza a las 00:00 del primer día y termina a las 24:00 del último;
              lleva el nombre del mes en que termina.
            </p>
          </div>
          {pestana === 'plazos' && (
            <label className="text-xs text-gray-600">Año
              <select value={anio} onChange={e => setAnio(Number(e.target.value))} className={CAMPO + ' w-28'}>
                {[-1, 0, 1, 2].map(d => { const a = Number(hoy.slice(0, 4)) + d; return <option key={a} value={a}>{a}</option> })}
              </select>
            </label>
          )}
        </div>

        <div className="mb-4 flex gap-6 border-b border-gray-200">
          {([['plazos', 'Gestión'], ['gestor', 'Gestión por gestor']] as const).map(([k, t]) => (
            <button key={k} type="button" onClick={() => setPestana(k)}
              className={`-mb-px border-b-2 pb-2 text-sm font-semibold ${pestana === k
                ? 'border-purple-600 text-purple-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>{t}</button>
          ))}
        </div>

        {pestana === 'gestor' ? <GestionPorGestor /> : <>

        {regla && (
          <div className="mb-4 rounded-xl border border-gray-200 bg-white p-4">
            <p className="text-sm font-semibold text-gray-800">Regla general</p>
            <p className="mb-3 text-xs text-gray-500">
              Se usa al crear las vigencias de un año. Las que ya existen no cambian: se editan una por una.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <label className="text-xs text-gray-600">Empieza el día (del mes anterior)
                <input type="number" min={1} max={31} value={regla.diaInicio} disabled={!puedeGestionar}
                  onChange={e => setRegla({ ...regla, diaInicio: Number(e.target.value) })} className={CAMPO} />
              </label>
              <label className="text-xs text-gray-600">Termina el día
                <input type="number" min={1} max={31} value={regla.diaFin} disabled={!puedeGestionar}
                  onChange={e => setRegla({ ...regla, diaFin: Number(e.target.value) })} className={CAMPO} />
              </label>
              <label className="text-xs text-gray-600">Contrato nuevo obligatorio hasta el día
                <input type="number" min={1} max={31} value={regla.diaOpcional} disabled={!puedeGestionar}
                  onChange={e => setRegla({ ...regla, diaOpcional: Number(e.target.value) })} className={CAMPO} />
              </label>
              {puedeGestionar && (
                <div className="flex items-end">
                  <button type="button" disabled={!reglaCambio || guardando}
                    onClick={() => accion(() => api.put('/api/postgres/recaudos/vigencias/regla', regla), 'Regla guardada')}
                    className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-40">
                    Guardar regla
                  </button>
                </div>
              )}
            </div>
            <p className="mt-2 text-xs text-gray-500">
              Un contrato creado hasta el día {regla.diaOpcional} es obligatorio en esa vigencia; desde el {regla.diaOpcional + 1}
              {' '}hasta el último día es opcional (todavía no le toca pagar la primera cuota).
            </p>
          </div>
        )}

        <div className="rounded-xl border border-gray-200 bg-white">
          <div className="flex items-center justify-between border-b border-gray-100 p-4">
            <p className="text-sm text-gray-600">{vigencias.length} de 12 vigencias de {anio}</p>
            {puedeGestionar && vigencias.length < 12 && (
              <button type="button" disabled={guardando}
                onClick={() => accion(() => api.post('/api/postgres/recaudos/vigencias', { anio }), `Vigencias de ${anio} creadas`)}
                className="rounded-lg bg-purple-600 px-3 py-2 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-40">
                {vigencias.length ? 'Crear las que faltan' : `Crear las vigencias de ${anio}`}
              </button>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50 text-xs uppercase text-gray-500">
                <tr>
                  <th className="px-4 py-2 text-left">Vigencia</th>
                  <th className="px-4 py-2 text-left">Primer día (00:00)</th>
                  <th className="px-4 py-2 text-left">Último día (24:00)</th>
                  <th className="px-4 py-2 text-left">Contratos opcionales desde</th>
                  <th className="px-4 py-2 text-left">Cobro extendido</th>
                  <th className="px-4 py-2 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {cargando && <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-400">Cargando…</td></tr>}
                {!cargando && !vigencias.length && (
                  <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-400">No hay vigencias de {anio}.</td></tr>
                )}
                {vigencias.map(v => {
                  const actual = v.primerDia <= hoy && hoy <= v.ultimoDia
                  return (
                    <tr key={v._id} className={`border-t border-gray-100 ${actual ? 'bg-purple-50' : ''}`}>
                      <td className="px-4 py-2 font-medium text-gray-900">
                        {etiquetaVigenciaRecaudo(v)}
                        {actual && <span className="ml-2 rounded-full bg-purple-600 px-2 py-0.5 text-[10px] font-semibold text-white">En curso</span>}
                      </td>
                      <td className="px-4 py-2 tabular-nums">{fmt(v.primerDia)}</td>
                      <td className="px-4 py-2 tabular-nums">{fmt(v.ultimoDia)}</td>
                      <td className="px-4 py-2 tabular-nums">{fmt(v.opcionalDesde)}</td>
                      <td className="px-4 py-2 text-xs">
                        {v.extensiones.length === 0 && <span className="text-gray-400">—</span>}
                        {v.extensiones.map(e => (
                          <div key={e._id} className="flex items-center gap-2" title={e.motivo || ''}>
                            <span>{e.gestorNombre || e.gestorId}: hasta el {fmt(e.ultimoDia)}</span>
                            {puedeExtender && (
                              <>
                                <button type="button" className="text-blue-600 hover:underline" onClick={() => abrirExtender(v, e.gestorId)}>cambiar</button>
                                <button type="button" className="text-red-600 hover:underline" disabled={guardando}
                                  onClick={() => accion(() => api.delete(`/api/postgres/recaudos/vigencias/${v._id}/extension?gestorId=${encodeURIComponent(e.gestorId)}`), 'Extensión quitada')}>
                                  quitar
                                </button>
                              </>
                            )}
                          </div>
                        ))}
                      </td>
                      <td className="px-4 py-2 text-right whitespace-nowrap">
                        {puedeGestionar && (
                          <button type="button" onClick={() => abrirEditar(v)}
                            className="mr-2 rounded-lg border border-gray-300 px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50">Editar</button>
                        )}
                        {puedeExtender && (
                          <button type="button" onClick={() => abrirExtender(v)}
                            className="rounded-lg border border-purple-300 px-3 py-1 text-xs font-medium text-purple-700 hover:bg-purple-50">Extender a un gestor</button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>

        </>}

        {editando && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setEditando(null)}>
            <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
              <h3 className="text-lg font-semibold text-gray-900">Editar {etiquetaVigenciaRecaudo(editando)}</h3>
              <p className="mb-3 text-xs text-gray-500">
                Si cambias el último día, la vigencia siguiente empieza al día siguiente; si cambias el primero, la anterior termina el día antes.
              </p>
              <div className="space-y-3">
                <label className="block text-xs text-gray-600">Primer día (desde las 00:00)
                  <input type="date" value={fechas.primerDia} onChange={e => setFechas({ ...fechas, primerDia: e.target.value })} className={CAMPO} />
                </label>
                <label className="block text-xs text-gray-600">Último día (hasta las 24:00)
                  <input type="date" value={fechas.ultimoDia} onChange={e => setFechas({ ...fechas, ultimoDia: e.target.value })} className={CAMPO} />
                </label>
                <label className="block text-xs text-gray-600">Contratos creados desde este día son opcionales
                  <input type="date" value={fechas.opcionalDesde} onChange={e => setFechas({ ...fechas, opcionalDesde: e.target.value })} className={CAMPO} />
                </label>
              </div>
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" onClick={() => setEditando(null)} className="rounded-lg border border-gray-300 px-4 py-2 text-sm">Cancelar</button>
                <button type="button" disabled={guardando}
                  onClick={async () => { if (await accion(() => api.patch(`/api/postgres/recaudos/vigencias/${editando._id}`, fechas), 'Vigencia actualizada')) setEditando(null) }}
                  className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-40">Guardar</button>
              </div>
            </div>
          </div>
        )}

        {extendiendo && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setExtendiendo(null)}>
            <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
              <h3 className="text-lg font-semibold text-gray-900">Extender el cobro — {etiquetaVigenciaRecaudo(extendiendo)}</h3>
              <p className="mb-3 text-xs text-gray-500">
                Sólo cambia el último día de los gestores que elijas (la vigencia termina el {fmt(extendiendo.ultimoDia)}). Los demás no se afectan.
              </p>
              <div className="space-y-3">
                <fieldset>
                  <legend className="text-xs text-gray-600">Gestores ({ext.gestorIds.length} elegido{ext.gestorIds.length === 1 ? '' : 's'})</legend>
                  <div className="mt-1 divide-y divide-gray-100 rounded-lg border border-gray-300">
                    <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm font-medium">
                      <input type="checkbox"
                        checked={!!datos?.gestores.length && ext.gestorIds.length === datos.gestores.length}
                        onChange={e => setExt({ ...ext, gestorIds: e.target.checked ? (datos?.gestores ?? []).map(g => g._id) : [] })} />
                      Todos
                    </label>
                    {datos?.gestores.map(g => (
                      <label key={g._id} className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm">
                        <input type="checkbox" checked={ext.gestorIds.includes(g._id)}
                          onChange={e => setExt({ ...ext, gestorIds: e.target.checked ? [...ext.gestorIds, g._id] : ext.gestorIds.filter(x => x !== g._id) })} />
                        {g.nombre}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <label className="block text-xs text-gray-600">Cobra hasta el (24:00)
                  <input type="date" min={extendiendo.ultimoDia} value={ext.ultimoDia} onChange={e => setExt({ ...ext, ultimoDia: e.target.value })} className={CAMPO} />
                </label>
                <label className="block text-xs text-gray-600">Motivo
                  <textarea rows={2} value={ext.motivo} onChange={e => setExt({ ...ext, motivo: e.target.value })} className={CAMPO} />
                </label>
              </div>
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" onClick={() => setExtendiendo(null)} className="rounded-lg border border-gray-300 px-4 py-2 text-sm">Cancelar</button>
                <button type="button" disabled={guardando || !ext.gestorIds.length || !ext.ultimoDia || ext.motivo.trim().length < 5}
                  onClick={async () => { if (await accion(() => api.put(`/api/postgres/recaudos/vigencias/${extendiendo._id}/extension`, ext), 'Extensión guardada')) setExtendiendo(null) }}
                  className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-40">Guardar</button>
              </div>
            </div>
          </div>
        )}
      </PermissionGuard>
    </DashboardLayout>
  )
}
