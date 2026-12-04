'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import DashboardLayout from '@/components/layout/DashboardLayout'
import { PermissionGuard } from '@/components/permissions/PermissionGuard'
import { usePermissions } from '@/hooks/usePermissions'
import { AcademicoPermission, Role } from '@/types/permissions'
import RptAcademicoSinGestionTab from '@/components/academic/RptAcademicoSinGestionTab'
import EventosRegistradosTab from '@/components/academic/EventosRegistradosTab'
import {
  ExclamationTriangleIcon,
  ArrowPathIcon,
  UserCircleIcon,
} from '@heroicons/react/24/outline'
import toast from 'react-hot-toast'
import {
  AutorizaCelda, AutorizaEncabezado, ConfirmarAutorizacionMasiva, IrEnlace,
  enviarAutorizacion, avisarResultado, irBloqueadoParaGuia, useLoteAutorizacion,
  type FilaAutorizable,
} from '@/components/academic/AutorizaGestion'

/**
 * "Procesos sin gestión" (antes "Sesiones sin gestión"; la ruta no cambió) —
 * backlog de eventos pasados (sin contar hoy) que el guía no registró dentro de
 * su ventana. Default: ayer + todos los guías. El coordinador entra desde la
 * columna "Ir" y gestiona el cierre con bypass de ventana.
 *
 * El rol GUIA ve SÓLO lo suyo. El alcance lo aplica el SERVIDOR con el correo de
 * la sesión; aquí sólo se quita lo que para él no tiene sentido (el filtro y la
 * columna de Guía, el contador de guías involucrados).
 *
 * Columna "Autoriza" (entre Hace e Ir, en las tres pestañas): Coordinación marca
 * qué procesos YA VENCIDOS puede gestionar el guía igualmente. Sin la marca, el
 * «Ir» del guía sale apagado; dentro del plazo no hace falta. La casilla del
 * encabezado marca todas las filas visibles. Las piezas viven en
 * `components/academic/AutorizaGestion`, y la regla real en el servidor.
 */

interface AdvisorOption {
  _id: string
  nombre: string
}

interface Item extends FilaAutorizable {
  eventoId: string
  fechaEvento: string | null
  tipo: 'SESSION' | 'CLUB' | string
  nivel: string | null
  step: string | null
  campaign: string | null
  curso: string | null
  salon: string | null
  tituloEvento: string | null
  nombreEvento: string | null
  advisorId: string | null
  advisorNombre: string
  advisorFoto: string | null
  inscritos: number
  asistioMarcados: number
}

interface AdminItem extends FilaAutorizable {
  eventoId: string
  eventGroupId: string
  fechaInicio: string
  tipo: string
  titulo: string | null
  horas: number
  advisorId: string | null
  advisorNombre: string | null
  advisorEmail: string | null
}

type Tab = 'academicas' | 'admin' | 'reporte' | 'registrados'

const PAD = (n: number) => String(n).padStart(2, '0')

/** "YYYY-MM-DD" en la TZ local del navegador. */
function ymdLocal(d: Date): string {
  return `${d.getFullYear()}-${PAD(d.getMonth() + 1)}-${PAD(d.getDate())}`
}

function yesterdayLocal(): string {
  const d = new Date()
  d.setDate(d.getDate() - 1)
  return ymdLocal(d)
}

/** Hora local del navegador en HH:MM (24h). */
function horaLocal(iso: string | null): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleTimeString('es', {
      hour: '2-digit', minute: '2-digit', hour12: false,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    })
  } catch { return '—' }
}

/** Fecha local del navegador formateada como "Mar 4 jun". */
function fechaCorta(iso: string | null): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleDateString('es', {
      weekday: 'short', day: 'numeric', month: 'short',
    })
  } catch { return '—' }
}

/** Días transcurridos desde fechaEvento hasta NOW (floor, en días enteros). */
function diasDesde(iso: string | null): number {
  if (!iso) return 0
  const ms = Date.now() - new Date(iso).getTime()
  return Math.max(0, Math.floor(ms / (1000 * 60 * 60 * 24)))
}

export default function SesionesSinGestionPage() {
  const [startDate, setStartDate] = useState<string>(yesterdayLocal())
  const [endDate, setEndDate] = useState<string>(yesterdayLocal())
  const [advisorId, setAdvisorId] = useState<string>('')
  const [tipo, setTipo] = useState<string>('')
  const [campaign, setCampaign] = useState<string>('')

  const [advisors, setAdvisors] = useState<AdvisorOption[]>([])
  const [advisorsLoading, setAdvisorsLoading] = useState(true)

  const [items, setItems] = useState<Item[]>([])
  const [adminItems, setAdminItems] = useState<AdminItem[]>([])
  // La lista viene recortada a las más recientes; el total real lo calcula el servidor.
  const [recorte, setRecorte] = useState<{ totalReal: number; limite: number } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('academicas')

  // La pestaña del Reporte Académico se gobierna sola (rango semanal propio);
  // aquí sólo se recibe su total para poder mostrarlo en la solapa.
  const { hasPermission, isLoading: permisosCargando, isRole } = usePermissions()
  const verSesiones = hasPermission(AcademicoPermission.SESIONES_SIN_GESTION_VER)
  const verReporte = hasPermission(AcademicoPermission.RPT_ACADEMICO_SIN_GESTION_VER)
  const esGuia = isRole(Role.ADVISOR) // Role.ADVISOR = 'GUIA'
  // Cierre masivo (casilla por fila). El servidor lo vuelve a validar.
  const puedeCerrar = !esGuia && hasPermission(AcademicoPermission.SESIONES_SIN_GESTION_CERRAR)
  const [seleccion, setSeleccion] = useState<Set<string>>(new Set())
  const [cierre, setCierre] = useState<{ motivo: string; enviando: boolean } | null>(null)
  // Lo dice el servidor con cada lista: permiso propio y no ser guía.
  const [puedeAutorizar, setPuedeAutorizar] = useState(false)
  const { data: sesion } = useSession()
  const nombreSesion = (sesion?.user as any)?.name || (sesion?.user as any)?.email || null
  const lote = useLoteAutorizacion()
  const [rptCount, setRptCount] = useState<number | null>(null)
  const arranco = useRef(false)

  // Cargar guías activos para el dropdown. El guía no elige guía: ve lo suyo.
  useEffect(() => {
    if (permisosCargando) return
    if (esGuia) { setAdvisorsLoading(false); return }
    fetch('/api/postgres/guias')
      .then(r => r.json())
      .then(j => {
        const list = (j.advisors || j.data || j.items || []) as any[]
        setAdvisors(
          list
            .filter(a => a.activo !== false)
            .map(a => ({ _id: a._id, nombre: a.nombreCompleto || `${a.primerNombre || ''} ${a.primerApellido || ''}`.trim() || a.email || a._id }))
            .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
        )
      })
      .catch(() => setAdvisors([]))
      .finally(() => setAdvisorsLoading(false))
  }, [permisosCargando, esGuia])

  const load = async () => {
    if (!startDate || !endDate) { toast.error('Selecciona un rango válido'); return }
    setLoading(true); setError(null)
    try {
      const tz = (() => {
        try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Bogota' }
        catch { return 'America/Bogota' }
      })()
      const qsBase = new URLSearchParams({ startDate, endDate, tz })
      if (advisorId) qsBase.set('advisorId', advisorId)

      // Cargar ambas listas en paralelo — la tab muestra solo la activa pero
      // mantenemos contadores actualizados sin doble click.
      const academicQs = new URLSearchParams(qsBase)
      if (tipo) academicQs.set('tipo', tipo)
      const [rAc, rAd] = await Promise.all([
        fetch(`/api/postgres/reports/academico/sesiones-sin-gestion?${academicQs}`),
        fetch(`/api/postgres/reports/academico/admin-events-sin-registrar?${qsBase}`),
      ])
      const [jAc, jAd] = await Promise.all([rAc.json(), rAd.json()])
      if (!rAc.ok || !jAc.success) throw new Error(jAc?.error || `Error ${rAc.status}`)
      setItems(jAc.items as Item[])
      setSeleccion(new Set())
      setRecorte(jAc.recortado ? { totalReal: Number(jAc.totalReal), limite: Number(jAc.limite) } : null)
      setPuedeAutorizar(jAc.puedeAutorizar === true)
      if (rAd.ok && jAd.success) setAdminItems(jAd.items as AdminItem[])
      else setAdminItems([])
    } catch (e: any) {
      setError(e?.message || 'Error al cargar')
      setItems([]); setAdminItems([]); setRecorte(null)
    } finally {
      setLoading(false)
    }
  }

  // Carga inicial con defaults (ayer). Espera a que los permisos resuelvan: si
  // el usuario sólo tiene el del Reporte Académico, no se consulta lo que no
  // puede ver y se abre directo en esa pestaña.
  useEffect(() => {
    if (permisosCargando || arranco.current) return
    arranco.current = true
    if (verSesiones) load()
    else if (verReporte) setTab('reporte')
  }, [permisosCargando, verSesiones, verReporte]) // eslint-disable-line react-hooks/exhaustive-deps

  // Campañas presentes en lo cargado. Se arma con TODAS las filas del rango (no
  // con las ya filtradas), así el desplegable no se vacía al elegir una.
  const campanias = useMemo(() => {
    const set = new Set(items.map(i => (i.campaign || '').trim()).filter(Boolean))
    return Array.from(set).sort()
  }, [items])

  // El filtro de campaña se aplica en el cliente: las filas del rango ya vienen
  // todas, y así los KPIs y el contador de la pestaña se recalculan solos.
  const itemsFiltrados = useMemo(
    () => (campaign ? items.filter(i => (i.campaign || '').trim() === campaign) : items),
    [items, campaign])

  // KPIs derivados
  const stats = useMemo(() => {
    const total = itemsFiltrados.length
    const sinAsistencia = itemsFiltrados.filter(i => i.asistioMarcados === 0).length
    const conAsistenciaParcial = itemsFiltrados.filter(i => i.asistioMarcados > 0 && !i.inscritos).length
    const advisorsDistintos = new Set(itemsFiltrados.map(i => i.advisorId || '__')).size
    const vencidas = itemsFiltrados.filter(i => i.vencido).length
    const autorizadas = itemsFiltrados.filter(i => i.vencido && i.autorizado).length
    return { total, sinAsistencia, conAsistenciaParcial, advisorsDistintos, vencidas, autorizadas }
  }, [itemsFiltrados])

  // ── Columna "Autoriza" ──────────────────────────────────────────────────────
  // Se escribe en el servidor y se refleja en la lista sin recargarla; lo que el
  // servidor omite (ya gestionado, aún en plazo) se queda como estaba.
  const aplicarSesiones = async (ids: string[], autorizar: boolean) => {
    const r = await enviarAutorizacion({ tipo: 'SESION', autorizar, refIds: ids })
    const omit = new Set(r.omitidos.map(o => o.refId))
    const ahora = new Date().toISOString()
    setItems(prev => prev.map(it => (ids.includes(it.eventoId) && !omit.has(it.eventoId))
      ? { ...it, autorizado: autorizar, autorizadoPor: autorizar ? nombreSesion : null, autorizadoEn: autorizar ? ahora : null }
      : it))
    avisarResultado(r, autorizar)
  }
  const aplicarEventosAdmin = async (ids: string[], autorizar: boolean) => {
    const r = await enviarAutorizacion({ tipo: 'EVENTO_ADMIN', autorizar, refIds: ids })
    const omit = new Set(r.omitidos.map(o => o.refId))
    const ahora = new Date().toISOString()
    setAdminItems(prev => prev.map(it => (ids.includes(it.eventoId) && !omit.has(it.eventoId))
      ? { ...it, autorizado: autorizar, autorizadoPor: autorizar ? nombreSesion : null, autorizadoEn: autorizar ? ahora : null }
      : it))
    avisarResultado(r, autorizar)
  }
  const toggleUna = async (fn: (ids: string[], a: boolean) => Promise<void>, id: string, autorizar: boolean) => {
    lote.setOcupado(true)
    try { await fn([id], autorizar) }
    catch (e: any) { toast.error(e?.message || 'No se pudo guardar') }
    finally { lote.setOcupado(false) }
  }
  // La casilla del encabezado: todas las VISIBLES (con los filtros) y vencidas.
  const toggleTodasSesiones = (autorizar: boolean) => {
    const ids = itemsFiltrados.filter(i => i.vencido && i.autorizado !== autorizar).map(i => i.eventoId)
    if (!ids.length) return
    lote.setPendiente({ autorizar, total: ids.length, queSon: 'sesiones', ejecutar: () => aplicarSesiones(ids, autorizar) })
  }
  const toggleTodosEventosAdmin = (autorizar: boolean) => {
    const ids = adminItems.filter(i => i.vencido && i.autorizado !== autorizar).map(i => i.eventoId)
    if (!ids.length) return
    lote.setPendiente({ autorizar, total: ids.length, queSon: 'eventos administrativos', ejecutar: () => aplicarEventosAdmin(ids, autorizar) })
  }
  /** «Ir» de un evento administrativo: el panel del guía en ese mes, con el modal del evento abierto. */
  const hrefEventoAdmin = (it: AdminItem) => {
    const d = new Date(it.fechaInicio)
    const mes = isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${PAD(d.getMonth() + 1)}`
    const qs = new URLSearchParams({ email: it.advisorEmail || '', adminEvent: it.eventoId })
    if (mes) qs.set('mes', mes)
    return `/panel-advisor?${qs}`
  }

  // ── Cierre masivo ──────────────────────────────────────────────────────────
  const visiblesIds = itemsFiltrados.map(i => i.eventoId)
  const selVisibles = visiblesIds.filter(id => seleccion.has(id)).length
  const toggleSel = (id: string) => setSeleccion(prev => {
    const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n
  })
  const toggleSelTodas = () => setSeleccion(prev => {
    const n = new Set(prev)
    if (selVisibles === visiblesIds.length) visiblesIds.forEach(id => n.delete(id))
    else visiblesIds.forEach(id => n.add(id))
    return n
  })
  const confirmarCierre = async () => {
    if (!cierre) return
    const ids = visiblesIds.filter(id => seleccion.has(id))
    setCierre({ ...cierre, enviando: true })
    try {
      const r = await fetch('/api/postgres/reports/academico/sesiones-sin-gestion/cerrar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventoIds: ids, motivo: cierre.motivo }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j?.success) throw new Error(j?.details || j?.error || `Error ${r.status}`)
      toast.success(`${j.cerradas} sesión(es) cerradas` + (j.SIN_ASISTENTES ? ` (${j.SIN_ASISTENTES} sin asistentes)` : '')
        + (j.omitidas ? ` · ${j.omitidas} omitida(s): ya estaban cerradas o aún no ocurren` : ''), { duration: 7000 })
      setCierre(null)
      await load()
    } catch (e: any) {
      toast.error(e?.message || 'No se pudo cerrar', { duration: 7000 })
      setCierre(c => (c ? { ...c, enviando: false } : c))
    }
  }

  const resetToDefault = () => {
    setStartDate(yesterdayLocal())
    setEndDate(yesterdayLocal())
    setAdvisorId('')
    setTipo('')
    setCampaign('')
  }

  return (
    <DashboardLayout>
      <PermissionGuard anyPermissions={[
        AcademicoPermission.SESIONES_SIN_GESTION_VER,
        AcademicoPermission.RPT_ACADEMICO_SIN_GESTION_VER,
      ]}>
        <div className="space-y-5 pb-10">
          {/* Header */}
          <div className="flex items-start justify-between flex-wrap gap-3">
            <div className="flex items-start gap-3">
              <div className="inline-flex items-center justify-center w-12 h-12 bg-amber-100 rounded-full flex-shrink-0">
                <ExclamationTriangleIcon className="h-7 w-7 text-amber-600" />
              </div>
              <div>
                <h1 className="text-2xl font-bold text-gray-900">Procesos sin gestión</h1>
                <p className="text-sm text-gray-500 mt-0.5">
                  {esGuia
                    ? (tab === 'reporte'
                      ? 'Tus salones que tuvieron clase y NO cerraron su informe semanal. Default: semana pasada. IMPULSA no aplica.'
                      : 'Tus sesiones y eventos pasados que quedaron sin registrar. Si el plazo ya venció, sólo puedes gestionarlos cuando Coordinación los autorice (columna Autoriza). Default: ayer. Hoy se excluye (aún en ventana operativa).')
                    : (tab === 'reporte'
                      ? 'Salones que tuvieron clase y NO cerraron su informe semanal — el coordinador puede entrar a cada uno y gestionarlo. Default: semana pasada · todos los guías. IMPULSA no aplica.'
                      : 'Eventos pasados sin registrar — el coordinador puede entrar a cada uno y gestionar el cierre, o marcar "Autoriza" para que lo gestione el propio guía aunque su plazo venció. Default: ayer · todos los guías. Hoy se excluye (aún en ventana operativa).')}
                </p>
              </div>
            </div>
          </div>

          {/* Tabs — arriba de los filtros porque cada pestaña trae los suyos:
              las sesiones se miran por día y el informe por semana. */}
          <div className="border-b border-gray-200 flex gap-1">
            {verSesiones && (
              <button type="button" onClick={() => setTab('academicas')}
                className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === 'academicas' ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                Sesiones académicas ({(recorte && !campaign ? recorte.totalReal : itemsFiltrados.length).toLocaleString()})
              </button>
            )}
            {verSesiones && (
              <button type="button" onClick={() => setTab('admin')}
                className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === 'admin' ? 'border-violet-600 text-violet-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                Eventos administrativos ({adminItems.length})
              </button>
            )}
            {verSesiones && !esGuia && (
              <button type="button" onClick={() => setTab('registrados')}
                className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === 'registrados' ? 'border-emerald-600 text-emerald-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                Eventos registrados
              </button>
            )}
            {verReporte && (
              <button type="button" onClick={() => setTab('reporte')}
                className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === 'reporte' ? 'border-amber-600 text-amber-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                Reporte Académico{rptCount === null ? '' : ` (${rptCount})`}
              </button>
            )}
          </div>

          {tab !== 'reporte' && tab !== 'registrados' && (
          <>
          {/* Filtros */}
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
            <div className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 ${esGuia ? 'xl:grid-cols-5' : 'xl:grid-cols-6'} gap-3 items-end`}>
              <div>
                <label htmlFor="start-date" className="block text-xs font-medium text-gray-600 mb-1">Desde</label>
                <input
                  id="start-date" type="date" value={startDate}
                  onChange={e => setStartDate(e.target.value)}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="end-date" className="block text-xs font-medium text-gray-600 mb-1">Hasta</label>
                <input
                  id="end-date" type="date" value={endDate}
                  onChange={e => setEndDate(e.target.value)}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm"
                />
              </div>
              {!esGuia && (
              <div>
                <label htmlFor="advisor-select" className="block text-xs font-medium text-gray-600 mb-1">Guía</label>
                <select
                  id="advisor-select"
                  value={advisorId}
                  onChange={e => setAdvisorId(e.target.value)}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm"
                  disabled={advisorsLoading}
                >
                  <option value="">Todos</option>
                  {advisors.map(a => <option key={a._id} value={a._id}>{a.nombre}</option>)}
                </select>
              </div>
              )}
              <div>
                <label htmlFor="campaign-select" className="block text-xs font-medium text-gray-600 mb-1">Campaña</label>
                <select
                  id="campaign-select"
                  value={campaign}
                  onChange={e => setCampaign(e.target.value)}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm"
                  disabled={campanias.length === 0}
                >
                  <option value="">Todas</option>
                  {campanias.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="tipo-select" className="block text-xs font-medium text-gray-600 mb-1">Tipo</label>
                <select
                  id="tipo-select"
                  value={tipo}
                  onChange={e => setTipo(e.target.value)}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm"
                >
                  <option value="">Todos</option>
                  <option value="SESSION">Session</option>
                  <option value="CLUB">Taller</option>
                </select>
              </div>
              <div className="flex gap-2">
                <button
                  type="button" onClick={load} disabled={loading}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-3 py-2 text-sm bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50"
                >
                  <ArrowPathIcon className="h-4 w-4" />
                  {loading ? 'Cargando…' : 'Buscar'}
                </button>
                <button
                  type="button" onClick={resetToDefault}
                  className="px-3 py-2 text-xs text-gray-600 hover:text-gray-900 border border-gray-300 rounded-lg hover:bg-gray-50"
                  title={esGuia ? 'Volver al default (ayer)' : 'Volver al default (ayer · todos)'}
                >
                  ⟲
                </button>
              </div>
            </div>
          </div>

          {/* KPIs */}
          <div className={`grid grid-cols-2 ${esGuia ? 'md:grid-cols-4' : 'md:grid-cols-5'} gap-3`}>
            <Kpi label="Total sin gestionar"
              value={(recorte && !campaign ? recorte.totalReal : stats.total).toLocaleString()}
              sub={recorte ? `se listan las ${recorte.limite.toLocaleString()} más recientes` : undefined}
              color="amber" />
            <Kpi label="Sin asistencia marcada" value={stats.sinAsistencia.toLocaleString()} sub={esGuia ? 'no se marcó asistencia' : 'el guía no entró o no marcó'} color="red" />
            {!esGuia && <Kpi label="Guías involucrados" value={stats.advisorsDistintos.toLocaleString()} color="indigo" />}
            <Kpi label="Autorizadas" value={`${stats.autorizadas} / ${stats.vencidas}`} sub={esGuia ? 'vencidas que puedes gestionar' : 'de las vencidas (columna Autoriza)'} color="emerald" />
            <Kpi label="Rango" value={startDate === endDate ? fechaCorta(startDate + 'T12:00') : `${fechaCorta(startDate + 'T12:00')} → ${fechaCorta(endDate + 'T12:00')}`} color="gray" />
          </div>

          {recorte && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-sm text-amber-900">
              El rango tiene <b>{recorte.totalReal.toLocaleString()}</b> sesiones sin gestionar; se muestran las{' '}
              <b>{recorte.limite.toLocaleString()}</b> más recientes. Las demás tarjetas
              {campaign ? ', el filtro de campaña' : ''} y la tabla cuentan sólo esas.
              Acota el rango de fechas o el guía para ver el resto.
            </div>
          )}

          {/* Error */}
          {error && (
            <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-800">{error}</div>
          )}
          </>
          )}

          {/* Reporte Académico — se monta siempre (si hay permiso) para que su
              total aparezca en la solapa sin tener que entrar a la pestaña. */}
          {verReporte && (
            <div className={tab === 'reporte' ? '' : 'hidden'}>
              <RptAcademicoSinGestionTab onCount={setRptCount} soloPropios={esGuia} />
            </div>
          )}

          {verSesiones && !esGuia && tab === 'registrados' && <EventosRegistradosTab />}

          {/* Tabla — render condicional según tab */}
          {verSesiones && tab === 'admin' && (
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
              {loading ? (
                <p className="p-8 text-center text-sm text-gray-400">Cargando…</p>
              ) : adminItems.length === 0 ? (
                <div className="p-10 text-center">
                  <div className="inline-flex items-center justify-center w-14 h-14 bg-emerald-100 rounded-full mb-3">
                    <span className="text-2xl">✓</span>
                  </div>
                  <p className="text-sm font-semibold text-emerald-700">No hay eventos administrativos sin registrar</p>
                  <p className="text-xs text-gray-500 mt-1">El backlog administrativo está al día.</p>
                </div>
              ) : (
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr className="text-xs text-gray-500 uppercase">
                      {!esGuia && <th className="text-left font-medium px-3 py-2">Guía</th>}
                      <th className="text-left font-medium px-3 py-2 w-32">Tipo</th>
                      <th className="text-left font-medium px-3 py-2">Título</th>
                      <th className="text-left font-medium px-3 py-2 w-40">Fecha · Hora</th>
                      <th className="text-center font-medium px-3 py-2 w-16">Horas</th>
                      <th className="text-center font-medium px-3 py-2 w-28">
                        <AutorizaEncabezado filas={adminItems} puedeAutorizar={puedeAutorizar} ocupado={lote.ocupado} onToggleTodas={toggleTodosEventosAdmin} />
                      </th>
                      <th className="text-right font-medium px-3 py-2 w-24">Ir</th>
                    </tr>
                  </thead>
                  <tbody>
                    {adminItems.map(it => (
                      <tr key={it.eventoId} className="border-b border-gray-50 last:border-0 hover:bg-gray-50">
                        {!esGuia && (
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <div className="flex-shrink-0 h-7 w-7 rounded-full bg-gray-100 flex items-center justify-center">
                              <UserCircleIcon className="h-6 w-6 text-gray-400" />
                            </div>
                            <span className="text-sm font-medium text-gray-900">{it.advisorNombre || '(sin nombre)'}</span>
                          </div>
                        </td>
                        )}
                        <td className="px-3 py-2">
                          <span className="inline-flex items-center text-xs bg-violet-100 text-violet-700 border border-violet-300 px-2 py-0.5 rounded-full font-medium">
                            {it.tipo}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-sm text-gray-900">{it.titulo || '—'}</td>
                        <td className="px-3 py-2">
                          <div className="text-sm text-gray-900">{fechaCorta(it.fechaInicio)}</div>
                          <div className="text-xs font-mono text-gray-600">{horaLocal(it.fechaInicio)}</div>
                        </td>
                        <td className="px-3 py-2 text-center text-sm font-semibold text-gray-700">{it.horas}h</td>
                        <td className="px-3 py-2 text-center">
                          <AutorizaCelda fila={it} puedeAutorizar={puedeAutorizar} ocupado={lote.ocupado}
                            onToggle={() => toggleUna(aplicarEventosAdmin, it.eventoId, !it.autorizado)} />
                        </td>
                        <td className="px-3 py-2 text-right">
                          {/* Ir al panel del guía, en el mes del evento y con su modal abierto */}
                          {it.advisorEmail && (
                            <IrEnlace href={hrefEventoAdmin(it)}
                              bloqueado={irBloqueadoParaGuia(esGuia, it)}
                              title={esGuia ? 'Ir a mi panel y registrar este evento' : 'Ir al panel del guía (registrar este evento)'}
                              className="hover:bg-violet-50 text-violet-600 hover:text-violet-700" />
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {/* Tabla — sesiones académicas (tab por defecto) */}
          {verSesiones && tab === 'academicas' && puedeCerrar && selVisibles > 0 && (
            <div className="flex items-center justify-between gap-3 bg-indigo-50 border border-indigo-200 rounded-xl px-4 py-2.5">
              <span className="text-sm text-indigo-900"><b>{selVisibles.toLocaleString()}</b> sesión(es) seleccionada(s)</span>
              <div className="flex gap-2">
                <button type="button" onClick={() => setSeleccion(new Set())}
                  className="px-3 py-1.5 text-sm border border-gray-300 bg-white rounded-lg text-gray-700 hover:bg-gray-50">Limpiar</button>
                <button type="button" onClick={() => setCierre({ motivo: '', enviando: false })}
                  className="px-3 py-1.5 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700 font-medium">
                  Cerrar seleccionadas ({selVisibles.toLocaleString()})
                </button>
              </div>
            </div>
          )}
          {verSesiones && tab === 'academicas' && (
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
            {loading ? (
              <p className="p-8 text-center text-sm text-gray-400">Cargando…</p>
            ) : itemsFiltrados.length === 0 ? (
              <div className="p-10 text-center">
                <div className="inline-flex items-center justify-center w-14 h-14 bg-emerald-100 rounded-full mb-3">
                  <span className="text-2xl">✓</span>
                </div>
                <p className="text-sm font-semibold text-emerald-700">No hay sesiones sin gestionar en el rango</p>
                <p className="text-xs text-gray-500 mt-1">Todo el backlog está al día — buen trabajo.</p>
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-gray-50 border-b border-gray-200">
                  <tr className="text-xs text-gray-500 uppercase">
                    {puedeCerrar && (
                      <th className="px-3 py-2 w-10">
                        <input type="checkbox" aria-label="Marcar todas las visibles para cerrar"
                          title="Marcar todas las visibles para cerrar"
                          checked={visiblesIds.length > 0 && selVisibles === visiblesIds.length}
                          ref={el => { if (el) el.indeterminate = selVisibles > 0 && selVisibles < visiblesIds.length }}
                          onChange={toggleSelTodas} className="h-4 w-4 rounded border-gray-300 text-red-600" />
                      </th>
                    )}
                    {!esGuia && <th className="text-left font-medium px-3 py-2">Guía</th>}
                    <th className="text-left font-medium px-3 py-2 w-24">Tipo</th>
                    <th className="text-left font-medium px-3 py-2">Campaña · Curso · Salón</th>
                    <th className="text-left font-medium px-3 py-2 w-32">Fecha · Hora</th>
                    <th className="text-center font-medium px-3 py-2 w-36">Inscritos / Asistencia</th>
                    <th className="text-left font-medium px-3 py-2 w-28">Hace</th>
                    <th className="text-center font-medium px-3 py-2 w-28">
                      <AutorizaEncabezado filas={itemsFiltrados} puedeAutorizar={puedeAutorizar} ocupado={lote.ocupado} onToggleTodas={toggleTodasSesiones} />
                    </th>
                    <th className="text-right font-medium px-3 py-2 w-20">Ir</th>
                  </tr>
                </thead>
                <tbody>
                  {itemsFiltrados.map(it => {
                    const dias = diasDesde(it.fechaEvento)
                    const sinAsistencia = it.asistioMarcados === 0
                    return (
                      <tr key={it.eventoId} className={`border-b border-gray-50 last:border-0 hover:bg-gray-50 ${sinAsistencia ? 'bg-red-50/30' : ''}`}>
                        {puedeCerrar && (
                          <td className="px-3 py-2">
                            <input type="checkbox" aria-label="Seleccionar para cerrar" checked={seleccion.has(it.eventoId)}
                              onChange={() => toggleSel(it.eventoId)} className="h-4 w-4 rounded border-gray-300 text-red-600" />
                          </td>
                        )}
                        {!esGuia && (
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <div className="flex-shrink-0 h-7 w-7 rounded-full overflow-hidden bg-gray-100 flex items-center justify-center">
                              <UserCircleIcon className="h-6 w-6 text-gray-400" />
                            </div>
                            <span className="text-sm font-medium text-gray-900">{it.advisorNombre}</span>
                          </div>
                        </td>
                        )}
                        <td className="px-3 py-2">
                          {it.tipo === 'SESSION' ? (
                            <span className="inline-flex items-center text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full font-medium">SESSION</span>
                          ) : it.tipo === 'CLUB' ? (
                            <span className="inline-flex items-center text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full font-medium">CLUB</span>
                          ) : (
                            <span className="inline-flex items-center text-xs bg-gray-100 text-gray-700 px-2 py-0.5 rounded-full font-medium">{it.tipo || '—'}</span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <div className="text-sm text-gray-900">
                            {it.curso
                              ? `${it.campaign ? it.campaign + ' · ' : ''}${it.curso}${it.salon ? ' · Salón ' + it.salon : ''}`
                              : (it.nivel || '—')}
                          </div>
                          {it.nombreEvento && (
                            <div className="text-[11px] text-gray-500 truncate max-w-xs">{it.nombreEvento}</div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <div className="text-sm text-gray-900">{fechaCorta(it.fechaEvento)}</div>
                          <div className="text-xs font-mono text-gray-600">{horaLocal(it.fechaEvento)}</div>
                        </td>
                        <td className="px-3 py-2 text-center">
                          <span className={`inline-flex items-center text-xs font-medium px-2 py-0.5 rounded ${
                            sinAsistencia
                              ? 'bg-red-100 text-red-800'
                              : 'bg-emerald-100 text-emerald-800'
                          }`}>
                            {it.asistioMarcados} / {it.inscritos}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          <span className={`text-xs font-medium ${dias > 7 ? 'text-red-700' : 'text-gray-600'}`}>
                            {dias === 0 ? '< 1 día' : dias === 1 ? '1 día' : `${dias} días`}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-center">
                          <AutorizaCelda fila={it} puedeAutorizar={puedeAutorizar} ocupado={lote.ocupado}
                            onToggle={() => toggleUna(aplicarSesiones, it.eventoId, !it.autorizado)} />
                        </td>
                        <td className="px-3 py-2 text-right">
                          <IrEnlace href={`/sesion/${it.eventoId}`}
                            bloqueado={irBloqueadoParaGuia(esGuia, it)}
                            title={esGuia ? 'Ir al panel de la sesión' : 'Ir al panel de la sesión (gestionar cierre)'} />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
          )}

          {cierre && (
            <div className="fixed inset-0 z-[120] bg-black/50 flex items-center justify-center p-4" onClick={() => !cierre.enviando && setCierre(null)}>
              <div className="w-full max-w-lg bg-white rounded-xl shadow-2xl" onClick={e => e.stopPropagation()}>
                <div className="px-5 py-3 border-b">
                  <h3 className="text-lg font-semibold text-gray-900">Cerrar {selVisibles.toLocaleString()} sesión(es)</h3>
                </div>
                <div className="p-5 space-y-3 text-sm text-gray-700">
                  <p>Las sesiones quedan <b>registradas</b> y salen de esta lista:</p>
                  <ul className="list-disc pl-5 space-y-1 text-gray-600">
                    <li>Time Out = hora de fin de la clase.</li>
                    <li>La asistencia <b>no se toca</b>: queda como la marcó el guía.</li>
                    <li>Las notas del guía se conservan; si no hay, queda una nota con tu motivo.</li>
                    <li>Quedan como «Cierre masivo» (o «Sin asistentes» si nadie tiene asistencia) y no cuentan como gestión de Coordinación.</li>
                  </ul>
                  <label className="block">
                    <span className="block font-medium text-gray-700 mb-1">Motivo *</span>
                    <textarea rows={3} value={cierre.motivo} onChange={e => setCierre({ ...cierre, motivo: e.target.value })}
                      placeholder="Por qué se cierran estas sesiones (mínimo 10 caracteres)"
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
                  </label>
                </div>
                <div className="px-5 py-3 border-t flex justify-end gap-2">
                  <button type="button" disabled={cierre.enviando} onClick={() => setCierre(null)}
                    className="px-4 py-2 text-sm border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50">Cancelar</button>
                  <button type="button" onClick={confirmarCierre} disabled={cierre.enviando || cierre.motivo.trim().length < 10}
                    className="px-4 py-2 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50 font-medium">
                    {cierre.enviando ? 'Cerrando…' : 'Cerrar sesiones'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {lote.pendiente && (
            <ConfirmarAutorizacionMasiva autorizar={lote.pendiente.autorizar} total={lote.pendiente.total}
              queSon={lote.pendiente.queSon} ocupado={lote.ocupado}
              onConfirm={lote.confirmar} onCancel={() => lote.setPendiente(null)} />
          )}
        </div>
      </PermissionGuard>
    </DashboardLayout>
  )
}

function Kpi({ label, value, sub, color }: { label: string; value: string; sub?: string; color: 'amber' | 'red' | 'indigo' | 'emerald' | 'gray' }) {
  const bg = color === 'amber' ? 'bg-amber-50 border-amber-200'
    : color === 'red' ? 'bg-red-50 border-red-200'
    : color === 'indigo' ? 'bg-indigo-50 border-indigo-200'
    : color === 'emerald' ? 'bg-emerald-50 border-emerald-200'
    : 'bg-gray-50 border-gray-200'
  const txt = color === 'amber' ? 'text-amber-900'
    : color === 'red' ? 'text-red-900'
    : color === 'indigo' ? 'text-indigo-900'
    : color === 'emerald' ? 'text-emerald-900'
    : 'text-gray-900'
  return (
    <div className={`${bg} border rounded-xl p-3`}>
      <p className="text-[10px] uppercase tracking-wide text-gray-500 font-semibold">{label}</p>
      <p className={`text-xl font-bold ${txt} truncate`} title={value}>{value}</p>
      {sub && <p className="text-[10px] text-gray-500 truncate">{sub}</p>}
    </div>
  )
}
