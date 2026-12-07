'use client'

import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { CheckCircleIcon, XCircleIcon } from '@heroicons/react/24/outline'
import DashboardLayout from '@/components/layout/DashboardLayout'
import { PermissionGuard } from '@/components/permissions/PermissionGuard'
import { ServicioPermission } from '@/types/permissions'
import { exportToExcel } from '@/lib/export-excel'
import { usePermissions } from '@/hooks/usePermissions'
import NivelacionesAgrupacionesTab from '@/components/servicio/NivelacionesAgrupacionesTab'
import NivelacionesPendientesTab from '@/components/servicio/NivelacionesPendientesTab'
import NivelacionesConfirmadasTab from '@/components/servicio/NivelacionesConfirmadasTab'
import NivelacionesHistorialTab from '@/components/servicio/NivelacionesHistorialTab'
import NivelacionesDepuracionTab from '@/components/servicio/NivelacionesDepuracionTab'
import PlazosNivelacionBanner from '@/components/servicio/PlazosNivelacionBanner'
import AvisoPlazoModal from '@/components/servicio/AvisoPlazoModal'
import AdicionarNivelacionModal from '@/components/servicio/AdicionarNivelacionModal'
import ConfirmacionCell from '@/components/servicio/ConfirmacionCell'
import ResumenNivelaciones from '@/components/servicio/ResumenNivelaciones'
import { etiquetaDuracionNivelacion, adicionAbierta, solicitudAbierta, MENSAJE_ADICION_CERRADA, MENSAJE_SOLICITUD_CERRADA } from '@/lib/nivelacion-confirmacion'

interface Row {
  academicaId: string
  curso: string | null
  nombre: string
  salon: string | null
  leccion: string | null
  tema: string | null
  guia: string | null
  conteo: number
  fecha: string | null
  /** Hora y duración SUGERIDAS por el guía (la duración falta en solicitudes viejas). */
  hora: string | null
  duracionMin: number | null
  motivo: string | null
  confirmadoEn: string | null
  confirmadoPor: string | null
  /** Devuelta desde Agrupaciones: ya estuvo aprobada y se deshizo. */
  devueltaEn: string | null
  devueltaPor: string | null
  /** Recuperada desde el Histórico: el cron la había cancelado sin confirmar. */
  recuperadaEn: string | null
  recuperadaPor: string | null
}
interface Guia { id: string; nombre: string }

type Tab = 'solicitudes' | 'agrupaciones' | 'pendientes' | 'confirmadas' | 'depuracion' | 'historial'

/**
 * Solicitudes: lo que el Guía pidió y aún nadie resolvió (ACADEMICA.nivelacion).
 * Aprobar aquí NO agenda: marca la solicitud como aprobada y la manda a
 * Agrupaciones, donde se juntan por curso y lección para dictar UNA nivelación
 * a varios alumnos en vez de una por cabeza.
 */
function SolicitudesTab({ onCount, onMoved, refreshKey = 0 }: {
  onCount?: (n: number) => void
  /** Aprobar o cancelar saca la solicitud de aquí y la mete en otra pestaña. */
  onMoved?: () => void
  /** Cambia cuando otra pestaña mueve una nivelación (p. ej. la devuelve aquí). */
  refreshKey?: number
}) {
  const { hasPermission, userRole } = usePermissions()
  const canGestion = hasPermission(ServicioPermission.NIVELACIONES_GESTION as any)
  const esAdmin = userRole === 'SUPER_ADMIN' || userRole === 'ADMIN'
  const [avisoPlazo, setAvisoPlazo] = useState<string | null>(null)
  /** Plazo semanal: Servicio adiciona hasta el jueves 12:00 y el guía solicita
   *  hasta el miércoles 12:00 (se reabren el sábado). El botón sigue a la vista y
   *  el intento fuera de plazo muestra el aviso. */
  const abrirAdicionar = () => {
    if (!esAdmin) {
      if (userRole === 'GUIA' && !solicitudAbierta()) { setAvisoPlazo(MENSAJE_SOLICITUD_CERRADA); return }
      if (userRole !== 'GUIA' && !adicionAbierta()) { setAvisoPlazo(MENSAJE_ADICION_CERRADA); return }
    }
    setAdicionar(true)
  }

  const [curso, setCurso] = useState('')
  const [salon, setSalon] = useState('')
  const [leccion, setLeccion] = useState('')
  const [guia, setGuia] = useState('')
  const [usuario, setUsuario] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')

  const [rows, setRows] = useState<Row[]>([])
  const [cursos, setCursos] = useState<string[]>([])
  const [salones, setSalones] = useState<string[]>([])
  const [lecciones, setLecciones] = useState<string[]>([])
  const [guias, setGuias] = useState<Guia[]>([])
  const [loading, setLoading] = useState(true)
  /** Rol GUIA: el servidor ya acota a lo suyo, así que el filtro de Guía sobra. */
  const [soloPropios, setSoloPropios] = useState(false)
  const [adicionar, setAdicionar] = useState(false)
  const [acting, setActing] = useState<string | null>(null)

  const fetchData = useCallback(async (f?: Record<string, string>) => {
    setLoading(true)
    try {
      const qs = new URLSearchParams()
      Object.entries(f || {}).forEach(([k, v]) => { if (v) qs.set(k, v) })
      const r = await fetch(`/api/postgres/reports/servicio/nivelaciones?${qs}`, { cache: 'no-store' }).then(x => x.json())
      if (r.error) throw new Error(r.error)
      setRows(r.rows || [])
      setCursos(r.cursos || []); setSalones(r.salones || []); setLecciones(r.lecciones || []); setGuias(r.guias || [])
      setSoloPropios(!!r.soloPropios)
      onCount?.(r.rows?.length || 0)
    } catch (e: any) {
      toast.error(e?.message || 'Error al cargar')
    } finally {
      setLoading(false)
    }
  }, [onCount])

  useEffect(() => { fetchData() }, [fetchData])

  // Esta pestaña era la única que no recargaba con las demás: no hacía falta,
  // porque nada volvía a ella. Desde que Agrupaciones puede DEVOLVER una
  // nivelación, sin esto no aparecería hasta recargar la página. Con los filtros
  // vigentes, como las otras.
  useEffect(() => {
    if (!refreshKey) return
    fetchData({ curso, salon, leccion, guia, usuario, startDate, endDate })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])

  const aplicar = () => fetchData({ curso, salon, leccion, guia, usuario, startDate, endDate })
  const borrar = () => {
    setCurso(''); setSalon(''); setLeccion(''); setGuia(''); setUsuario(''); setStartDate(''); setEndDate('')
    fetchData()
  }
  const exportar = () => {
    exportToExcel(rows, [
      { header: 'Fecha solicitud', accessor: r => (r.fecha ? new Date(r.fecha).toLocaleDateString('es-CL') : '') },
      { header: 'Curso', accessor: r => r.curso || '' },
      { header: 'Nombre', accessor: r => r.nombre || '' },
      { header: 'Salón', accessor: r => r.salon || '' },
      { header: 'Lección', accessor: r => r.leccion || '' },
      { header: 'Tema', accessor: r => r.tema || '' },
      { header: 'Guía', accessor: r => r.guia || '' },
      { header: 'Hora sugerida', accessor: r => r.hora || '' },
      { header: 'Duración sugerida', accessor: r => etiquetaDuracionNivelacion(r.duracionMin) },
      { header: 'Motivo', accessor: r => r.motivo || '' },
      { header: 'Conteo', accessor: r => (r.conteo ?? '') },
      { header: 'Confirmación', accessor: r => (r.confirmadoEn ? (r.confirmadoPor === 'SERVICIO' ? 'Confirmada (Servicio)' : 'Confirmada') : 'Sin confirmar') },
      { header: 'Devuelta de Agrupaciones', accessor: r => (r.devueltaEn ? `${new Date(r.devueltaEn).toLocaleDateString('es-CL')}${r.devueltaPor ? ` · ${r.devueltaPor}` : ''}` : '') },
      { header: 'Recuperada del Histórico', accessor: r => (r.recuperadaEn ? `${new Date(r.recuperadaEn).toLocaleDateString('es-CL')}${r.recuperadaPor ? ` · ${r.recuperadaPor}` : ''}` : '') },
    ], 'nivelaciones')
  }

  const accion = async (r: Row, tipo: 'aprobar' | 'cancelar') => {
    setActing(r.academicaId + tipo)
    try {
      const res = await fetch(`/api/postgres/students/${r.academicaId}/nivelacion`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [tipo]: true }),
      }).then(x => x.json())
      if (res.error) throw new Error(res.error)
      toast.success(tipo === 'aprobar' ? 'Aprobada — pasa a Agrupaciones' : 'Nivelación cancelada')
      // quitar la fila de la lista (ya resuelta)
      setRows(prev => {
        const next = prev.filter(x => x.academicaId !== r.academicaId)
        onCount?.(next.length)
        return next
      })
      onMoved?.()   // la nivelación cambió de pestaña: las demás deben recargar
    } catch (e: any) {
      toast.error(e?.message || 'Error')
    } finally {
      setActing(null)
    }
  }

  return (
    <div>
      {/* Filtros */}
      <div className="bg-white border border-gray-200 rounded-xl p-4 mb-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-3">
          <div>
            <label htmlFor="so-usuario" className="block text-xs font-medium text-gray-500 mb-1">Usuario</label>
            <input id="so-usuario" type="text" value={usuario} onChange={e => setUsuario(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') aplicar() }}
              placeholder="Nombre o documento"
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
          </div>
          <div>
            <label htmlFor="so-curso" className="block text-xs font-medium text-gray-500 mb-1">Curso</label>
            <select id="so-curso" value={curso} onChange={e => setCurso(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
              <option value="">Todos</option>{cursos.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="so-salon" className="block text-xs font-medium text-gray-500 mb-1">Salón</label>
            <select id="so-salon" value={salon} onChange={e => setSalon(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
              <option value="">Todos</option>{salones.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="so-leccion" className="block text-xs font-medium text-gray-500 mb-1">Lección</label>
            <select id="so-leccion" value={leccion} onChange={e => setLeccion(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
              <option value="">Todas</option>{lecciones.map(l => <option key={l} value={l}>{l}</option>)}
            </select>
          </div>
          {!soloPropios && (
            <div>
              <label htmlFor="so-guia" className="block text-xs font-medium text-gray-500 mb-1">Guía</label>
              <select id="so-guia" value={guia} onChange={e => setGuia(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
                <option value="">Todos</option>{guias.map(g => <option key={g.id} value={g.id}>{g.nombre}</option>)}
              </select>
            </div>
          )}
          <div>
            <label htmlFor="so-desde" className="block text-xs font-medium text-gray-500 mb-1">Fecha inicial</label>
            <input id="so-desde" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
          </div>
          <div>
            <label htmlFor="so-hasta" className="block text-xs font-medium text-gray-500 mb-1">Fecha final</label>
            <input id="so-hasta" type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 mt-4">
          <PermissionGuard anyPermissions={[ServicioPermission.NIVELACIONES_ADICIONAR, ServicioPermission.NIVELACIONES_GESTION] as any}>
            <button type="button" onClick={abrirAdicionar}
              className="px-4 py-2 text-sm bg-orange-600 text-white rounded-lg hover:bg-orange-700 font-medium">
              + Adicionar Nivelación</button>
          </PermissionGuard>
          <button type="button" onClick={aplicar} disabled={loading}
            className="px-4 py-2 text-sm bg-primary-600 text-white rounded-lg hover:bg-primary-700 disabled:opacity-50 font-medium">Aplicar filtros</button>
          <button type="button" onClick={borrar}
            className="px-3 py-2 text-sm border border-gray-300 rounded-lg text-gray-600 hover:bg-gray-50">Borrar filtros</button>
          <PermissionGuard permission={ServicioPermission.NIVELACIONES_EXPORTAR}>
            <button type="button" onClick={exportar} disabled={!rows.length}
              className="px-3 py-2 text-sm bg-green-100 text-green-700 rounded-lg hover:bg-green-200 disabled:opacity-50 font-medium">Exportar CSV</button>
          </PermissionGuard>
          <ResumenNivelaciones rows={rows} totalLabel="Pendientes" />
        </div>
      </div>

      {avisoPlazo && <AvisoPlazoModal mensaje={avisoPlazo} onClose={() => setAvisoPlazo(null)} />}
      {adicionar && (
        <AdicionarNivelacionModal
          onClose={() => setAdicionar(false)}
          onCreated={() => fetchData({ curso, salon, leccion, guia, startDate, endDate })}
        />
      )}

      {/* Tabla */}
      <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr>
                {/* Aprobar/Cancelar sólo para quien gestiona: al guía no le sirven
                    dos columnas de botones apagados. */}
                {['Fecha solicitud', 'Curso', 'Nombre', 'Salón', 'Lección (tema)', 'Hora sugerida', 'Guía', 'Conteo', 'Confirmación',
                  ...(canGestion ? ['Aprobar', 'Cancelar'] : [])].map(h => (
                  <th key={h} className="px-3 py-2.5 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={canGestion ? 11 : 9} className="px-3 py-10 text-center text-gray-400">Cargando…</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={canGestion ? 11 : 9} className="px-3 py-10 text-center text-gray-400">Sin nivelaciones pendientes</td></tr>
              ) : rows.map((r) => (
                <tr key={r.academicaId} className="border-b border-gray-100 hover:bg-gray-50">
                  <td className="px-3 py-2 text-xs text-gray-500 whitespace-nowrap">
                    {r.fecha ? new Date(r.fecha).toLocaleDateString('es-CL') : '—'}
                    {r.devueltaEn && (
                      <span className="block mt-0.5 text-amber-700 font-medium"
                        title={`Devuelta desde Agrupaciones${r.devueltaPor ? ` por ${r.devueltaPor}` : ''} el ${new Date(r.devueltaEn).toLocaleDateString('es-CL')}`}>
                        ↩ Devuelta
                      </span>
                    )}
                    {r.recuperadaEn && (
                      <span className="block mt-0.5 text-sky-700 font-medium"
                        title={`Recuperada desde el Histórico${r.recuperadaPor ? ` por ${r.recuperadaPor}` : ''} el ${new Date(r.recuperadaEn).toLocaleDateString('es-CL')} (la había cancelado el sistema por falta de confirmación)`}>
                        ↺ Recuperada
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-gray-700 whitespace-nowrap">{r.curso || '—'}</td>
                  <td className="px-3 py-2 font-medium whitespace-nowrap">
                    {r.nombre ? (
                      <button
                        type="button"
                        onClick={() => window.open(`/student/${r.academicaId}`, '_blank', 'noopener,noreferrer')}
                        className="text-primary-600 hover:text-primary-800 hover:underline"
                        title="Ver perfil del beneficiario"
                      >
                        {r.nombre}
                      </button>
                    ) : <span className="text-gray-900">—</span>}
                  </td>
                  <td className="px-3 py-2 text-gray-600">{r.salon || '—'}</td>
                  <td className="px-3 py-2 text-gray-600">
                    <span className="font-medium text-gray-800">{r.leccion || '—'}</span>
                    {r.tema && <span className="block text-xs text-gray-400 truncate max-w-[220px]" title={r.tema}>{r.tema}</span>}
                    {r.motivo && <span className="block text-xs text-amber-700 truncate max-w-[220px]" title={r.motivo}>{r.motivo}</span>}
                  </td>
                  <td className="px-3 py-2 text-gray-600 whitespace-nowrap" title="Hora y duración sugeridas por el guía; el Área de Nivelación decide cómo se realiza">
                    {r.hora || '—'}
                    {r.duracionMin ? <span className="block text-xs text-gray-400">{etiquetaDuracionNivelacion(r.duracionMin)}</span> : null}
                  </td>
                  <td className="px-3 py-2 text-gray-600 whitespace-nowrap">{r.guia || '—'}</td>
                  <td className="px-3 py-2">
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-700">{r.conteo}</span>
                  </td>
                  <td className="px-3 py-2">
                    <ConfirmacionCell
                      academicaId={r.academicaId}
                      fechaSolicitud={r.fecha}
                      confirmadoEn={r.confirmadoEn ?? null}
                      confirmadoPor={r.confirmadoPor ?? null}
                      puedeGestionar={canGestion}
                      onConfirmed={() => fetchData({ curso, salon, leccion, guia, startDate, endDate })}
                    />
                  </td>
                  {canGestion && <>
                  <td className="px-3 py-2">
                    <button type="button" title="Aprobar — pasa a Agrupaciones para agendarla en grupo"
                      onClick={() => accion(r, 'aprobar')}
                      disabled={!canGestion || acting === r.academicaId + 'aprobar'}
                      className="p-1.5 rounded-lg text-green-600 hover:bg-green-50 disabled:opacity-40 disabled:cursor-not-allowed">
                      <CheckCircleIcon className="h-6 w-6" />
                    </button>
                  </td>
                  <td className="px-3 py-2">
                    <button type="button" title="Cancelar nivelación"
                      onClick={() => accion(r, 'cancelar')}
                      disabled={!canGestion || acting === r.academicaId + 'cancelar'}
                      className="p-1.5 rounded-lg text-red-600 hover:bg-red-50 disabled:opacity-40 disabled:cursor-not-allowed">
                      <XCircleIcon className="h-6 w-6" />
                    </button>
                  </td>
                  </>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

function NivelacionesContent() {
  const [tab, setTab] = useState<Tab>('solicitudes')
  const [solCount, setSolCount] = useState<number | null>(null)
  const [agrCount, setAgrCount] = useState<number | null>(null)
  const [penCount, setPenCount] = useState<number | null>(null)
  const [confCount, setConfCount] = useState<number | null>(null)
  const [depCount, setDepCount] = useState<number | null>(null)
  /** Sube cada vez que una pestaña mueve una nivelación a otra: todas recargan. */
  const [refreshKey, setRefreshKey] = useState(0)

  // Agrupaciones y Pendientes son el trabajo del Área de Nivelación: cada una
  // tiene su permiso. Sin él la pestaña ni se monta (su endpoint respondería 403).
  const { hasPermission } = usePermissions()
  const verAgrupaciones = hasPermission(ServicioPermission.NIVELACIONES_AGRUPACIONES_VER as any)
  const verPendientes = hasPermission(ServicioPermission.NIVELACIONES_PENDIENTES_VER as any)
  const verDepuracion = hasPermission(ServicioPermission.NIVELACIONES_DEPURACION as any)

  const tabs: Array<{ id: Tab; label: string; count: number | null }> = [
    { id: 'solicitudes', label: 'Solicitudes', count: solCount },
    ...(verAgrupaciones ? [{ id: 'agrupaciones' as Tab, label: 'Agrupaciones', count: agrCount }] : []),
    ...(verPendientes ? [{ id: 'pendientes' as Tab, label: 'Pendientes', count: penCount }] : []),
    { id: 'confirmadas', label: 'Confirmadas', count: confCount },
    ...(verDepuracion ? [{ id: 'depuracion' as Tab, label: 'Depuración', count: depCount }] : []),
    { id: 'historial', label: 'Histórico', count: null },
  ]

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <h1 className="text-2xl font-bold text-gray-900 mb-1">Nivelaciones</h1>
      <p className="text-gray-500 mb-4">El recorrido de una nivelación: la pide el Guía, se aprueba, se agrupa para dictarla y, con la asistencia marcada, pasa al histórico.</p>

      <PlazosNivelacionBanner />

      <nav className="flex gap-1 border-b border-gray-200 mb-5 -mb-px">
        {tabs.map(t => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors ${
              tab === t.id
                ? 'border-primary-600 text-primary-700'
                : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
            }`}
          >
            {t.label}
            {t.count !== null && (
              <span className={`ml-2 inline-flex items-center px-1.5 py-0.5 rounded-full text-xs font-semibold ${
                tab === t.id ? 'bg-primary-100 text-primary-700' : 'bg-gray-100 text-gray-600'
              }`}>{t.count}</span>
            )}
          </button>
        ))}
      </nav>

      {/* Las pestañas se mantienen montadas (ocultas con `hidden`) para no perder
          filtros ni selección al conmutar entre ellas. */}
      <div className={tab === 'solicitudes' ? '' : 'hidden'}>
        <SolicitudesTab onCount={setSolCount} refreshKey={refreshKey} onMoved={() => setRefreshKey(k => k + 1)} />
      </div>
      {verAgrupaciones && (
        <div className={tab === 'agrupaciones' ? '' : 'hidden'}>
          <NivelacionesAgrupacionesTab onCount={setAgrCount} refreshKey={refreshKey} onMoved={() => setRefreshKey(k => k + 1)} />
        </div>
      )}
      {verPendientes && (
        <div className={tab === 'pendientes' ? '' : 'hidden'}>
          <NivelacionesPendientesTab onCount={setPenCount} refreshKey={refreshKey} onMoved={() => setRefreshKey(k => k + 1)} />
        </div>
      )}
      <div className={tab === 'confirmadas' ? '' : 'hidden'}>
        <NivelacionesConfirmadasTab onCount={setConfCount} refreshKey={refreshKey} />
      </div>
      {verDepuracion && (
        <div className={tab === 'depuracion' ? '' : 'hidden'}>
          <NivelacionesDepuracionTab onCount={setDepCount} refreshKey={refreshKey} onMoved={() => setRefreshKey(k => k + 1)} />
        </div>
      )}
      <div className={tab === 'historial' ? '' : 'hidden'}>
        <NivelacionesHistorialTab refreshKey={refreshKey} onMoved={() => setRefreshKey(k => k + 1)} />
      </div>
    </div>
  )
}

export default function NivelacionesPage() {
  return (
    <DashboardLayout>
      <PermissionGuard permission={ServicioPermission.NIVELACIONES_VER} showDefaultMessage>
        <NivelacionesContent />
      </PermissionGuard>
    </DashboardLayout>
  )
}
