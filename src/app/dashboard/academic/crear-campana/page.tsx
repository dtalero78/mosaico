'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import DashboardLayout from '@/components/layout/DashboardLayout'
import { PermissionGuard } from '@/components/permissions/PermissionGuard'
import { AcademicoPermission } from '@/types/permissions'
import { TIPOS_CURSO, horariosFor, esMenores, addMonths, campaignNameToDate, estadoCurso, ESTADO_CURSO_META, hoyEnChile, compararHorarios } from '@/lib/cursos-campaign'
import { useTiposCurso } from '@/hooks/use-tipos-curso'
import { exportToExcel } from '@/lib/export-excel'
import { PlusIcon, TrashIcon, PencilSquareIcon, ArrowDownTrayIcon, UserIcon } from '@heroicons/react/24/outline'
import ColisionesTab from '@/components/academic/ColisionesTab'
import AjusteCursosTab from '@/components/academic/AjusteCursosTab'
import { usePermissions } from '@/hooks/usePermissions'
import AdicionarSalonModal, { type CursoLite } from '@/components/academic/AdicionarSalonModal'
import { esHorarioSabado } from '@/lib/grupo-horario'

interface CursoDraft {
  tipoCurso: string
  salon: string
  guia: string
  horarioCurso: string
  inicioCurso: string
  duracionCurso: number
  finalCurso: string
  numeroUsuarios: number
}

const EMPTY: CursoDraft = { tipoCurso: '', salon: '', guia: '', horarioCurso: '', inicioCurso: '', duracionCurso: 0, finalCurso: '', numeroUsuarios: 0 }
const inputCls = 'w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-primary-500 focus:border-primary-500 disabled:bg-gray-100'
const lblCls = 'block text-sm font-medium text-gray-700 mb-1'

export default function CrearCampanaPage() {
  return (
    <DashboardLayout>
      <PermissionGuard permission={AcademicoPermission.CAMPANA_CREAR} showDefaultMessage>
        <CrearCampanaContent />
      </PermissionGuard>
    </DashboardLayout>
  )
}

function CrearCampanaContent() {
  // Cursos y su regla de menores salen del catálogo (TIPOS_CURSO_CATALOGO),
  // no de la constante: un curso nuevo aparece sin desplegar.
  const { tipos: tiposCurso } = useTiposCurso()
  const [campaign, setCampaign] = useState('')
  const [inicioCampania, setInicioCampania] = useState('')
  const [finalCampaign, setFinalCampaign] = useState('')
  const [cursos, setCursos] = useState<CursoDraft[]>([])
  const [form, setForm] = useState<CursoDraft>(EMPTY)
  const [editIndex, setEditIndex] = useState<number | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [existing, setExisting] = useState<any[]>([])
  // Catálogo de horarios (HORARIOS_CURSO). Se gestiona en Académico › Horarios.
  const [catalogoHorarios, setCatalogoHorarios] = useState<Record<string, string[]>>({})
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  // Edición / borrado de cursos ya guardados (tabla "Campañas existentes")
  const [editRow, setEditRow] = useState<any | null>(null)
  const [editMsg, setEditMsg] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<any | null>(null)
  const [rowBusy, setRowBusy] = useState(false)
  // Colisión de horario del guía: se abre un modal para corregirla (cambiar
  // horario o guía) y reintentar. No hay "guardar igual" — la idea es EVITAR
  // la asignación cruzada, no advertirla.
  const [colision, setColision] = useState<any | null>(null)
  // "Unir salones": lo consume el siguiente guardado y se apaga solo. Va en un ref
  // y no en el estado para que el reenvío lo lea ya puesto, sin esperar a repintar.
  const unirRef = useRef(false)
  const [colHorario, setColHorario] = useState('')
  const [colGuia, setColGuia] = useState('')
  // Gestión: campaña seleccionada en el dropdown ('' | '__NEW__' | nombre) + modal de curso
  const [gestionSel, setGestionSel] = useState('')
  // Filtro de curso de la pestaña Gestión ('' = todos)
  const [gestionCurso, setGestionCurso] = useState('')
  const [gestionGuia, setGestionGuia] = useState('')
  const [showCursoModal, setShowCursoModal] = useState(false)
  // Curso con alumnos al que le cambian horario/salón/tipo: hay que explicar las
  // consecuencias antes de mover sus fichas.
  const [arrastreAlumnos, setArrastreAlumnos] = useState<any>(null)
  const [cursoMode, setCursoMode] = useState<'draft' | 'existing'>('draft')
  // Reporte: campaña cuyo detalle está desplegado (null = mostrar tarjetas)
  const [detalleCampaign, setDetalleCampaign] = useState<string | null>(null)
  // Filtro por tipo de curso dentro del detalle del reporte ('' = todos)
  const [detalleCurso, setDetalleCurso] = useState('')
  // Modal de inscritos (al hacer click en el badge de Cupos)
  const [inscritosCurso, setInscritosCurso] = useState<any>(null)
  const [inscritosList, setInscritosList] = useState<any[] | null>(null)
  const [inscritosLoading, setInscritosLoading] = useState(false)
  // Pestañas + filtros del Reporte (inputs = draft; se aplican con "Aplicar filtros")
  const [activeTab, setActiveTab] = useState<'gestion' | 'reporte' | 'colisiones' | 'ajuste'>('gestion')
  // Ajuste Cursos (cerrar / ampliar) lleva su propio permiso: el cierre borra clases.
  const { hasPermission } = usePermissions()
  const puedeAjustar = hasPermission(AcademicoPermission.CAMPANA_AJUSTAR)
  const pestanas: Array<['gestion' | 'reporte' | 'colisiones' | 'ajuste', string]> = [
    ['gestion', 'Gestión'], ['reporte', 'Reporte'], ['colisiones', 'Colisiones'],
    ...(puedeAjustar ? [['ajuste', 'Ajuste Cursos'] as ['ajuste', string]] : []),
  ]
  // Nº de colisiones de la campaña seleccionada, para pintar la pestaña en
  // verde (sin cruces) o rojo (hay cruces por resolver) sin tener que entrar.
  const [colisionesCount, setColisionesCount] = useState<number | null>(null)
  // Curso de SÁBADO al que se le acaba de asignar guía: dispara el modal
  // "¿va a adicionar salón?" (los salones de sábado suelen compartirse).
  const [salonPadre, setSalonPadre] = useState<CursoLite | null>(null)
  // Cambio de horario en un curso que comparte salón: el backend lo rechaza sin
  // instrucción y aquí se pregunta si se mueve el grupo entero o se separa.
  const [cambioHorarioGrupo, setCambioHorarioGrupo] = useState<any | null>(null)
  const [repNombre, setRepNombre] = useState('')
  const [repCurso, setRepCurso] = useState('')
  const [repDesde, setRepDesde] = useState('')
  const [repHasta, setRepHasta] = useState('')
  const [repEstado, setRepEstado] = useState<'todos' | 'matricula' | 'activo' | 'cerrado'>('todos')

  // Abre el modal con los inscritos (nombre + id) de un curso/salón
  const openInscritos = async (r: any) => {
    setInscritosCurso({ campaign: r.campaign, tipoCurso: r.tipoCurso, salon: r.salon, horarioCurso: r.horarioCurso, inscritos: r.usuInscritos, total: r.numeroUsuarios })
    setInscritosList(null); setInscritosLoading(true)
    try {
      const res = await fetch(`/api/postgres/campaigns/${r._id}/inscritos`, { cache: 'no-store' })
      const d = await res.json()
      setInscritosList((d.data || d).items || [])
    } catch { setInscritosList([]) }
    finally { setInscritosLoading(false) }
  }
  const [applied, setApplied] = useState<{ nombre: string; curso: string; desde: string; hasta: string; estado: 'todos' | 'matricula' | 'activo' | 'cerrado' }>({ nombre: '', curso: '', desde: '', hasta: '', estado: 'todos' })
  const aplicarFiltros = () => setApplied({ nombre: repNombre, curso: repCurso, desde: repDesde, hasta: repHasta, estado: repEstado })
  const limpiarFiltros = () => { setRepNombre(''); setRepCurso(''); setRepDesde(''); setRepHasta(''); setRepEstado('todos'); setApplied({ nombre: '', curso: '', desde: '', hasta: '', estado: 'todos' }) }

  // Campañas únicas para el dropdown, de la más reciente a la más antigua
  // (por la fecha embebida en el nombre, p.ej. AGOSTO172026 → 2026-08-17).
  const campaniasOrdenadas = useMemo(() => {
    const nombres = Array.from(new Set(existing.map((r: any) => r.campaign).filter(Boolean))) as string[]
    return nombres.sort((a, b) => {
      const da = campaignNameToDate(a), db = campaignNameToDate(b)
      if (da && db && da !== db) return db.localeCompare(da) // fecha desc (más reciente primero)
      return b.localeCompare(a)                              // fallback alfabético desc
    })
  }, [existing])

  // Filtro + orden de la tabla "Campañas existentes" (Gestión): campaña de la más
  // nueva a la más vieja por la fecha del nombre; dentro de cada campaña conserva
  // el orden del backend (tipo/salón). El sort es estable → devolver 0 preserva.
  const [gestionFiltro, setGestionFiltro] = useState('')
  const existentesOrdenadas = useMemo(() => {
    const arr = [...existing].sort((a: any, b: any) => {
      const ca = a.campaign || '', cb = b.campaign || ''
      if (ca === cb) return 0
      const da = campaignNameToDate(ca), db = campaignNameToDate(cb)
      if (da && db && da !== db) return db.localeCompare(da)
      return cb.localeCompare(ca)
    })
    return gestionFiltro ? arr.filter((r: any) => r.campaign === gestionFiltro) : arr
  }, [existing, gestionFiltro])

  const [cambioGuia, setCambioGuia] = useState<{ row: any; guia: string } | null>(null)
  const [cambioGuiaMsg, setCambioGuiaMsg] = useState<string | null>(null)
  const [guias, setGuias] = useState<{ _id: string; nombreCompleto: string }[]>([])
  const guiaNombre = useCallback((id: any) => {
    if (!id) return '—'
    const g = guias.find(x => x._id === id)
    return g ? g.nombreCompleto : String(id)
  }, [guias])

  const loadExisting = useCallback(() => {
    fetch('/api/postgres/campaigns')
      .then(r => (r.ok ? r.json() : { rows: [] }))
      .then(d => setExisting(Array.isArray(d.rows) ? d.rows : []))
      .catch(() => {})
  }, [])
  useEffect(() => { loadExisting() }, [loadExisting])

  useEffect(() => {
    fetch('/api/postgres/horarios-curso', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d?.catalogo) setCatalogoHorarios(d.catalogo) })
      .catch(() => {}) // si falla, horariosDe cae al catálogo del código
  }, [])

  // Conteo de colisiones de la campaña elegida, para que la pestaña salga verde
  // o roja sin tener que abrirla. Se consulta al cambiar de campaña (~380 ms).
  useEffect(() => {
    if (!gestionSel || gestionSel === '__NEW__') { setColisionesCount(null); return }
    let vigente = true
    setColisionesCount(null)
    fetch(`/api/postgres/campaigns/grupo-horario?campaign=${encodeURIComponent(gestionSel)}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(j => { if (vigente && j?.success) setColisionesCount(Number(j.total) || 0) })
      .catch(() => { /* el badge simplemente no aparece */ })
    return () => { vigente = false }   // evita pisar el conteo si se cambia de campaña rápido
  }, [gestionSel])
  useEffect(() => {
    fetch('/api/postgres/guias')
      .then(r => (r.ok ? r.json() : { guias: [] }))
      .then(d => setGuias(Array.isArray(d.guias) ? d.guias.map((a: any) => ({ _id: a._id, nombreCompleto: a.nombreCompleto || `${a.primerNombre || ''} ${a.primerApellido || ''}`.trim() || a.email || a._id })) : []))
      .catch(() => {})
  }, [])

  // Final del curso = inicio + (duración + 1) meses.
  const finalCurso = form.inicioCurso && form.duracionCurso > 0 ? addMonths(form.inicioCurso, form.duracionCurso + 1) : ''
  const canAdd = !!(form.tipoCurso && form.horarioCurso && form.inicioCurso && form.duracionCurso > 0 && form.numeroUsuarios > 0)

  const requestAdd = () => {
    if (!canAdd) { setMsg({ type: 'err', text: 'Complete tipo de curso, horario, inicio, duración (meses) y número de usuarios.' }); return }
    setMsg(null)
    setConfirmOpen(true)
  }
  const confirmAdd = () => {
    const nuevo = { ...form, finalCurso }
    if (editIndex !== null) {
      setCursos(cursos.map((c, i) => (i === editIndex ? nuevo : c)))
      setEditIndex(null)
    } else {
      setCursos([...cursos, nuevo])
    }
    setForm(EMPTY)
    setConfirmOpen(false)
  }
  const editCurso = (i: number) => { setForm(cursos[i]); setEditIndex(i); setMsg(null); window.scrollTo({ top: 0, behavior: 'smooth' }) }
  const removeCurso = (i: number) => {
    setCursos(cursos.filter((_, j) => j !== i))
    if (editIndex === i) { setForm(EMPTY); setEditIndex(null) }
  }
  const cancelEdit = () => { setForm(EMPTY); setEditIndex(null) }

  const submit = async (cursosOverride?: CursoDraft[]) => {
    const lista = cursosOverride ?? cursos
    if (!campaign.trim()) { setMsg({ type: 'err', text: 'El nombre de la campaña es obligatorio.' }); return }
    if (lista.length === 0) { setMsg({ type: 'err', text: 'Agregue al menos un curso a la campaña.' }); return }
    setSaving(true); setMsg(null)
    try {
      const res = await fetch('/api/postgres/campaigns', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campaign: campaign.trim(), inicioCampania: inicioCampania || null, finalCampaign: finalCampaign || null, cursos: lista, _unirSalones: unirRef.current }),
      })
      const d = await res.json()
      if (!res.ok) {
        // Colisión de guía → modal para corregirla, no un simple mensaje.
        if (d?.detail?.tipo === 'colision_guia') { abrirColision({ ...d.detail, origen: 'draft', lista }); return }
        throw new Error(d.error || 'Error al crear la campaña')
      }
      setColision(null)
      setMsg({ type: 'ok', text: `Campaña "${campaign.trim()}" guardada con ${d.creados} curso(s).` })
      setCampaign(''); setInicioCampania(''); setFinalCampaign(''); setCursos([]); setForm(EMPTY); setEditIndex(null)
      loadExisting()
    } catch (e: any) { setMsg({ type: 'err', text: e.message }) } finally { setSaving(false) }
  }

  /** Abre el modal de colisión con los valores que fallaron ya cargados. */
  /** Manda UN curso a una campaña ya guardada ("+ curso"). Lo usan el reintento
   *  del modal de colisión y "Unir salones". */
  const reenviarCursoExistente = async (curso: any) => {
    setSaving(true); setMsg(null)
    try {
      const g = campaniasAgg.find(x => x.campaign === gestionSel)
      const res = await fetch('/api/postgres/campaigns', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          campaign: gestionSel,
          inicioCampania: g?.rows?.[0]?.inicioCampania ? String(g.rows[0].inicioCampania).slice(0, 10) : null,
          finalCampaign: g?.finalCampaign ? String(g.finalCampaign).slice(0, 10) : null,
          cursos: [curso], _unirSalones: unirRef.current,
        }),
      })
      const d = await res.json()
      if (!res.ok) {
        if (d?.detail?.tipo === 'colision_guia') { abrirColision({ ...d.detail, origen: 'existing', nuevo: curso }); return }
        throw new Error(d.error || 'Error al agregar el curso')
      }
      setMsg({ type: 'ok', text: `Curso agregado a "${gestionSel}".` })
      setShowCursoModal(false); setForm(EMPTY); loadExisting()
    } catch (e: any) { setMsg({ type: 'err', text: e.message }) } finally { setSaving(false) }
  }

  const abrirColision = (detalle: any) => {
    setColision(detalle)
    setColHorario(detalle?.curso?.horarioCurso || '')
    setColGuia(detalle?.curso?.guia || '')
  }
  const cancelarColision = () => { setColision(null); setSaving(false); setRowBusy(false); unirRef.current = false }
  /**
   * Unir salones: el choque deja de ser un error y pasa a declarar que ese guía
   * dicta los dos cursos a la vez. Se reenvía el guardado TAL CUAL —sin tocar
   * horario ni guía, que es justo lo que se quiere conservar— con la marca puesta.
   */
  const unirColision = async () => {
    if (!colision?.unible) return
    unirRef.current = true
    const origen = colision.origen
    const nuevo = colision.nuevo
    const lista = colision.lista
    setColision(null)
    try {
      if (origen === 'edit') await saveEdit()
      else if (origen === 'existing') await reenviarCursoExistente(nuevo)
      else await submit(lista || cursos)
    } finally { unirRef.current = false }
  }
  // Reintentar sin tocar nada dejaría el mismo cruce: el botón se deshabilita.
  const sinCambios = !!colision
    && colHorario === (colision.curso?.horarioCurso || '')
    && colGuia === (colision.curso?.guia || '')
  /** Aplica horario/guía nuevos al curso que chocó y reintenta el guardado. */
  const reintentarColision = async () => {
    if (!colision || sinCambios) return

    if (colision.origen === 'edit') {
      setEditRow((r: any) => (r ? { ...r, horarioCurso: colHorario, guia: colGuia } : r))
      setColision(null)
      await saveEdit({ horarioCurso: colHorario, guia: colGuia })
      return
    }

    if (colision.origen === 'existing') {
      // "Agregar curso" a una campaña ya guardada: se reenvía ese único curso.
      const corregido = { ...colision.nuevo, horarioCurso: colHorario, guia: colGuia }
      setForm((f) => ({ ...f, horarioCurso: colHorario, guia: colGuia }))
      setColision(null)
      await reenviarCursoExistente(corregido)
      return
    }

    const lista: CursoDraft[] = (colision.lista || cursos).map((c: CursoDraft, i: number) =>
      i === colision.indice ? { ...c, horarioCurso: colHorario, guia: colGuia } : c
    )
    setCursos(lista)
    setColision(null)
    await submit(lista)
  }

  const handleCSV = () => {
    exportToExcel(existing, [
      { header: 'Campaña', accessor: (r: any) => r.campaign },
      { header: 'Tipo', accessor: (r: any) => r.tipoCurso },
      { header: 'Salón', accessor: (r: any) => r.salon || '' },
      { header: 'Guía', accessor: (r: any) => guiaNombre(r.guia) },
      { header: 'Horario', accessor: (r: any) => r.horarioCurso },
      { header: 'Inicio campaña', accessor: (r: any) => (r.inicioCampania ? String(r.inicioCampania).slice(0, 10) : '') },
      { header: 'Final campaña', accessor: (r: any) => (r.finalCampaign ? String(r.finalCampaign).slice(0, 10) : '') },
      { header: 'Inicio curso', accessor: (r: any) => (r.inicioCurso ? String(r.inicioCurso).slice(0, 10) : '') },
      { header: 'Duración (meses)', accessor: (r: any) => r.duracionCurso ?? '' },
      { header: 'Final curso', accessor: (r: any) => (r.finalCurso ? String(r.finalCurso).slice(0, 10) : '') },
      { header: 'Cupos', accessor: (r: any) => r.numeroUsuarios ?? 0 },
      { header: 'Inscritos', accessor: (r: any) => r.usuInscritos ?? 0 },
    ], `campanas_${new Date().toISOString().slice(0, 10)}`)
  }

  // --- Edición de cursos guardados ---
  const editFinalCurso = editRow && editRow.inicioCurso && editRow.duracionCurso > 0
    ? addMonths(editRow.inicioCurso, editRow.duracionCurso + 1) : ''

  const openEdit = (r: any) => { setEditMsg(null); setEditRow({
    ...r,
    salon: r.salon || '',
    inicioCurso: r.inicioCurso ? String(r.inicioCurso).slice(0, 10) : '',
    inicioCampania: r.inicioCampania ? String(r.inicioCampania).slice(0, 10) : '',
    finalCampaign: r.finalCampaign ? String(r.finalCampaign).slice(0, 10) : '',
    duracionCurso: r.duracionCurso || 0,
    numeroUsuarios: r.numeroUsuarios || 0,
    activa: r.activa !== false,
  }) }

  // Curso ya ajustado (cierre/ampliación): sólo se le cambia el guía, sin regenerarlo.
  const guardarCambioGuia = async () => {
    if (!cambioGuia) return
    setRowBusy(true); setCambioGuiaMsg(null)
    try {
      const res = await fetch(`/api/postgres/campaigns/${cambioGuia.row._id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guia: cambioGuia.guia || null }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'No se pudo cambiar el guía')
      setCambioGuia(null)
      setMsg({ type: 'ok', text: `Guía cambiado en ${d.cursos} curso(s): ${d.eventos} clase(s) futura(s) pasan al guía nuevo.` })
      loadExisting()
    } catch (e: any) { setCambioGuiaMsg(e.message) } finally { setRowBusy(false) }
  }

  const saveEdit = async (override?: { horarioCurso?: string; guia?: string; accionGrupoHorario?: 'propagar' | 'separar'; arrastrarAlumnos?: boolean }) => {
    if (!editRow) return
    setRowBusy(true); setEditMsg(null)
    try {
      const res = await fetch(`/api/postgres/campaigns/${editRow._id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // Decisión sobre el grupo de salón cuando cambia el horario.
          _accionGrupoHorario: override?.accionGrupoHorario,
          // "Unir salones" desde el modal de colisión.
          _unirSalones: unirRef.current,
          // Confirmación de que los alumnos del curso se mueven con él.
          _arrastrarAlumnos: override?.arrastrarAlumnos === true,
          tipoCurso: editRow.tipoCurso, salon: editRow.salon,
          // El modal de colisión reintenta con estos valores ya corregidos.
          guia: (override?.guia !== undefined ? override.guia : editRow.guia) || null,
          horarioCurso: override?.horarioCurso ?? editRow.horarioCurso,
          inicioCurso: editRow.inicioCurso || null, duracionCurso: editRow.duracionCurso,
          numeroUsuarios: editRow.numeroUsuarios, inicioCampania: editRow.inicioCampania || null,
          finalCampaign: editRow.finalCampaign || null, activa: editRow.activa,
        }),
      })
      const d = await res.json()
      if (!res.ok) {
        if (d?.detail?.tipo === 'colision_guia') { abrirColision({ ...d.detail, origen: 'edit' }); return }
        // Curso de un grupo de salón al que le cambian el horario: hay que
        // decidir si el grupo entero se mueve o si este curso se separa.
        if (d?.detail?.tipo === 'cambio_horario_grupo') { setCambioHorarioGrupo(d.detail); return }
        // El curso tiene alumnos: se explica qué les pasa antes de moverlos.
        if (d?.detail?.tipo === 'arrastra_alumnos') { setArrastreAlumnos(d.detail); return }
        throw new Error(d.error || 'Error al editar el curso')
      }
      setColision(null); setCambioHorarioGrupo(null); setArrastreAlumnos(null)
      const guardado = d?.curso || editRow
      setEditRow(null)
      setMsg({
        type: 'ok',
        text: d?.grupo?.accion === 'propagar'
          ? `Curso actualizado. El horario nuevo se aplicó a los ${d.grupo.cursos} cursos del grupo.`
          : d?.grupo?.accion === 'separar'
            ? 'Curso actualizado y separado del grupo de salón.'
            : 'Curso actualizado.',
      })
      loadExisting()
      // En SÁBADO se suelen juntar salones: si el curso quedó con guía, se
      // ofrece adicionar otro salón al mismo bloque (iterativo, hasta 3).
      if (guardado?.guia && esHorarioSabado(guardado.horarioCurso) && !guardado.grupoHorarioId) {
        setSalonPadre({
          _id: guardado._id, campaign: guardado.campaign, tipoCurso: guardado.tipoCurso,
          salon: guardado.salon, horarioCurso: guardado.horarioCurso,
          guia: guardado.guia, grupoHorarioId: guardado.grupoHorarioId ?? null,
        })
      }
    } catch (e: any) { setEditMsg(e.message) } finally { setRowBusy(false) }
  }

  // Agregar curso(s) a una campaña existente: precarga nombre + fechas en el
  // formulario de arriba; el upsert del POST suma los cursos nuevos a esa campaña.
  const addCursoToCampaign = (r: any) => {
    setCampaign(r.campaign)
    setInicioCampania(r.inicioCampania ? String(r.inicioCampania).slice(0, 10) : '')
    setFinalCampaign(r.finalCampaign ? String(r.finalCampaign).slice(0, 10) : '')
    setCursos([]); setForm(EMPTY); setEditIndex(null)
    setMsg({ type: 'ok', text: `Agregando cursos a "${r.campaign}". Agrega el/los curso(s) abajo y pulsa "Crear Campaña" (se suman a la campaña).` })
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const doDelete = async () => {
    if (!deleting) return
    setRowBusy(true); setMsg(null)
    try {
      const res = await fetch(`/api/postgres/campaigns/${deleting._id}`, { method: 'DELETE' })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'Error al eliminar el curso')
      setDeleting(null); setMsg({ type: 'ok', text: 'Curso eliminado.' }); loadExisting()
    } catch (e: any) { setMsg({ type: 'err', text: e.message }) } finally { setRowBusy(false) }
  }

  // El catálogo vive en HORARIOS_CURSO (Académico › Horarios). `horariosFor`
  // queda como respaldo si el fetch falla, para no dejar el alta sin opciones.
  // El servidor ya los manda por día de la semana; se reordena igual por si el
  // respaldo entra en juego (misma regla `compararHorarios` en todos los desplegables).
  const horariosDe = (tipo: string) => (tipo ? [...(catalogoHorarios[tipo] ?? horariosFor(tipo))].sort(compararHorarios) : [])
  const horariosOpts = horariosDe(form.tipoCurso)
  const editing = editIndex !== null

  // --- Reporte: estado de cada curso por fecha + filtros ---
  // Regla única en `lib/cursos-campaign` (7 días de gracia + corte 09:00 Chile).
  const rowEstado = (r: any) => estadoCurso(r)
  const ESTADO_META = ESTADO_CURSO_META

  // Agregación por CAMPAÑA (para las tarjetas del Reporte y el detalle en Gestión):
  // cursos, matriculados (Σ inscritos / Σ cupos), cierre de matrícula, cursos por tipo.
  const campaniasAgg = useMemo(() => {
    const map = new Map<string, any>()
    for (const r of existing) {
      const k = r.campaign
      if (!k) continue
      if (!map.has(k)) map.set(k, { campaign: k, rows: [], inscritos: 0, cupos: 0, finalCampaign: r.finalCampaign || null, porTipo: {} as Record<string, number>, maxFinalCurso: '', minInicioCurso: '' })
      const g = map.get(k)
      g.rows.push(r)
      g.inscritos += (r.usuInscritos ?? 0)
      g.cupos += (r.numeroUsuarios ?? 0)
      g.porTipo[r.tipoCurso] = (g.porTipo[r.tipoCurso] || 0) + 1
      if (!g.finalCampaign && r.finalCampaign) g.finalCampaign = r.finalCampaign
      const fc = r.finalCurso ? String(r.finalCurso).slice(0, 10) : ''
      if (fc > g.maxFinalCurso) g.maxFinalCurso = fc
      // La campaña empieza con su PRIMER curso; los demás sólo se reúnen otro día
      // de la semana. La semana de matrícula se cuenta desde ése.
      const ic = r.inicioCurso ? String(r.inicioCurso).slice(0, 10) : ''
      if (ic && (!g.minInicioCurso || ic < g.minInicioCurso)) g.minInicioCurso = ic
    }
    return [...map.values()].sort((a, b) => {
      const da = campaignNameToDate(a.campaign), db = campaignNameToDate(b.campaign)
      if (da && db && da !== db) return db.localeCompare(da)
      return b.campaign.localeCompare(a.campaign)
    })
  }, [existing])

  // Estado agregado de una campaña: la MISMA regla, aplicada al curso que empieza
  // PRIMERO (cuando arranca la campaña) y al que termina más tarde.
  const campEstado = (g: any) => estadoCurso({ inicioCampanaCursos: g.minInicioCurso, finalCurso: g.maxFinalCurso })
  const cursosDeCampania = (nombre: string) => existing.filter((r: any) => r.campaign === nombre)
  // Tipos de curso presentes en la campaña (para el dropdown del detalle del reporte)
  const tiposDeCampania = (nombre: string) =>
    Array.from(new Set(cursosDeCampania(nombre).map((r: any) => String(r.tipoCurso || '')).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b)) as string[]
  // Filas del detalle acotadas por el filtro de tipo de curso ('' = todos)
  const cursosDetalle = (nombre: string) => {
    const rows = cursosDeCampania(nombre)
    return detalleCurso ? rows.filter((r: any) => String(r.tipoCurso || '') === detalleCurso) : rows
  }
  // Filas de Gestión acotadas por el filtro de tipo de curso ('' = todos)
  const cursosGestion = (nombre: string) => {
    const rows = cursosDeCampania(nombre)
    return rows.filter((r: any) =>
      (!gestionCurso || String(r.tipoCurso || '') === gestionCurso) &&
      (!gestionGuia || String(r.guia || '') === gestionGuia))
  }
  // Guías con cursos en la campaña (el filtro sólo ofrece los que dejan filas)
  const guiasDeCampania = (nombre: string) =>
    Array.from(new Set(cursosDeCampania(nombre).map((r: any) => String(r.guia || '')).filter(Boolean)))
      .map(id => ({ id, nombre: String(guiaNombre(id) || id) }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre))
  // Al cambiar de campaña (o volver a las tarjetas) se limpia el filtro de curso
  useEffect(() => { setDetalleCurso('') }, [detalleCampaign])
  useEffect(() => { setGestionCurso(''); setGestionGuia('') }, [gestionSel])

  // Abrir el modal "Agregar/Editar curso". mode 'existing' agrega a la campaña
  // seleccionada (POST inmediato); 'draft' arma la lista de una campaña nueva.
  const openCursoModal = (mode: 'draft' | 'existing') => {
    setForm(EMPTY); setEditIndex(null); setMsg(null)
    setCursoMode(mode)
    setShowCursoModal(true)
  }
  // Confirmar el curso del modal.
  const submitCursoModal = async () => {
    if (!canAdd) { setMsg({ type: 'err', text: 'Complete tipo de curso, horario, inicio, duración (meses) y número de usuarios.' }); return }
    const nuevo = { ...form, finalCurso }
    if (cursoMode === 'existing') {
      // Agregar el curso a la campaña seleccionada (upsert), sin tocar los demás.
      setSaving(true); setMsg(null)
      try {
        const g = campaniasAgg.find(x => x.campaign === gestionSel)
        const res = await fetch('/api/postgres/campaigns', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            campaign: gestionSel,
            inicioCampania: g?.rows?.[0]?.inicioCampania ? String(g.rows[0].inicioCampania).slice(0, 10) : null,
            finalCampaign: g?.finalCampaign ? String(g.finalCampaign).slice(0, 10) : null,
            cursos: [nuevo], _unirSalones: unirRef.current,
          }),
        })
        const d = await res.json()
        if (!res.ok) {
          if (d?.detail?.tipo === 'colision_guia') { abrirColision({ ...d.detail, origen: 'existing', nuevo }); return }
          throw new Error(d.error || 'Error al agregar el curso')
        }
        setColision(null)
        setMsg({ type: 'ok', text: `Curso agregado a "${gestionSel}".` })
        setShowCursoModal(false); setForm(EMPTY); loadExisting()
      } catch (e: any) { setMsg({ type: 'err', text: e.message }) } finally { setSaving(false) }
    } else {
      // Campaña nueva: sumar/editar en la lista draft.
      if (editIndex !== null) setCursos(cursos.map((c, i) => (i === editIndex ? nuevo : c)))
      else setCursos([...cursos, nuevo])
      setForm(EMPTY); setEditIndex(null); setShowCursoModal(false)
    }
  }
  const editCursoDraft = (i: number) => { setForm(cursos[i]); setEditIndex(i); setCursoMode('draft'); setShowCursoModal(true) }
  const reporteRows = existing.filter((r: any) => {
    if (applied.nombre && String(r.campaign || '') !== applied.nombre) return false
    if (applied.curso && String(r.tipoCurso || '') !== applied.curso) return false
    const ini = r.inicioCurso ? String(r.inicioCurso).slice(0, 10) : ''
    if (applied.desde && (!ini || ini < applied.desde)) return false
    if (applied.hasta && (!ini || ini > applied.hasta)) return false
    if (applied.estado !== 'todos' && rowEstado(r) !== applied.estado) return false
    return true
  })

  const handleReporteCSV = () => {
    exportToExcel(reporteRows, [
      { header: 'Campaña', accessor: (r: any) => r.campaign },
      { header: 'Tipo', accessor: (r: any) => r.tipoCurso },
      { header: 'Salón', accessor: (r: any) => r.salon || '' },
      { header: 'Guía', accessor: (r: any) => guiaNombre(r.guia) },
      { header: 'Horario', accessor: (r: any) => r.horarioCurso },
      { header: 'Inicio curso', accessor: (r: any) => (r.inicioCurso ? String(r.inicioCurso).slice(0, 10) : '') },
      { header: 'Final curso', accessor: (r: any) => (r.finalCurso ? String(r.finalCurso).slice(0, 10) : '') },
      { header: 'Cierre matríc.', accessor: (r: any) => (r.finalCampaign ? String(r.finalCampaign).slice(0, 10) : '') },
      { header: 'Cupos', accessor: (r: any) => `${r.usuInscritos ?? 0}/${r.numeroUsuarios ?? 0}` },
      { header: 'Estado', accessor: (r: any) => ESTADO_META[rowEstado(r)].label },
    ], `reporte_campanas_${hoyEnChile()}`)
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">Campañas</h1>
        <p className="mt-2 text-gray-600">Crea campañas con sus cursos. Estos cursos alimentan el wizard de Crear Contrato.</p>
      </div>

      {/* Pestañas */}
      <div className="border-b border-gray-200">
        <nav className="-mb-px flex gap-6">
          {pestanas.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`py-2 px-1 border-b-2 text-sm font-medium transition-colors flex items-center gap-1.5 ${
                activeTab === key
                  ? 'border-primary-600 text-primary-700'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
              }`}
            >
              {label}
              {/* Semáforo: verde sin cruces, rojo con cruces por resolver. */}
              {key === 'colisiones' && gestionSel && gestionSel !== '__NEW__' && colisionesCount !== null && (
                <span
                  className={`inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 rounded-full text-[11px] font-semibold ${
                    colisionesCount > 0 ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'
                  }`}
                  title={colisionesCount > 0
                    ? `${colisionesCount} colisión(es) de guía por resolver`
                    : 'Sin colisiones de guía'}
                >
                  {colisionesCount > 0 ? colisionesCount : '✓'}
                </span>
              )}
            </button>
          ))}
        </nav>
      </div>

      {msg && (
        <div className={`p-3 rounded-md text-sm ${msg.type === 'ok' ? 'bg-green-50 border border-green-200 text-green-700' : 'bg-red-50 border border-red-200 text-red-700'}`}>
          {msg.text}
        </div>
      )}

      {activeTab === 'gestion' && (
      <div className="space-y-6">

        {/* Selector de campaña */}
        <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm">
          <label className={lblCls}>Nombre de la campaña</label>
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={gestionSel}
              onChange={e => {
                const v = e.target.value
                setGestionSel(v); setMsg(null)
                if (v === '__NEW__') { setCampaign(''); setInicioCampania(''); setFinalCampaign(''); setCursos([]); setForm(EMPTY); setEditIndex(null) }
              }}
              className="px-3 py-2 border border-gray-300 rounded-md text-sm min-w-[260px] focus:ring-2 focus:ring-primary-500"
              title="Seleccionar campaña"
            >
              <option value="">Selecciona una campaña…</option>
              <option value="__NEW__">➕ Crear campaña</option>
              {campaniasOrdenadas.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            {gestionSel && gestionSel !== '__NEW__' && (
              <select
                value={gestionCurso}
                onChange={e => setGestionCurso(e.target.value)}
                className="px-3 py-2 border border-gray-300 rounded-md text-sm min-w-[180px] focus:ring-2 focus:ring-primary-500"
                title="Filtrar por tipo de curso"
              >
                {/* Los cursos salen de la propia campaña, no del catálogo completo:
                    así no se ofrece una opción que dejaría la tabla vacía. */}
                <option value="">Todos los cursos</option>
                {tiposDeCampania(gestionSel).map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            )}
            {gestionSel && gestionSel !== '__NEW__' && (
              <select
                value={gestionGuia}
                onChange={e => setGestionGuia(e.target.value)}
                className="px-3 py-2 border border-gray-300 rounded-md text-sm min-w-[220px] focus:ring-2 focus:ring-primary-500"
                title="Filtrar por guía"
              >
                <option value="">Todos los guías</option>
                {guiasDeCampania(gestionSel).map(g => <option key={g.id} value={g.id}>{g.nombre}</option>)}
              </select>
            )}
            {gestionSel && gestionSel !== '__NEW__' && existing.length > 0 && (
              <button type="button" onClick={handleCSV}
                className="inline-flex items-center px-3 py-2 text-sm font-medium rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
                <ArrowDownTrayIcon className="h-4 w-4 mr-1" /> Descargar CSV
              </button>
            )}
          </div>
        </div>

        {/* CREAR NUEVA CAMPAÑA */}
        {gestionSel === '__NEW__' && (<>
          <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm">
            <h2 className="text-lg font-semibold mb-4">Datos de la campaña</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className={lblCls}>Nombre de la campaña *</label>
                <input type="text" value={campaign} onChange={e => setCampaign(e.target.value)} className={inputCls} placeholder="Ej. AGOSTO172026M (MOSAICO → sufijo M)" />
              </div>
              <div>
                <label className={lblCls}>Inicio de campaña (apertura de matrícula)</label>
                <input type="date" value={inicioCampania} onChange={e => setInicioCampania(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className={lblCls}>Final campaña (cierre de matrícula)</label>
                <input type="date" value={finalCampaign} onChange={e => setFinalCampaign(e.target.value)} className={inputCls} />
              </div>
            </div>
          </div>

          <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold">Cursos de la campaña ({cursos.length})</h2>
              <button type="button" onClick={() => openCursoModal('draft')}
                className="inline-flex items-center px-3 py-2 text-sm font-medium rounded-md text-white bg-primary-600 hover:bg-primary-700">
                <PlusIcon className="h-4 w-4 mr-1" /> Agregar curso
              </button>
            </div>
            {cursos.length === 0 ? (
              <p className="text-gray-500 text-sm">Aún no has agregado cursos. Pulsa «Agregar curso».</p>
            ) : (
              <table className="w-full text-xs [&_th]:whitespace-nowrap [&_td]:whitespace-nowrap [&_th]:font-medium">
                <thead>
                  <tr className="text-left text-gray-500 border-b">
                    <th className="py-2">Tipo</th><th>Salón</th><th>Guía</th><th>Horario</th><th>Inicio</th><th>Duración</th><th>Final</th><th>Cupos</th><th aria-label="Acciones"></th>
                  </tr>
                </thead>
                <tbody>
                  {cursos.map((c, i) => (
                    <tr key={i} className={`border-b last:border-0 ${editIndex === i ? 'bg-primary-50' : ''}`}>
                      <td className="py-2 font-medium">{c.tipoCurso}</td>
                      <td>{c.salon || '—'}</td>
                      <td>{guiaNombre(c.guia)}</td>
                      <td>{c.horarioCurso}</td>
                      <td>{c.inicioCurso}</td>
                      <td>{c.duracionCurso} mes(es)</td>
                      <td>{c.finalCurso || '—'}</td>
                      <td>{c.numeroUsuarios}</td>
                      <td className="text-right whitespace-nowrap">
                        <button type="button" onClick={() => editCursoDraft(i)} className="text-primary-600 hover:text-primary-700 mr-2" title="Editar curso">
                          <PencilSquareIcon className="h-5 w-5 inline" />
                        </button>
                        <button type="button" onClick={() => removeCurso(i)} className="text-red-600 hover:text-red-700" title="Quitar curso">
                          <TrashIcon className="h-5 w-5 inline" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {cursos.length > 0 && (
              <div className="mt-4 flex justify-end">
                <button type="button" onClick={() => submit()} disabled={saving}
                  className="inline-flex items-center px-4 py-2 text-sm font-medium rounded-md text-white bg-accent-600 hover:bg-accent-700 disabled:opacity-50">
                  {saving ? 'Guardando...' : 'Crear Campaña'}
                </button>
              </div>
            )}
          </div>
        </>)}

        {/* CAMPAÑA EXISTENTE SELECCIONADA */}
        {gestionSel && gestionSel !== '__NEW__' && (
          <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold">
                Cursos de {gestionSel} ({cursosGestion(gestionSel).length}
                {(gestionCurso || gestionGuia) ? ` de ${cursosDeCampania(gestionSel).length}` : ''})
              </h2>
              <button type="button" onClick={() => openCursoModal('existing')}
                className="inline-flex items-center px-3 py-2 text-sm font-medium rounded-md text-white bg-primary-600 hover:bg-primary-700">
                <PlusIcon className="h-4 w-4 mr-1" /> Agregar curso
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs [&_th]:whitespace-nowrap [&_td]:whitespace-nowrap [&_th]:font-medium">
                <thead>
                  <tr className="text-left text-gray-500 border-b">
                    <th className="py-2">Tipo</th><th>Salón</th><th>Guía</th><th>Horario</th><th>Inicio curso</th><th>Final curso</th><th>Cierre matríc.</th><th>Cupos</th><th>Estado</th><th>Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {cursosGestion(gestionSel).map((r: any) => {
                    const full = (r.usuInscritos ?? 0) >= (r.numeroUsuarios ?? 0) && (r.numeroUsuarios ?? 0) > 0
                    const est = rowEstado(r)
                    return (
                      <tr key={r._id} className="border-b last:border-0">
                        <td className="py-2 font-medium">{r.tipoCurso}</td>
                        <td>{r.salon || '—'}</td>
                        <td>{guiaNombre(r.guia)}</td>
                        <td>{r.horarioCurso}</td>
                        <td>{r.inicioCurso ? String(r.inicioCurso).slice(0, 10) : '—'}</td>
                        <td>{r.finalCurso ? String(r.finalCurso).slice(0, 10) : '—'}</td>
                        <td>{r.finalCampaign ? String(r.finalCampaign).slice(0, 10) : '—'}</td>
                        <td>
                          <button type="button" onClick={() => openInscritos(r)} title="Ver inscritos (nombre e ID)"
                            className={`px-2 py-0.5 rounded-full text-xs font-semibold cursor-pointer hover:ring-2 hover:ring-offset-1 transition ${full ? 'bg-yellow-100 text-yellow-700 hover:ring-yellow-300' : 'bg-green-100 text-green-700 hover:ring-green-300'}`}>
                            {r.usuInscritos ?? 0}/{r.numeroUsuarios ?? 0}
                          </button>
                        </td>
                        <td>
                          <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${ESTADO_META[est].cls}`}>
                            {ESTADO_META[est].label}
                          </span>
                        </td>
                        <td className="whitespace-nowrap">
                          {Number(r.ajustes) > 0 ? (
                            /* Cerrado o ampliado en Ajuste Cursos: editarlo aquí recalcularía
                               el final desde la duración y desharía el ajuste. */
                            <button type="button" onClick={() => { setCambioGuiaMsg(null); setCambioGuia({ row: r, guia: r.guia || '' }) }}
                              className="text-primary-600 hover:text-primary-700 mr-2"
                              title="Curso ajustado en Ajuste Cursos: sólo se puede cambiar el guía">
                              <UserIcon className="h-5 w-5 inline" />
                            </button>
                          ) : (
                            <button type="button" onClick={() => openEdit(r)} className="text-primary-600 hover:text-primary-700 mr-2" title="Editar curso">
                              <PencilSquareIcon className="h-5 w-5 inline" />
                            </button>
                          )}
                          <button type="button" onClick={() => setDeleting(r)} className="text-red-600 hover:text-red-700" title="Eliminar curso">
                            <TrashIcon className="h-5 w-5 inline" />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {!gestionSel && (
          <div className="bg-white border border-gray-200 rounded-xl p-8 shadow-sm text-center text-gray-500 text-sm">
            Selecciona una campaña para ver y editar sus cursos, o elige «➕ Crear campaña».
          </div>
        )}
      </div>
      )}

      {activeTab === 'reporte' && (
        detalleCampaign ? (
          /* DETALLE de una campaña (tabla) */
          <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <button type="button" onClick={() => setDetalleCampaign(null)}
                  className="text-sm text-primary-600 hover:text-primary-800 mb-1">← Volver a las tarjetas</button>
                <h2 className="text-lg font-semibold">{detalleCampaign} · {cursosDetalle(detalleCampaign).length} curso(s)</h2>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-sm text-gray-500">Curso</label>
                <select value={detalleCurso} onChange={e => setDetalleCurso(e.target.value)}
                  className="border border-gray-300 rounded-md px-2 py-2 text-sm">
                  <option value="">Todos</option>
                  {tiposDeCampania(detalleCampaign).map(t => <option key={t} value={t}>{t}</option>)}
                </select>
                <button type="button" onClick={() => exportToExcel(cursosDetalle(detalleCampaign), [
                { header: 'Campaña', accessor: (r: any) => r.campaign },
                { header: 'Tipo', accessor: (r: any) => r.tipoCurso },
                { header: 'Salón', accessor: (r: any) => r.salon || '' },
                { header: 'Guía', accessor: (r: any) => guiaNombre(r.guia) },
                { header: 'Horario', accessor: (r: any) => r.horarioCurso },
                { header: 'Inicio curso', accessor: (r: any) => (r.inicioCurso ? String(r.inicioCurso).slice(0, 10) : '') },
                { header: 'Final curso', accessor: (r: any) => (r.finalCurso ? String(r.finalCurso).slice(0, 10) : '') },
                { header: 'Cierre matrícula', accessor: (r: any) => (r.finalCampaign ? String(r.finalCampaign).slice(0, 10) : '') },
                { header: 'Cupos', accessor: (r: any) => r.numeroUsuarios ?? 0 },
                { header: 'Inscritos', accessor: (r: any) => r.usuInscritos ?? 0 },
                { header: 'Estado', accessor: (r: any) => ESTADO_META[rowEstado(r)].label },
              ], `${detalleCampaign}`)}
                className="inline-flex items-center px-3 py-2 text-sm font-medium rounded-md border border-green-200 bg-green-100 text-green-700 hover:bg-green-200">
                <ArrowDownTrayIcon className="h-4 w-4 mr-1" /> Descargar CSV
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs [&_th]:whitespace-nowrap [&_td]:whitespace-nowrap [&_th]:font-medium">
                <thead>
                  <tr className="text-left text-gray-500 border-b">
                    <th className="py-2">Tipo</th><th>Salón</th><th>Guía</th><th>Horario</th><th>Inicio curso</th><th>Final curso</th><th>Cierre matríc.</th><th>Cupos</th><th>Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {cursosDetalle(detalleCampaign).map((r: any) => {
                    const full = (r.usuInscritos ?? 0) >= (r.numeroUsuarios ?? 0) && (r.numeroUsuarios ?? 0) > 0
                    const est = rowEstado(r)
                    return (
                      <tr key={r._id} className="border-b last:border-0">
                        <td className="py-2 font-medium">{r.tipoCurso}</td>
                        <td>{r.salon || '—'}</td>
                        <td>{guiaNombre(r.guia)}</td>
                        <td>{r.horarioCurso}</td>
                        <td>{r.inicioCurso ? String(r.inicioCurso).slice(0, 10) : '—'}</td>
                        <td>{r.finalCurso ? String(r.finalCurso).slice(0, 10) : '—'}</td>
                        <td>{r.finalCampaign ? String(r.finalCampaign).slice(0, 10) : '—'}</td>
                        <td>
                          <button type="button" onClick={() => openInscritos(r)} title="Ver inscritos (nombre e ID)"
                            className={`px-2 py-0.5 rounded-full text-xs font-semibold cursor-pointer hover:ring-2 hover:ring-offset-1 transition ${full ? 'bg-yellow-100 text-yellow-700 hover:ring-yellow-300' : 'bg-green-100 text-green-700 hover:ring-green-300'}`}>
                            {r.usuInscritos ?? 0}/{r.numeroUsuarios ?? 0}
                          </button>
                        </td>
                        <td>
                          <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${ESTADO_META[est].cls}`}>
                            {ESTADO_META[est].label}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          /* TARJETAS agrupadas por estado */
          <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm space-y-6">
            {campaniasAgg.length === 0 ? (
              <p className="text-gray-500 text-sm">Aún no hay campañas creadas.</p>
            ) : (
              ([['matricula', 'En matrícula'], ['activo', 'Activas'], ['cerrado', 'Cerradas']] as const).map(([estado, titulo]) => {
                const grupo = campaniasAgg.filter(g => campEstado(g) === estado)
                return (
                  <div key={estado}>
                    <div className="flex items-center gap-2 mb-3">
                      <span className={`inline-block w-2.5 h-2.5 rounded-full ${estado === 'matricula' ? 'bg-blue-500' : estado === 'activo' ? 'bg-green-500' : 'bg-gray-400'}`} />
                      <h3 className="text-sm font-semibold text-gray-700">{titulo} ({grupo.length})</h3>
                    </div>
                    {grupo.length === 0 ? (
                      <p className="text-gray-400 text-sm ml-4">Ninguna</p>
                    ) : (
                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                        {grupo.map(g => (
                          <button
                            key={g.campaign}
                            type="button"
                            onClick={() => setDetalleCampaign(g.campaign)}
                            className={`text-left rounded-lg border p-4 transition-colors hover:shadow-sm ${
                              estado === 'matricula' ? 'bg-blue-50 border-blue-100 hover:border-blue-300'
                              : estado === 'activo' ? 'bg-green-50 border-green-100 hover:border-green-300'
                              : 'bg-gray-50 border-gray-200 hover:border-gray-300'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <div className="font-semibold text-gray-900 hover:underline">{g.campaign}</div>
                                <div className="text-xs text-gray-500 mt-0.5">
                                  {g.rows.length} curso(s){g.finalCampaign ? ` · cierre matrícula ${String(g.finalCampaign).slice(0, 10)}` : ''}
                                </div>
                              </div>
                              <div className="text-sm font-semibold text-gray-700 whitespace-nowrap">{g.inscritos}/{g.cupos} <span className="font-normal text-gray-500">matriculados</span></div>
                            </div>
                            <div className="flex flex-wrap gap-1.5 mt-3">
                              {Object.entries(g.porTipo).sort().map(([tipo, n]) => (
                                <span key={tipo} className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-white/70 border border-gray-200 text-gray-700">
                                  {tipo} <span className="ml-1 font-semibold">{n as number}</span>
                                </span>
                              ))}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        )
      )}

      {/* Modal: Agregar / Editar curso (formulario) */}
      {showCursoModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-3xl w-full p-6 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-bold text-gray-900 mb-4">
              {editIndex !== null ? 'Editar curso' : 'Agregar curso'}
              {cursoMode === 'existing' && <span className="text-sm font-normal text-gray-500"> — {gestionSel}</span>}
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div>
                <label className={lblCls}>Tipo de curso *</label>
                <select value={form.tipoCurso} onChange={e => setForm({ ...form, tipoCurso: e.target.value, horarioCurso: '' })} className={inputCls} title="Tipo de curso">
                  <option value="">Seleccionar...</option>
                  {tiposCurso.map(t => <option key={t.tipoCurso} value={t.tipoCurso}>{t.tipoCurso}{t.esMenores ? ' (menores)' : ''}</option>)}
                </select>
              </div>
              <div>
                <label className={lblCls}>Salón</label>
                <input type="text" value={form.salon} onChange={e => setForm({ ...form, salon: e.target.value })} className={inputCls} placeholder="Ej. Salón A / Aula 3" />
              </div>
              <div>
                <label className={lblCls}>Guía</label>
                <select value={form.guia} onChange={e => setForm({ ...form, guia: e.target.value })} className={inputCls} title="Guía del curso">
                  <option value="">Seleccionar...</option>
                  {guias.map(g => <option key={g._id} value={g._id}>{g.nombreCompleto}</option>)}
                </select>
              </div>
              <div>
                <label className={lblCls}>Horario *</label>
                <select value={form.horarioCurso} disabled={!form.tipoCurso} onChange={e => setForm({ ...form, horarioCurso: e.target.value })} className={inputCls} title="Horario">
                  <option value="">Seleccionar...</option>
                  {horariosOpts.map(h => <option key={h} value={h}>{h}</option>)}
                </select>
              </div>
              <div>
                <label className={lblCls}>N° de usuarios (cupos) *</label>
                <input type="number" min={1} value={form.numeroUsuarios || ''} onChange={e => setForm({ ...form, numeroUsuarios: parseInt(e.target.value || '0', 10) || 0 })} className={inputCls} />
              </div>
              <div>
                <label className={lblCls}>Inicio del curso *</label>
                <input type="date" value={form.inicioCurso} onChange={e => setForm({ ...form, inicioCurso: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={lblCls}>Duración (meses) *</label>
                <input type="number" min={1} value={form.duracionCurso || ''} onChange={e => setForm({ ...form, duracionCurso: parseInt(e.target.value || '0', 10) || 0 })} className={inputCls} />
              </div>
              <div>
                <label className={lblCls}>Final del curso (calculado)</label>
                <input type="text" value={finalCurso} disabled className={inputCls} placeholder="—" />
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" onClick={() => { setShowCursoModal(false); setForm(EMPTY); setEditIndex(null) }} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancelar</button>
              <button type="button" onClick={submitCursoModal} disabled={saving || !canAdd}
                className="inline-flex items-center px-4 py-2 text-sm font-medium rounded-md text-white bg-primary-600 hover:bg-primary-700 disabled:opacity-50">
                <PlusIcon className="h-4 w-4 mr-1" /> {saving ? 'Guardando...' : (editIndex !== null ? 'Guardar cambios' : 'Agregar curso')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de confirmación al agregar/editar curso */}
      {confirmOpen && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-md w-full p-6">
            <h3 className="text-lg font-bold text-gray-900 mb-3">{editing ? 'Confirmar cambios del curso' : 'Confirmar curso'}</h3>
            <div className="text-sm text-gray-700 space-y-1 mb-5">
              <p><b>Tipo:</b> {form.tipoCurso}{esMenores(form.tipoCurso) ? ' (menores)' : ''}</p>
              <p><b>Salón:</b> {form.salon || '—'}</p>
              <p><b>Guía:</b> {guiaNombre(form.guia)}</p>
              <p><b>Horario:</b> {form.horarioCurso}</p>
              <p><b>Inicio:</b> {form.inicioCurso} · <b>Duración:</b> {form.duracionCurso} mes(es)</p>
              <p><b>Final:</b> {finalCurso || '—'}</p>
              <p><b>Cupos:</b> {form.numeroUsuarios}</p>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmOpen(false)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancelar</button>
              <button type="button" onClick={confirmAdd} className="px-4 py-2 text-sm rounded-md text-white bg-primary-600 hover:bg-primary-700">{editing ? 'Guardar cambios' : 'Confirmar y agregar'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: editar curso guardado */}
      {editRow && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-2xl w-full p-6 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-bold text-gray-900 mb-1">Editar curso — {editRow.campaign}</h3>
            <p className="text-xs text-gray-500 mb-4">Inscritos actuales: {editRow.usuInscritos ?? 0}</p>
            {editMsg && (
              <div className="mb-4 p-2.5 rounded-md text-sm bg-red-50 border border-red-200 text-red-700">{editMsg}</div>
            )}
            <div className="grid grid-cols-3 gap-4">
              <div>
                <label className={lblCls}>Tipo de curso *</label>
                <select value={editRow.tipoCurso} onChange={e => setEditRow({ ...editRow, tipoCurso: e.target.value, horarioCurso: '' })} className={inputCls}>
                  {tiposCurso.map(t => <option key={t.tipoCurso} value={t.tipoCurso}>{t.tipoCurso}{t.esMenores ? ' (menores)' : ''}</option>)}
                </select>
              </div>
              <div>
                <label className={lblCls}>Salón</label>
                <input type="text" value={editRow.salon} onChange={e => setEditRow({ ...editRow, salon: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={lblCls}>Guía</label>
                <select value={editRow.guia || ''} onChange={e => setEditRow({ ...editRow, guia: e.target.value })} className={inputCls} title="Guía del curso">
                  <option value="">Seleccionar...</option>
                  {guias.map(g => <option key={g._id} value={g._id}>{g.nombreCompleto}</option>)}
                </select>
              </div>
              <div>
                <label className={lblCls}>Horario *</label>
                <select value={editRow.horarioCurso} onChange={e => setEditRow({ ...editRow, horarioCurso: e.target.value })} className={inputCls}>
                  <option value="">Seleccionar...</option>
                  {(editRow.horarioCurso && !horariosDe(editRow.tipoCurso).includes(editRow.horarioCurso)
                    ? [editRow.horarioCurso, ...horariosDe(editRow.tipoCurso)]
                    : horariosDe(editRow.tipoCurso)
                  ).map(h => <option key={h} value={h}>{h}{editRow.horarioCurso === h && !horariosDe(editRow.tipoCurso).includes(h) ? ' (actual)' : ''}</option>)}
                </select>
              </div>
              <div>
                <label className={lblCls}>N° de usuarios (cupos) *</label>
                <input type="number" min={1} value={editRow.numeroUsuarios || ''} onChange={e => setEditRow({ ...editRow, numeroUsuarios: parseInt(e.target.value || '0', 10) || 0 })} className={inputCls} />
              </div>
              <div>
                <label className={lblCls}>Inicio del curso</label>
                <input type="date" value={editRow.inicioCurso} onChange={e => setEditRow({ ...editRow, inicioCurso: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={lblCls}>Duración (meses)</label>
                <input type="number" min={1} value={editRow.duracionCurso || ''} onChange={e => setEditRow({ ...editRow, duracionCurso: parseInt(e.target.value || '0', 10) || 0 })} className={inputCls} />
              </div>
              <div>
                <label className={lblCls}>Final del curso (calculado)</label>
                <input type="text" value={editFinalCurso} disabled className={inputCls} placeholder="—" />
              </div>
              <div>
                <label className={lblCls}>Inicio campaña</label>
                <input type="date" value={editRow.inicioCampania} onChange={e => setEditRow({ ...editRow, inicioCampania: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={lblCls}>Cierre matrícula</label>
                <input type="date" value={editRow.finalCampaign} onChange={e => setEditRow({ ...editRow, finalCampaign: e.target.value })} className={inputCls} />
              </div>
            </div>
            <label className="inline-flex items-center mt-4 cursor-pointer">
              <input type="checkbox" checked={editRow.activa} onChange={e => setEditRow({ ...editRow, activa: e.target.checked })} className="h-4 w-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500" />
              <span className="ml-2 text-sm text-gray-700">Activa (visible en el wizard de contratos)</span>
            </label>
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" onClick={() => setEditRow(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancelar</button>
              <button type="button" onClick={() => saveEdit()} disabled={rowBusy} className="px-4 py-2 text-sm rounded-md text-white bg-primary-600 hover:bg-primary-700 disabled:opacity-50">
                {rowBusy ? 'Guardando...' : 'Guardar cambios'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: eliminar curso guardado */}
      {cambioGuia && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-md w-full p-6">
            <h3 className="text-lg font-bold text-gray-900 mb-1">Cambiar guía del curso</h3>
            <p className="text-sm text-gray-600 mb-4">
              <b>{cambioGuia.row.tipoCurso} · Salón {cambioGuia.row.salon || '—'}</b> · {cambioGuia.row.horarioCurso} ({cambioGuia.row.campaign})
            </p>
            <label className="block text-sm font-medium text-gray-700 mb-1">Guía nuevo</label>
            <select value={cambioGuia.guia} onChange={e => setCambioGuia({ ...cambioGuia, guia: e.target.value })} className={inputCls}>
              <option value="">— Sin guía —</option>
              {guias.map(g => <option key={g._id} value={g._id}>{g.nombreCompleto}</option>)}
            </select>
            <p className="text-xs text-gray-500 mt-3">
              Este curso ya fue ajustado, así que no se regenera: sólo las clases <b>futuras</b> pasan al guía nuevo y a su sala de Zoom.
              Las clases ya dictadas y las fechas no cambian. Un reemplazo puesto a mano en una clase se respeta.
              Si el curso está unido a otros salones, el cambio aplica a todo el grupo.
            </p>
            {cambioGuiaMsg && <div className="mt-3 p-2 text-sm rounded bg-red-50 text-red-700 border border-red-200">{cambioGuiaMsg}</div>}
            <div className="flex justify-end gap-2 mt-5">
              <button type="button" onClick={() => setCambioGuia(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancelar</button>
              <button type="button" onClick={guardarCambioGuia}
                disabled={rowBusy || (cambioGuia.guia || '') === (cambioGuia.row.guia || '')}
                className="px-4 py-2 text-sm rounded-md text-white bg-primary-600 hover:bg-primary-700 disabled:opacity-50">
                {rowBusy ? 'Guardando...' : 'Cambiar guía'}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleting && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-md w-full p-6">
            <h3 className="text-lg font-bold text-gray-900 mb-3">Eliminar curso</h3>
            <p className="text-sm text-gray-600 mb-5">
              ¿Eliminar el curso <b>{deleting.tipoCurso} · {deleting.horarioCurso}</b> de la campaña <b>{deleting.campaign}</b>?
              {(deleting.usuInscritos ?? 0) > 0 && <span className="block mt-2 text-red-600">⚠️ Tiene {deleting.usuInscritos} inscrito(s). Ya no aparecerá en el wizard.</span>}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeleting(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancelar</button>
              <button type="button" onClick={doDelete} disabled={rowBusy} className="px-4 py-2 text-sm rounded-md text-white bg-red-600 hover:bg-red-700 disabled:opacity-50">
                {rowBusy ? 'Eliminando...' : 'Eliminar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: inscritos de un curso/salón (click en el badge de Cupos) */}
      {inscritosCurso && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/50" onClick={() => setInscritosCurso(null)} />
          <div className="relative bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[85vh] overflow-hidden flex flex-col">
            <div className="px-5 py-4 border-b flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-gray-900">
                  Inscritos · {inscritosCurso.tipoCurso} · Salón {inscritosCurso.salon || '—'}
                </h3>
                <p className="text-xs text-gray-500">
                  {inscritosCurso.campaign} · {inscritosCurso.horarioCurso} · {inscritosCurso.inscritos ?? 0}/{inscritosCurso.total ?? 0} cupos
                </p>
              </div>
              <button type="button" onClick={() => setInscritosCurso(null)} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">×</button>
            </div>
            <div className="overflow-y-auto">
              {inscritosLoading ? (
                <p className="p-5 text-sm text-gray-500">Cargando…</p>
              ) : !inscritosList || inscritosList.length === 0 ? (
                <p className="p-5 text-sm text-gray-500">Sin beneficiarios inscritos en este salón.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 sticky top-0 text-xs text-gray-500 uppercase">
                    <tr>
                      <th className="text-left px-4 py-2 w-8">#</th>
                      <th className="text-left px-4 py-2">Nombre</th>
                      <th className="text-left px-4 py-2">ID</th>
                      <th className="text-left px-4 py-2">Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inscritosList.map((b: any, i: number) => (
                      <tr key={b.peopleId} className="border-b last:border-0">
                        <td className="px-4 py-2 text-gray-400">{i + 1}</td>
                        <td className="px-4 py-2 text-gray-900">
                          {b.academicaId
                            ? <a href={`/student/${b.academicaId}`} target="_blank" rel="noopener noreferrer" className="text-primary-700 hover:underline">{b.nombre}</a>
                            : b.nombre}
                        </td>
                        <td className="px-4 py-2 font-mono text-xs text-gray-700">{b.numeroId}</td>
                        <td className="px-4 py-2">
                          {(() => {
                            const e = b.estadoContrato || (b.aprobacion || 'Pendiente')
                            const cls = e === 'Aprobado' ? 'text-emerald-600'
                              : e === 'Devuelto' ? 'text-blue-600'
                              : e === 'Pendiente' ? 'text-amber-600'
                              : 'text-red-600'
                            return <span className={`text-xs ${cls}`}>{e}</span>
                          })()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="px-5 py-3 border-t bg-gray-50 flex justify-end">
              <button type="button" onClick={() => setInscritosCurso(null)} className="px-4 py-2 text-sm rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50">Cerrar</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de colisión de horario del guía — corregir y reintentar.
          NO existe "guardar igual": el objetivo es evitar la asignación cruzada. */}
      {colision && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-start justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl shadow-xl max-w-lg w-full my-8">
            <div className="px-5 py-3 border-b border-gray-100">
              <h3 className="font-bold text-gray-900">⚠ El guía ya tiene un curso a esa hora</h3>
              <p className="text-xs text-gray-500">Cambia el horario o el guía para poder guardar.</p>
            </div>

            <div className="p-5">
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 mb-4">
                <p className="text-[11px] uppercase tracking-wide text-amber-800 font-bold mb-1">Choca con</p>
                <ul className="space-y-1">
                  {colision.colisiones.map((c: any, i: number) => (
                    <li key={i} className="text-[13px] text-amber-900">
                      {c.mismoEnvio ? 'Otro curso de este mismo envío: ' : ''}
                      {c.campaign} · {c.tipoCurso}{c.salon ? ` · ${c.salon}` : ''} · {c.horarioCurso}
                      {c.inicioCurso && c.finalCurso && (
                        <span className="text-amber-700"> ({c.inicioCurso} → {c.finalCurso})</span>
                      )}
                      {c.vigenciaIndeterminada && (
                        <span className="block text-[11px] text-amber-700">Sin fechas de vigencia — no se pudo descartar el cruce.</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>

              <p className="text-[11px] uppercase tracking-wide text-gray-500 font-bold mb-2">
                Curso que intentas guardar: {colision.curso.tipoCurso}{colision.curso.salon ? ` · ${colision.curso.salon}` : ''}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="col-horario" className="block text-xs font-medium text-gray-500 uppercase mb-1">Horario</label>
                  <select id="col-horario" value={colHorario} onChange={e => setColHorario(e.target.value)} className={inputCls}>
                    {horariosDe(colision.curso.tipoCurso).map(h => <option key={h} value={h}>{h}</option>)}
                    {/* El actual, aunque ya no esté en el catálogo (cursos antiguos) */}
                    {!horariosDe(colision.curso.tipoCurso).includes(colision.curso.horarioCurso) && (
                      <option value={colision.curso.horarioCurso}>{colision.curso.horarioCurso} (actual)</option>
                    )}
                  </select>
                </div>
                <div>
                  <label htmlFor="col-guia" className="block text-xs font-medium text-gray-500 uppercase mb-1">Guía</label>
                  <select id="col-guia" value={colGuia} onChange={e => setColGuia(e.target.value)} className={inputCls}>
                    <option value="">Sin guía</option>
                    {guias.map(g => <option key={g._id} value={g._id}>{g.nombreCompleto}</option>)}
                  </select>
                </div>
              </div>

              {sinCambios && (
                <p className="text-[12px] text-gray-500 mt-3">
                  Cambia el horario o el guía: con estos valores el cruce sigue ahí.
                </p>
              )}
            </div>

            {/* El cruce también se puede resolver UNIENDO los salones: el guía dicta
                una sola sesión para los dos cursos, y la asistencia se sigue marcando
                por curso. Sólo cuando los dos son de la misma campaña y el MISMO
                horario — si apenas se solapan no hay un evento común que compartir. */}
            {colision?.unible && (
              <div className="px-5 pb-4">
                <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3">
                  <p className="text-sm font-semibold text-indigo-900">¿Es la misma clase?</p>
                  <p className="text-xs text-indigo-800/90 mt-0.5">
                    Si el guía dicta los dos cursos a la vez, puedes <strong>unir los salones</strong> en vez de
                    cambiar el horario: comparten la sesión y cada curso conserva su lista y su cupo.
                  </p>
                  <button type="button" onClick={unirColision} disabled={saving || rowBusy}
                    className="mt-2 px-3 py-1.5 text-sm rounded-lg bg-indigo-600 text-white font-medium hover:bg-indigo-700 disabled:opacity-40">
                    {saving || rowBusy ? 'Uniendo…' : '🔗 Unir salones y guardar'}
                  </button>
                </div>
              </div>
            )}

            <div className="px-5 py-3 border-t bg-gray-50 flex justify-end gap-3">
              <button type="button" onClick={cancelarColision}
                className="px-4 py-2 text-sm rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50">
                Cancelar
              </button>
              <button type="button" onClick={reintentarColision} disabled={sinCambios || saving || rowBusy}
                className="px-4 py-2 text-sm rounded-lg bg-primary-600 text-white font-medium hover:bg-primary-700 disabled:opacity-40">
                {saving || rowBusy ? 'Guardando…' : 'Aplicar y guardar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'colisiones' && (
        <ColisionesTab
          campaign={gestionSel && gestionSel !== '__NEW__' ? gestionSel : ''}
          onCount={setColisionesCount}
        />
      )}

      {activeTab === 'ajuste' && puedeAjustar && (
        <AjusteCursosTab
          campanias={campaniasOrdenadas}
          campaignInicial={gestionSel && gestionSel !== '__NEW__' ? gestionSel : ''}
          onAjustado={loadExisting}
        />
      )}

      {/* Curso CON ALUMNOS al que le cambian horario / salón / tipo */}
      {arrastreAlumnos && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-lg w-full p-6 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-gray-900">Este curso tiene alumnos</h3>
            <p className="text-sm text-gray-600 mt-2">
              Vas a mover el curso de{' '}
              <strong>{arrastreAlumnos.antes?.tipoCurso} · Salón {arrastreAlumnos.antes?.salon || '—'} · {arrastreAlumnos.antes?.horarioCurso}</strong>
              {' '}a{' '}
              <strong>{arrastreAlumnos.despues?.tipoCurso} · Salón {arrastreAlumnos.despues?.salon || '—'} · {arrastreAlumnos.despues?.horarioCurso}</strong>.
            </p>

            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3">
              <div className="text-sm font-medium text-amber-900">Qué va a pasar</div>
              <ul className="mt-2 space-y-1 text-sm text-amber-800 list-disc list-inside">
                {(arrastreAlumnos.consecuencias || []).map((c: string, i: number) => <li key={i}>{c}</li>)}
              </ul>
            </div>

            <details className="mt-3">
              <summary className="cursor-pointer text-sm font-medium text-gray-700">
                Ver los {arrastreAlumnos.alumnos?.length || 0} alumno(s) que se mueven
              </summary>
              <ul className="mt-2 space-y-1 text-sm max-h-48 overflow-y-auto">
                {(arrastreAlumnos.alumnos || []).map((a: any) => (
                  <li key={a.numeroId} className="border border-gray-200 rounded-md px-3 py-1.5 text-gray-800 flex justify-between gap-3">
                    <span className="truncate">{a.nombre}</span>
                    <span className="text-gray-500 font-mono text-xs flex-shrink-0">{a.numeroId}</span>
                  </li>
                ))}
              </ul>
            </details>

            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={rowBusy}
                onClick={() => { setArrastreAlumnos(null); setRowBusy(false) }}
                className="px-4 py-2 text-sm rounded-md border border-gray-300 hover:bg-gray-50 disabled:opacity-50">
                Cancelar
              </button>
              <button type="button" disabled={rowBusy}
                onClick={() => saveEdit({ arrastrarAlumnos: true })}
                className="px-4 py-2 text-sm rounded-md text-white bg-primary-600 hover:bg-primary-700 disabled:opacity-50">
                {rowBusy ? 'Moviendo…' : `Mover el curso y sus ${arrastreAlumnos.alumnos?.length || 0} alumno(s)`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cambio de horario en un curso que comparte salón */}
      {cambioHorarioGrupo && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-lg w-full p-6">
            <h3 className="text-lg font-semibold text-gray-900">Este curso comparte salón</h3>
            <p className="text-sm text-gray-600 mt-2">
              <strong>{cambioHorarioGrupo.curso?.tipoCurso} · Salón {cambioHorarioGrupo.curso?.salon}</strong> se
              dicta junto con {cambioHorarioGrupo.hermanos?.length === 1 ? 'otro curso' : `otros ${cambioHorarioGrupo.hermanos?.length} cursos`} en{' '}
              <strong>{cambioHorarioGrupo.horarioAnterior}</strong>:
            </p>
            <ul className="mt-2 space-y-1 text-sm">
              {(cambioHorarioGrupo.hermanos || []).map((h: any) => (
                <li key={h._id} className="border border-gray-200 rounded-md px-3 py-1.5 text-gray-800">
                  {h.tipoCurso} · Salón {h.salon}
                </li>
              ))}
            </ul>
            <p className="text-sm text-gray-600 mt-3">
              Vas a cambiarlo a <strong>{cambioHorarioGrupo.horarioNuevo}</strong>. ¿Qué hacemos con el grupo?
            </p>
            <div className="mt-4 space-y-2">
              <button type="button" disabled={rowBusy}
                onClick={() => saveEdit({ accionGrupoHorario: 'propagar' })}
                className="w-full text-left px-4 py-3 rounded-lg border border-primary-200 bg-primary-50 hover:bg-primary-100 disabled:opacity-50">
                <div className="text-sm font-medium text-primary-800">Cambiar el horario a todo el grupo</div>
                <div className="text-xs text-primary-700 mt-0.5">
                  Los {(cambioHorarioGrupo.hermanos?.length || 0) + 1} cursos pasan a {cambioHorarioGrupo.horarioNuevo} y se siguen dictando juntos.
                </div>
              </button>
              <button type="button" disabled={rowBusy}
                onClick={() => saveEdit({ accionGrupoHorario: 'separar' })}
                className="w-full text-left px-4 py-3 rounded-lg border border-gray-300 hover:bg-gray-50 disabled:opacity-50">
                <div className="text-sm font-medium text-gray-800">Separar este curso del grupo</div>
                <div className="text-xs text-gray-600 mt-0.5">
                  Sólo este curso pasa a {cambioHorarioGrupo.horarioNuevo}; los demás se quedan como están.
                </div>
              </button>
            </div>
            <div className="mt-4 flex justify-end">
              <button type="button" onClick={() => { setCambioHorarioGrupo(null); setRowBusy(false) }} disabled={rowBusy}
                className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {salonPadre && (
        <AdicionarSalonModal
          padre={salonPadre}
          cursos={existing as CursoLite[]}
          guiaNombre={guiaNombre(salonPadre.guia)}
          onClose={() => { setSalonPadre(null); loadExisting() }}
          onUnido={loadExisting}
        />
      )}
    </div>
  )
}
