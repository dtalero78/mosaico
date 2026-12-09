'use client'

import { useState, useEffect, type ComponentType } from 'react'
import toast from 'react-hot-toast'
import {
  CheckCircleIcon,
  XCircleIcon,
  UserGroupIcon,
  ChatBubbleLeftRightIcon,
  DocumentTextIcon,
  ExclamationTriangleIcon,
  HandRaisedIcon,
  ClockIcon,
  ClipboardDocumentCheckIcon,
  AcademicCapIcon,
  TrophyIcon,
  BoltIcon,
  VideoCameraIcon,
  MicrophoneIcon,
} from '@heroicons/react/24/outline'
import ReportarCasoModal from './ReportarCasoModal'
import { isJumpStep as esJumpStep } from '@/lib/motor-academico'
import {
  HORAS_NIVELACION, DURACIONES_NIVELACION, etiquetaDuracionNivelacion, NOTA_NIVELACION_SUGERIDA,
  solicitudAbierta, MENSAJE_SOLICITUD_CERRADA,
} from '@/lib/nivelacion-confirmacion'
import {
  ETAPA_NIVELACION_META, TIPO_NIVELACION_SIN_RESOLVER, type NivelacionViva,
} from '@/lib/nivelacion-viva'

interface CalendarioEvent {
  _id: string
  nombreEvento: string
  evento: 'SESSION' | 'CLUB' | 'WELCOME' | 'NIVELACION' | 'OLIMPIADA' | 'RECUPERACION' | 'GRADUACION'
  tipo?: string
  dia: string
  advisor: string
  tituloONivel: string
  nivel?: string   // MOSAICO: = tipoCurso del evento (YOJI, KODOMO, …) — curso para las lecciones de nivelación
  step?: string
  observaciones?: string
  limiteUsuarios: number
  linkZoom?: string
}

interface ClassRecord {
  _id: string
  idEstudiante: string
  idEvento: string
  asistencia: boolean
  participacion: boolean
  calificacion?: string
  comentarios?: string
  advisorAnotaciones?: string
  actividadPropuesta?: string
  hePuntualidad?: boolean
  heAsignacion?: boolean
  daDominio?: boolean
  daDesafio?: boolean
  acPermanencia?: boolean
  acRespeto?: boolean
  acDisposicion?: boolean   // uso adecuado de cámara
  acMicrofono?: boolean     // uso adecuado de micrófono
  nivel?: string
  step?: string
  noAprobo?: boolean
  /** Ausencia justificada + su motivo. La falta sigue contando como ausencia. */
  escusa?: boolean
  justificaescusa?: string
  /** Cómo le fue en su clase ANTERIOR de este curso (para el aviso de inasistencia). */
  prevFecha?: string | null
  prevAsistio?: boolean | null
  prevLeccion?: string | null
  /** Tiene un caso cerrado como "Usuario NO continúa con el curso". */
  noContinua?: boolean
}

interface StudentWithClass {
  _id: string
  primerNombre: string
  primerApellido: string
  segundoApellido?: string
  email?: string
  celular?: string
  plataforma?: string
  edad?: number
  pais?: string
  hobbies?: string
  foto?: string
  nivel?: string
  step?: string
  classRecord?: ClassRecord
}

interface SessionStudentsTabProps {
  evento: CalendarioEvent
  students: StudentWithClass[]
  selectedStudent: StudentWithClass | null
  onStudentSelect: (student: StudentWithClass | null) => void
  onDataUpdate: () => void
  /** Si false → inputs deshabilitados (fuera de ventana o sesión cerrada). Default true. */
  canMarkAttendance?: boolean
  /** Mensaje a mostrar en el banner cuando `!canMarkAttendance`. */
  attendanceLockedReason?: string | null
}

/**
 * Cómo le fue al alumno en su clase ANTERIOR de este curso.
 *
 * El Guía necesita saber, al abrir a un alumno, si viene de faltar — hoy tenía que
 * salir a buscarlo al historial. Mismo lenguaje que el óvalo del Reporte Académico:
 * verde cumplió, rojo no. Sin clase anterior (su primera sesión) no se muestra
 * nada: un indicador en gris se leería como una falta.
 */
function SesionAnteriorBadge({ rec }: { rec?: ClassRecord }) {
  const fecha = rec?.prevFecha
  if (!fecha) return null
  const asistio = rec?.prevAsistio === true
  const cuando = new Date(fecha).toLocaleDateString('es', {
    day: 'numeric', month: 'short',
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  })
  const detalle = rec?.prevLeccion ? `${rec.prevLeccion} · ${cuando}` : cuando
  return (
    <span
      title={`Clase anterior (${detalle}): ${asistio ? 'asistió' : 'no asistió'}`}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${
        asistio ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                : 'border-red-300 bg-red-50 text-red-700'}`}
    >
      {asistio ? <CheckCircleIcon className="h-4 w-4" /> : <XCircleIcon className="h-4 w-4" />}
      {asistio ? 'Asistió la clase anterior' : 'Faltó la clase anterior'}
      <span className="font-normal opacity-80">· {cuando}</span>
    </span>
  )
}

/** Fecha de una nivelación en la hora de quien la mira (la solicitud, sin hora). */
function fechaNivelacion(iso: string | null | undefined, conHora = false): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  // Hora en 24 h: "08:28 p. m." termina en punto y la frase quedaba con dos.
  return d.toLocaleString('es-CL', conHora
    ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }
    : { day: 'numeric', month: 'short', year: 'numeric' })
}

/**
 * La nivelación sin resolver del usuario, en solo lectura. El guía la ve pero no
 * la cambia: desde que existe la gestiona el Área de Nivelación.
 */
function NivelacionVivaResumen({ viva }: { viva: NivelacionViva }) {
  const meta = ETAPA_NIVELACION_META[viva.etapa]
  const datos = [
    viva.modulo, viva.leccion,
    viva.hora ? `${viva.hora} sugerida` : null,
    viva.duracionMin ? etiquetaDuracionNivelacion(viva.duracionMin) : null,
  ].filter(Boolean).join(' · ')
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-gray-700 space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${meta.clase}`}>
          En {meta.pestana}
        </span>
        <span className="text-xs text-gray-600">{meta.estado}</span>
      </div>
      {datos && <p className="font-medium text-gray-900">{datos}</p>}
      {viva.motivo && <p className="text-xs text-gray-600">Motivo: {viva.motivo}</p>}
      <p className="text-xs text-gray-600">
        {viva.fechaSolicitud ? `Solicitada el ${fechaNivelacion(viva.fechaSolicitud)}.` : 'Solicitada.'}
        {viva.fechaEvento ? ` Agendada para el ${fechaNivelacion(viva.fechaEvento, true)}.` : ''}
      </p>
    </div>
  )
}

/** Fila de criterio: casilla + ícono + texto (estilo ítem del sidebar). */
function CritRow({ Icon, checked, onChange, disabled, label }: {
  Icon: ComponentType<{ className?: string }>
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
  label: string
}) {
  return (
    <label className={`flex items-center gap-3 ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        className="w-5 h-5 text-primary-600 rounded focus:ring-primary-500 disabled:cursor-not-allowed"
      />
      <Icon className="h-5 w-5 text-gray-400 flex-shrink-0" />
      <span className="text-gray-700">{label}</span>
    </label>
  )
}

import AvisoPlazoModal, { esErrorDePlazo } from '@/components/servicio/AvisoPlazoModal'
import { usePermissions } from '@/hooks/usePermissions'

export default function SessionStudentsTab({
  evento,
  students,
  selectedStudent,
  onStudentSelect,
  onDataUpdate,
  canMarkAttendance = true,
  attendanceLockedReason = null,
}: SessionStudentsTabProps) {
  const isLocked = !canMarkAttendance
  // Form states
  const [asistencia, setAsistencia] = useState(false)
  const [participacion, setParticipacion] = useState(false)
  const [noAprobo, setNoAprobo] = useState(false)
  // Ausencia justificada: la falta se explica (motivo obligatorio) pero SIGUE
  // contando como ausencia — no toca la asistencia.
  const [escusa, setEscusa] = useState(false)
  const [justificaescusa, setJustificaescusa] = useState('')
  /** Borrador del motivo mientras el modal está abierto (no pisa lo guardado si se cancela). */
  const [escusaModal, setEscusaModal] = useState<string | null>(null)
  // Criterios de evaluación de la sesión (Hábitos / Desempeño / Actitudes).
  // asistencia = HE_ASISTENCIA, participacion = DA_PARTICIPACION (reusados).
  const [hePuntualidad, setHePuntualidad] = useState(false)
  const [heAsignacion, setHeAsignacion] = useState(false)
  const [daDominio, setDaDominio] = useState(false)
  const [daDesafio, setDaDesafio] = useState(false)
  const [acPermanencia, setAcPermanencia] = useState(false)
  const [acRespeto, setAcRespeto] = useState(false)
  const [acDisposicion, setAcDisposicion] = useState(false) // cámara
  const [acMicrofono, setAcMicrofono] = useState(false)
  const [comentarios, setComentarios] = useState('')
  // Modal de "Reportar caso": ÚNICO origen de un Caso de Atención. El textarea
  // que había aquí se retiró — el reporte alimenta el módulo de Casos y también
  // el informe de Servicio.
  const [reportarCaso, setReportarCaso] = useState(false)
  // La caja "Actividad Propuesta (IA)" se movió al botón "Actividad IA" de la
  // barra de pestañas: ahora es UNA actividad para todo el grupo. El valor ya
  // guardado en el booking se conserva y se reenvía tal cual al guardar, así que
  // ningún texto escrito antes se pierde ni se pisa con vacío.
  const [actividadPropuesta, setActividadPropuesta] = useState('')

  // Nivelación (ACADEMICA.nivelacion / detalleNivelacion) — casilla + dropdown de lecciones.
  // El guía SÓLO SOLICITA: lo de abajo es un borrador que no se envía hasta pulsar
  // «Solicitar nivelación». Una vez pedida no la cambia ni la quita desde aquí.
  /** La nivelación sin resolver del usuario (en Solicitudes, Agrupaciones o
   *  Pendientes). Con ella el bloque se muestra en solo lectura. */
  const [nivelViva, setNivelViva] = useState<NivelacionViva | null>(null)
  /** Modal "ya tiene una sin resolver". */
  const [nivelBloqueo, setNivelBloqueo] = useState<NivelacionViva | null>(null)
  /** Modal de confirmación antes de enviar la solicitud. */
  const [confirmarNivel, setConfirmarNivel] = useState(false)
  /** Aviso al guardar el registro con la casilla marcada y la solicitud sin enviar. */
  const [showNivelSinEnviar, setShowNivelSinEnviar] = useState(false)
  const [nivelacion, setNivelacion] = useState(false)
  const [nivelacionLeccion, setNivelacionLeccion] = useState('')
  /** Módulo elegido para la nivelación. Arranca en el del alumno, pero se puede
   *  cambiar: la nivelación puede ser sobre cualquier punto del curso. */
  const [nivelacionModulo, setNivelacionModulo] = useState('')
  /** Hora y duración SUGERIDAS + motivo. Los tres son obligatorios para dejar
   *  la solicitud; hora y duración no comprometen: las fija el Área de
   *  Nivelación al agrupar. La duración se guarda como texto ('30'|'45'|'60')
   *  porque alimenta un <select>. */
  const [nivelacionHora, setNivelacionHora] = useState('')
  const [nivelacionDuracion, setNivelacionDuracion] = useState('')
  const [nivelacionMotivo, setNivelacionMotivo] = useState('')
  const [lecciones, setLecciones] = useState<Array<{ value: string; label: string; modulo: string }>>([])
  const [moduloActual, setModuloActual] = useState<string | null>(null)
  const [savingNivel, setSavingNivel] = useState(false)
  // Plazo semanal del guía (todo el miércoles): el servidor lo rechaza y aquí se avisa.
  const [avisoPlazo, setAvisoPlazo] = useState<string | null>(null)
  const { userRole } = usePermissions()
  const esAdminSesion = userRole === 'SUPER_ADMIN' || userRole === 'ADMIN'

  // Cierre de nivelación cuando el EVENTO es tipo NIVELACION
  const esNivelacionEvent = (evento?.tipo || evento?.evento) === 'NIVELACION'
  // Curso del evento (en MOSAICO evento.nivel = tipoCurso: YOJI/OKINA/…).
  const cursoUpper = String(evento?.nivel || (evento as any)?.curso || '').trim().toUpperCase()
  // Curso IMPULSA (cualquier salón): oculta la casilla de Nivelación.
  const esImpulsa = cursoUpper === 'IMPULSA'
  // (La "Actividad Propuesta (IA)" ya no vive aquí: se movió al botón
  // "Actividad IA" de la barra de pestañas, para todo el grupo.)
  // La rúbrica completa (Hábitos / Desempeño / Actitudes) volvió al panel: es la
  // que alimenta los criterios del Reporte Académico. "Participó activamente" es
  // `participacion`, la misma casilla que exige el cierre de una nivelación.
  /** Los 8 criterios sólo aplican a quien asistió. */
  const rubricaBloqueada = isLocked || !asistencia
  /** Pone los 8 criterios en un mismo valor. */
  const fijarRubrica = (v: boolean) => {
    setParticipacion(v)
    setHePuntualidad(v); setHeAsignacion(v)
    setDaDominio(v); setDaDesafio(v)
    setAcPermanencia(v); setAcRespeto(v); setAcDisposicion(v); setAcMicrofono(v)
  }
  const limpiarRubrica = () => fijarRubrica(false)
  // Por defecto las 9 casillas vienen MARCADAS (decisión del usuario, 14-oct-2026):
  // el guía sólo desmarca lo que no se cumplió. ⚠ Incluye "Asistió": si el guía
  // guarda sin revisar, el alumno queda presente. Al marcar "Asistió" a mano los
  // 8 criterios también se marcan.
  const [showNivelComentario, setShowNivelComentario] = useState(false)
  const [nivelComentarioText, setNivelComentarioText] = useState('')
  const [showNivelReminder, setShowNivelReminder] = useState(false)
  const [showNivelNoAsistio, setShowNivelNoAsistio] = useState(false)
  // Aviso al guardar sin marcar nada (evento normal).
  const [showEmptyWarn, setShowEmptyWarn] = useState(false)
  /** Resumen de cómo quedó el alumno, mostrado al guardar. */
  const [resumenGuardado, setResumenGuardado] = useState<null | {
    alumno: string; asistio: boolean; cumplidas: string[]; noCumplidas: string[];
    justificada: boolean; motivo: string; comentario: string; nivelacion: boolean; caso: boolean;
  }>(null)
  /** Alumnos para los que se reportó un caso de atención en esta pantalla. */
  const [casosReportados, setCasosReportados] = useState<Set<string>>(new Set())
  const [savingNivelClose, setSavingNivelClose] = useState(false)

  // Cargar lecciones del curso del evento (evento.nivel = tipoCurso en MOSAICO)
  useEffect(() => {
    const curso = evento?.nivel
    if (!curso) { setLecciones([]); return }
    fetch(`/api/postgres/niveles?curso=${encodeURIComponent(curso)}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(d => {
        const opts: Array<{ value: string; label: string; modulo: string }> = []
        ;(d.modulos || []).forEach((m: any) => (m.steps || []).forEach((s: string) => opts.push({ value: s, label: `${m.code} · ${s}`, modulo: m.code })))
        setLecciones(opts)
      })
      .catch(() => setLecciones([]))
  }, [evento?.nivel])

  /** Deja el borrador de la solicitud en blanco, con el módulo del alumno propuesto. */
  const limpiarBorradorNivelacion = (modulo: string | null) => {
    setNivelacion(false); setNivelacionLeccion(''); setNivelacionModulo(modulo || '')
    setNivelacionHora(''); setNivelacionDuracion(''); setNivelacionMotivo('')
  }

  // Cargar estado de nivelación del estudiante seleccionado
  useEffect(() => {
    setNivelBloqueo(null); setConfirmarNivel(false); setShowNivelSinEnviar(false)
    if (!selectedStudent?._id) {
      setNivelViva(null); setModuloActual(null); limpiarBorradorNivelacion(null); return
    }
    fetch(`/api/postgres/students/${selectedStudent._id}/nivelacion`, { cache: 'no-store' })
      .then(r => r.json())
      .then(d => {
        setNivelViva(d.viva || null)
        setModuloActual(d.moduloActual || null)
        // El borrador arranca SIEMPRE en blanco. Antes se precargaba con el
        // detalle guardado, que sigue ahí cuando la nivelación anterior ya se
        // dictó: marcar la casilla volvía a pedir esa misma lección.
        limpiarBorradorNivelacion(d.moduloActual || null)
      })
      .catch(() => {
        setNivelViva(null); setModuloActual(null); limpiarBorradorNivelacion(null)
      })
  }, [selectedStudent?._id])

  /** Los cuatro datos que hacen falta para pedirla (el módulo acota la lección). */
  const nivelacionCompleta = !!(nivelacionLeccion && nivelacionHora && nivelacionDuracion && nivelacionMotivo.trim())

  /**
   * Envía la solicitud. Es el ÚNICO momento en que el panel escribe la
   * nivelación: el guía solicita, y desde ahí la gestiona el Área de Nivelación.
   * Si mientras tanto otro la pidió, el servidor responde 409 y se muestra el
   * aviso con la que encontró.
   */
  const solicitarNivelacion = async () => {
    if (!selectedStudent?._id || !nivelacionCompleta) return
    setSavingNivel(true)
    try {
      const res = await fetch(`/api/postgres/students/${selectedStudent._id}/nivelacion`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nivelacion: true,
          leccion: nivelacionLeccion,
          modulo: nivelacionModulo || null,
          hora: nivelacionHora,
          duracionMin: Number(nivelacionDuracion),
          motivo: nivelacionMotivo.trim(),
        }),
      })
      const r = await res.json().catch(() => ({} as any))
      if (res.status === 409 && r?.detail?.tipo === TIPO_NIVELACION_SIN_RESOLVER) {
        setConfirmarNivel(false)
        setNivelViva(r.detail)
        setNivelBloqueo(r.detail)
        limpiarBorradorNivelacion(moduloActual)
        return
      }
      if (esErrorDePlazo(r)) { setConfirmarNivel(false); setAvisoPlazo(r.error); return }
      if (!res.ok || r?.error) throw new Error(r?.error || 'Error al solicitar la nivelación')
      setConfirmarNivel(false)
      setNivelViva(r.viva || null)
      limpiarBorradorNivelacion(moduloActual)
      toast.success('Nivelación solicitada')
    } catch (e: any) {
      toast.error(e?.message || 'Error al solicitar la nivelación')
    } finally {
      setSavingNivel(false)
    }
  }

  useEffect(() => {
    if (selectedStudent?.classRecord) {
      setAsistencia(selectedStudent.classRecord.asistencia || false)
      setParticipacion(selectedStudent.classRecord.participacion || false)
      setNoAprobo((selectedStudent.classRecord as any).noAprobo || false)
      setEscusa((selectedStudent.classRecord as any).escusa || false)
      setJustificaescusa((selectedStudent.classRecord as any).justificaescusa || '')
      setComentarios(selectedStudent.classRecord.comentarios || '')
      setActividadPropuesta(selectedStudent.classRecord.actividadPropuesta || '')
      const cr = selectedStudent.classRecord as any
      setHePuntualidad(cr.hePuntualidad || false)
      setHeAsignacion(cr.heAsignacion || false)
      setDaDominio(cr.daDominio || false)
      setDaDesafio(cr.daDesafio || false)
      setAcPermanencia(cr.acPermanencia || false)
      setAcRespeto(cr.acRespeto || false)
      setAcDisposicion(cr.acDisposicion || false)
      setAcMicrofono(cr.acMicrofono || false)
      // Sin valores por defecto: asistencia y métricas se muestran tal como están
      // guardadas (sin marcar si el guía aún no las registró).
    } else {
      resetForm()
    }
  }, [selectedStudent])

  const resetForm = () => {
    setAsistencia(false)
    setParticipacion(false)
    setNoAprobo(false)
    setEscusa(false)
    setJustificaescusa('')
    setEscusaModal(null)
    setComentarios('')
    setActividadPropuesta('')
    setHePuntualidad(false)
    setHeAsignacion(false)
    setDaDominio(false)
    setDaDesafio(false)
    setAcPermanencia(false)
    setAcRespeto(false)
    setAcDisposicion(false)
    setAcMicrofono(false)
  }

  // La regla del jump vive en lib/motor-academico. Aqui habia una lista literal
  // [5..45]; la canonica es aritmetica (multiplos de 5).
  const isJumpStep = () => esJumpStep(evento?.nombreEvento)

  const doSaveClassRecord = async (comentarioNivel?: string) => {
    if (!selectedStudent) return
    try {
      // Extraer solo el número del step del nombreEvento
      // Ej: "Step 5 Club - Conversation Practice" → "Step 5"
      const extractStepNumber = (nombreEvento: string): string => {
        const match = nombreEvento.match(/Step\s+(\d+)/i)
        return match ? `Step ${match[1]}` : nombreEvento
      }

      const response = await fetch('/api/postgres/academic-record', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idEstudiante: selectedStudent._id,
          idEvento: evento._id,
          asistencia,
          participacion,
          noAprobo,
          // Si asistió no hay ausencia que justificar: el endpoint lo vuelve a
          // forzar, pero se manda coherente para no depender de eso.
          escusa: !asistencia && escusa,
          justificaescusa: (!asistencia && escusa) ? justificaescusa : '',
          hePuntualidad,
          heAsignacion,
          daDominio,
          daDesafio,
          acPermanencia,
          acRespeto,
          acDisposicion,
          acMicrofono,
          // Guardar desde este panel ES evaluar la rúbrica (las casillas están a
          // la vista). El endpoint la anula si el alumno no asistió.
          rubricaEvaluada: asistencia,
          // `calificacion` NO se envía: se retiró del panel porque MOSAICO no la
          // usa. El endpoint sólo la toca si viene, así que lo ya guardado en
          // bookings antiguos se conserva.
          comentarios,
          // `advisorAnotaciones` NO se envía a propósito: el endpoint recalcula
          // `casoAtencion` a partir de este campo, así que mandarlo vacío
          // cerraría el caso al guardar la evaluación. Ahora lo escribe sólo el
          // flujo de "Reportar caso".
          actividadPropuesta,
          nivel: evento?.tituloONivel,
          step: evento?.nombreEvento ? extractStepNumber(evento.nombreEvento) : evento?.nombreEvento,
          ...(comentarioNivel !== undefined ? { nivelacionComentario: comentarioNivel } : {}),
        })
      })

      if (!response.ok) {
        let msg = 'Error al guardar'
        try { const j = await response.json(); msg = j.error || j.message || msg } catch {}
        throw new Error(msg)
      }

      const data = await response.json()
      if (data.success) {
        const metricas: Array<[string, boolean]> = [
          ['Participó activamente', participacion], ['Llegó puntual', hePuntualidad],
          ['Cumplió la asignación anterior', heAsignacion], ['Demostró dominio', daDominio],
          ['Completó el Desafío Mosaico', daDesafio], ['Permaneció activo', acPermanencia],
          ['Respetó turnos', acRespeto], ['Cámara', acDisposicion], ['Micrófono', acMicrofono],
        ]
        setResumenGuardado({
          alumno: `${selectedStudent.primerNombre || ''} ${selectedStudent.primerApellido || ''}`.trim(),
          asistio: asistencia,
          cumplidas: asistencia ? metricas.filter(m => m[1]).map(m => m[0]) : [],
          noCumplidas: asistencia ? metricas.filter(m => !m[1]).map(m => m[0]) : [],
          justificada: !asistencia && escusa,
          motivo: justificaescusa,
          comentario: comentarios.trim(),
          nivelacion: nivelacion || !!nivelViva,
          caso: casosReportados.has(selectedStudent._id),
        })
        onDataUpdate()
      } else {
        throw new Error(data.error)
      }
    } catch (err: any) {
      console.error('Error saving class record:', err)
      alert(err?.message || 'Error al guardar los datos')
    }
  }

  const handleSaveClassRecord = async (opts: { sinNivelacion?: boolean } = {}) => {
    if (!selectedStudent) return
    // La nivelación ya no se guarda sola al llenar los datos: se envía con su
    // propio botón. Si el guía marcó la casilla y va a guardar el registro sin
    // haberla solicitado, se le avisa — si no, creería que quedó pedida.
    if (!opts.sinNivelacion && !esNivelacionEvent && !esImpulsa && nivelacion && !nivelViva) {
      setShowNivelSinEnviar(true)
      return
    }
    // Evento tipo NIVELACION: el guardado CIERRA la nivelación.
    //  - Asistió Y Participó → modal de comentario obligatorio → REALIZADA.
    //  - Ninguna → no asistió (guarda directo; backend limpia detalle y baja conteo).
    //  - Solo una → recordatorio (requiere ambas).
    if (esNivelacionEvent) {
      if (asistencia && participacion) {
        setNivelComentarioText('')
        setShowNivelComentario(true)
        return
      }
      // No marcar nada CIERRA la nivelación como NO ASISTIÓ y le baja el conteo
      // al alumno. En una sesión normal ese mismo camino saca el aviso "No
      // marcaste nada"; aquí cerraba en silencio, así que un guía que abriera la
      // ficha y guardara sin querer daba la nivelación por perdida.
      if (!asistencia && !participacion) {
        setShowNivelNoAsistio(true)
        return
      }
      setShowNivelReminder(true)
      return
    }
    // Evento normal: si no se marcó NADA, avisar antes de guardar.
    // Marcar la falta como justificada TAMBIÉN es haber registrado algo: sin
    // contarlo aquí, el guía que sólo justifica una ausencia recibiría el aviso
    // de "no marcaste nada".
    const vacio = !asistencia && !participacion && !noAprobo && !escusa
      && !hePuntualidad && !heAsignacion && !daDominio && !daDesafio
      && !acPermanencia && !acRespeto && !acDisposicion && !acMicrofono
      && !comentarios.trim()
      && !actividadPropuesta.trim()
    // Si el alumno ya tenía asistencia marcada y el guía la desmarcó, guardar "vacío"
    // ES la corrección (marcó por error): no se le avisa, se guarda como ausente.
    const rec = selectedStudent.classRecord
    const teniaMarcas = !!(rec?.asistencia || rec?.participacion || rec?.escusa || rec?.hePuntualidad
      || rec?.heAsignacion || rec?.daDominio || rec?.daDesafio || rec?.acPermanencia
      || rec?.acRespeto || rec?.acDisposicion || rec?.acMicrofono)
    if (vacio && !teniaMarcas) { setShowEmptyWarn(true); return }
    await doSaveClassRecord()
  }

  const confirmNivelComentario = async () => {
    const c = nivelComentarioText.trim()
    if (!c) return
    setSavingNivelClose(true)
    try {
      await doSaveClassRecord(c)
      setShowNivelComentario(false)
    } finally {
      setSavingNivelClose(false)
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {avisoPlazo && <AvisoPlazoModal mensaje={avisoPlazo} onClose={() => setAvisoPlazo(null)} />}
      {/* Lista de estudiantes */}
      <div className="lg:col-span-1">
        <div className="bg-white rounded-lg shadow-sm">
          <div className="p-4 border-b border-gray-200 bg-gray-50">
            <h2 className="font-semibold text-gray-900">Estudiantes Inscritos</h2>
            <p className="text-sm text-gray-600 mt-1">
              {students.length} / {evento.limiteUsuarios} estudiantes
            </p>
          </div>
          <div className="divide-y divide-gray-200 max-h-[600px] overflow-y-auto">
            {students.length === 0 ? (
              <div className="p-8 text-center text-gray-500">
                <UserGroupIcon className="h-12 w-12 mx-auto mb-3 text-gray-400" />
                <p>No hay estudiantes inscritos</p>
              </div>
            ) : (
              students.map((student) => (
                <button
                  key={student._id}
                  onClick={() => onStudentSelect(student)}
                  className={`w-full text-left p-4 hover:bg-gray-50 transition-colors ${
                    selectedStudent?._id === student._id ? 'bg-primary-50 border-l-4 border-primary-500' : ''
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex-1">
                        <p className="font-medium text-gray-900">
                          {student.primerNombre} {student.primerApellido}
                        </p>
                        <p className="text-sm text-gray-600">{student.plataforma || '-'}</p>
                        {student.classRecord?.noContinua && (
                          <span className="inline-block mt-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-yellow-100 text-yellow-800 border border-yellow-300"
                            title="Se cerró un caso de atención indicando que el alumno no continúa con el curso.">
                            No reportar asistencia
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {student.classRecord?.asistencia && (
                          <CheckCircleIcon className="h-5 w-5 text-green-600" title="Asistió" />
                        )}
                      </div>
                    </div>

                    {/* Tags de edad y país */}
                    <div className="flex gap-2">
                      {student.edad && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-purple-100 text-purple-800">
                          {student.edad} años
                        </span>
                      )}
                      {student.pais && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-emerald-100 text-emerald-800">
                          {student.pais}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Panel de calificación */}
      <div className="lg:col-span-2 space-y-6">
        {/* Banner global: fuera de ventana o sesión cerrada → todo read-only */}
        {isLocked && attendanceLockedReason && (
          <div className="bg-amber-50 border-l-4 border-amber-500 rounded-r-lg p-4 flex items-start gap-3">
            <ExclamationTriangleIcon className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
            <p className="text-sm text-amber-900">{attendanceLockedReason}</p>
          </div>
        )}

        {!selectedStudent ? (
          <div className="bg-white rounded-lg shadow-sm p-8 text-center">
            <UserGroupIcon className="h-12 w-12 text-gray-400 mx-auto mb-4" />
            <p className="text-gray-600">Selecciona un estudiante de la lista para calificar</p>
          </div>
        ) : (
          <>
            {/* Información del estudiante */}
            <div className="bg-white rounded-lg shadow-sm p-6">
              <div className="flex flex-wrap items-center gap-3 mb-4">
                <h2 className="text-xl font-semibold text-gray-900">
                  {selectedStudent.primerNombre} {selectedStudent.primerApellido}
                </h2>
                <SesionAnteriorBadge rec={selectedStudent.classRecord} />
                <button
                  type="button"
                  onClick={() => handleSaveClassRecord()}
                  disabled={isLocked}
                  className="ml-auto px-5 py-2 bg-primary-600 text-white rounded-lg hover:bg-primary-700 transition-colors text-sm font-medium disabled:bg-gray-300 disabled:cursor-not-allowed disabled:hover:bg-gray-300"
                >
                  {isLocked ? 'Edición bloqueada' : 'Guardar registro Usuario'}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <span className="text-gray-600">Plataforma:</span>
                  <span className="ml-2 font-medium">{selectedStudent.plataforma || '-'}</span>
                </div>
                <div>
                  <span className="text-gray-600">Email:</span>
                  <span className="ml-2 font-medium">{selectedStudent.email || '-'}</span>
                </div>
                {selectedStudent.hobbies && (
                  <div className="col-span-2">
                    <span className="text-gray-600">Hobbies:</span>
                    <span className="ml-2 font-medium">{selectedStudent.hobbies}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Asistencia y Participación */}
            <div>
              <div className="bg-white rounded-lg shadow-sm p-6">
                <h3 className="font-semibold text-gray-900 mb-4">Evaluación de la Sesión</h3>
                <div className="space-y-5">
                  {/* Rúbrica: alimenta los criterios del Reporte Académico. Los 8
                      criterios se habilitan al marcar "Asistió" (no aplican a un
                      ausente) y se limpian si se desmarca. */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-5">
                    <div>
                      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Hábitos</p>
                      <div className="space-y-3">
                        <CritRow
                          Icon={CheckCircleIcon}
                          checked={asistencia}
                          onChange={(v) => {
                            setAsistencia(v)
                            // Si asistió no hay ausencia que justificar: se limpia la marca
                            // y su motivo para no dejar un dato que se contradice.
                            if (v) { setEscusa(false); setJustificaescusa(''); setEscusaModal(null); fijarRubrica(true) }
                            else limpiarRubrica()
                          }}
                          disabled={isLocked}
                          label="Asistió a la clase"
                        />
                        <CritRow Icon={ClockIcon} checked={hePuntualidad} onChange={setHePuntualidad} disabled={rubricaBloqueada} label="Llegó puntual" />
                        <CritRow Icon={ClipboardDocumentCheckIcon} checked={heAsignacion} onChange={setHeAsignacion} disabled={rubricaBloqueada} label="Cumplió la asignación anterior" />
                      </div>
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Desempeño</p>
                      <div className="space-y-3">
                        <CritRow Icon={AcademicCapIcon} checked={daDominio} onChange={setDaDominio} disabled={rubricaBloqueada} label="Demostró dominio del tema" />
                        <CritRow Icon={HandRaisedIcon} checked={participacion} onChange={setParticipacion} disabled={rubricaBloqueada} label="Participó activamente" />
                        <CritRow Icon={TrophyIcon} checked={daDesafio} onChange={setDaDesafio} disabled={rubricaBloqueada} label="Completó el Desafío Mosaico" />
                      </div>
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Actitudes</p>
                      <div className="space-y-3">
                        <CritRow Icon={BoltIcon} checked={acPermanencia} onChange={setAcPermanencia} disabled={rubricaBloqueada} label="Permaneció activo toda la sesión" />
                        <CritRow Icon={UserGroupIcon} checked={acRespeto} onChange={setAcRespeto} disabled={rubricaBloqueada} label="Respetó turnos y a sus compañeros" />
                        <CritRow Icon={VideoCameraIcon} checked={acDisposicion} onChange={setAcDisposicion} disabled={rubricaBloqueada} label="Uso adecuado de cámara" />
                        <CritRow Icon={MicrophoneIcon} checked={acMicrofono} onChange={setAcMicrofono} disabled={rubricaBloqueada} label="Uso adecuado de micrófono" />
                      </div>
                    </div>
                  </div>
                  {!asistencia && !isLocked && (
                    <p className="-mt-2 text-xs text-gray-400">Marca «Asistió a la clase» para evaluar los demás criterios.</p>
                  )}
                  {/* Falta justificada — la ausencia se explica, pero SIGUE
                      contando como ausencia (no toca la asistencia). El motivo
                      se pide en un modal: sin justificación la marca no dice
                      nada, así que no se puede dejar vacía. */}
                  <div className="space-y-2 pt-4 border-t border-gray-100">
                    <CritRow
                      Icon={DocumentTextIcon}
                      checked={escusa}
                      onChange={(v) => {
                        if (v) {
                          // Se abre el modal; la marca se pone al confirmar el motivo.
                          setEscusaModal(justificaescusa || '')
                        } else {
                          setEscusa(false); setJustificaescusa('')
                        }
                      }}
                      disabled={isLocked || asistencia}
                      label="Falta justificada"
                    />
                    {escusa && (
                      <div className="ml-8 flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2">
                        <p className="flex-1 text-sm text-sky-900 whitespace-pre-wrap break-words">{justificaescusa}</p>
                        <button
                          type="button"
                          onClick={() => setEscusaModal(justificaescusa)}
                          disabled={isLocked}
                          className="shrink-0 text-xs font-medium text-sky-700 hover:text-sky-900 disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          Editar motivo
                        </button>
                      </div>
                    )}
                    {asistencia && !escusa && (
                      <p className="ml-8 text-xs text-gray-400">Sólo aplica si el usuario no asistió.</p>
                    )}
                  </div>

                  {/* Nivelación — casilla + dropdown de lecciones del curso.
                      Se OCULTA cuando el evento es tipo NIVELACION (el evento ya
                      es la nivelación; marcar asistencia la cierra) o cuando el
                      curso es IMPULSA (no usa nivelación). */}
                  {!esNivelacionEvent && !esImpulsa && (
                  <div>
                    <label className="flex items-center gap-3 cursor-pointer">
                      <input
                        type="checkbox"
                        // Con una nivelación sin resolver la casilla se ve marcada
                        // y no cambia: tocarla abre el aviso, no pide otra.
                        checked={nivelViva ? true : nivelacion}
                        onChange={(e) => {
                          if (nivelViva) { setNivelBloqueo(nivelViva); return }
                          const c = e.target.checked
                          // Plazo del guía: todo el miércoles → se reabre el sábado (admins exentos).
                          if (c && !solicitudAbierta() && !esAdminSesion) { setAvisoPlazo(MENSAJE_SOLICITUD_CERRADA); return }
                          if (c) setNivelacion(true)
                          else limpiarBorradorNivelacion(moduloActual)
                        }}
                        className="w-5 h-5 text-amber-600 rounded focus:ring-amber-500"
                      />
                      <span className="text-gray-700 font-medium">Nivelación</span>
                      {savingNivel && <span className="text-xs text-gray-400">enviando…</span>}
                    </label>
                    {nivelViva && (
                      <div className="mt-2 ml-8 w-[calc(100%-2rem)] space-y-1">
                        <NivelacionVivaResumen viva={nivelViva} />
                        <p className="text-xs text-gray-500">
                          No se puede solicitar otra hasta que esta se resuelva. La gestiona el Área de Nivelación.
                        </p>
                      </div>
                    )}
                    {!nivelViva && (() => {
                      // Módulo y lección se eligen APARTE: la nivelación puede ser
                      // sobre cualquier punto del curso, no sólo sobre el módulo en
                      // que va el alumno (arrastra algo de un módulo anterior). El
                      // módulo llega preseleccionado en el suyo, que es el caso
                      // habitual, y las lecciones se acotan al módulo elegido.
                      const modulos: string[] = []
                      for (const l of lecciones) if (!modulos.includes(l.modulo)) modulos.push(l.modulo)
                      const leccionesModulo = nivelacionModulo
                        ? lecciones.filter(l => l.modulo === nivelacionModulo)
                        : []
                      return (
                        <div className="mt-2 ml-8 w-[calc(100%-2rem)] grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <select
                            value={nivelacionModulo}
                            onChange={(e) => {
                              setNivelacionModulo(e.target.value)
                              // Al cambiar de módulo la lección deja de pertenecerle:
                              // se limpia, para que lo que se pida no contradiga al
                              // módulo elegido.
                              setNivelacionLeccion('')
                            }}
                            disabled={!nivelacion || !modulos.length}
                            className="px-3 py-2 border border-gray-300 rounded-lg text-sm disabled:bg-gray-100 disabled:cursor-not-allowed"
                          >
                            <option value="">— Módulo —</option>
                            {modulos.map(m => (
                              <option key={m} value={m}>{m}{m === moduloActual ? ' (actual)' : ''}</option>
                            ))}
                          </select>
                          <select
                            value={nivelacionLeccion}
                            onChange={(e) => setNivelacionLeccion(e.target.value)}
                            disabled={!nivelacion || !leccionesModulo.length}
                            className="px-3 py-2 border border-gray-300 rounded-lg text-sm disabled:bg-gray-100 disabled:cursor-not-allowed"
                          >
                            <option value="">{nivelacionModulo ? '— Lección —' : '— Elige módulo primero —'}</option>
                            {leccionesModulo.map(l => <option key={l.value} value={l.value}>{l.value}</option>)}
                          </select>
                          {/* Hora SUGERIDA: catálogo cerrado (17:00–20:30 cada media
                              hora) para que Servicio pueda agrupar por ella; escrita
                              a mano cada guía la pondría a su manera. */}
                          <select
                            value={nivelacionHora}
                            onChange={(e) => setNivelacionHora(e.target.value)}
                            disabled={!nivelacion}
                            aria-label="Hora sugerida"
                            className="px-3 py-2 border border-gray-300 rounded-lg text-sm disabled:bg-gray-100 disabled:cursor-not-allowed"
                          >
                            <option value="">— Hora sugerida —</option>
                            {HORAS_NIVELACION.map(h => <option key={h} value={h}>{h}</option>)}
                          </select>
                          {/* Duración SUGERIDA: de 30 min a 1 hora. Igual que la hora,
                              es lo que el guía estima; el Área de Nivelación decide
                              cuánto dura de verdad al agrupar. */}
                          <select
                            value={nivelacionDuracion}
                            onChange={(e) => setNivelacionDuracion(e.target.value)}
                            disabled={!nivelacion}
                            aria-label="Duración sugerida"
                            className="px-3 py-2 border border-gray-300 rounded-lg text-sm disabled:bg-gray-100 disabled:cursor-not-allowed"
                          >
                            <option value="">— Duración sugerida —</option>
                            {DURACIONES_NIVELACION.map(d => <option key={d} value={String(d)}>{etiquetaDuracionNivelacion(d)}</option>)}
                          </select>
                          <input
                            type="text"
                            value={nivelacionMotivo}
                            onChange={(e) => setNivelacionMotivo(e.target.value)}
                            disabled={!nivelacion}
                            maxLength={300}
                            placeholder="Motivo de la nivelación"
                            className="sm:col-span-2 px-3 py-2 border border-gray-300 rounded-lg text-sm disabled:bg-gray-100 disabled:cursor-not-allowed"
                          />
                          {nivelacion && !nivelacionCompleta && (
                            <p className="sm:col-span-2 text-xs text-amber-700">
                              Falta {[
                                !nivelacionLeccion ? 'la lección' : null,
                                !nivelacionHora ? 'la hora sugerida' : null,
                                !nivelacionDuracion ? 'la duración sugerida' : null,
                                !nivelacionMotivo.trim() ? 'el motivo' : null,
                              ].filter(Boolean).join(', ')} — completa los cuatro datos para poder solicitarla.
                            </p>
                          )}
                          {nivelacion && (
                            <p className="sm:col-span-2 text-xs text-gray-500">{NOTA_NIVELACION_SUGERIDA}</p>
                          )}
                          {/* La solicitud NO se envía sola: va con este botón y una
                              confirmación, porque el guía no puede corregirla después. */}
                          {nivelacion && (
                            <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
                              <button
                                type="button"
                                onClick={() => setConfirmarNivel(true)}
                                disabled={!nivelacionCompleta || savingNivel}
                                className="px-4 py-2 rounded-lg bg-amber-600 text-white text-sm font-semibold hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                Solicitar nivelación
                              </button>
                              <span className="text-xs text-amber-700">Todavía no está solicitada.</span>
                            </div>
                          )}
                        </div>
                      )
                    })()}
                  </div>
                  )}
                  {isJumpStep() && (
                    <label className={`flex items-center gap-3 ${isLocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
                      <input
                        type="checkbox"
                        checked={noAprobo}
                        onChange={(e) => setNoAprobo(e.target.checked)}
                        disabled={isLocked}
                        className="w-5 h-5 text-red-600 rounded focus:ring-red-500 disabled:cursor-not-allowed"
                      />
                      <span className="text-red-700 font-medium">No aprobó (Jump Step)</span>
                    </label>
                  )}
                </div>
              </div>
            </div>

            {/* Comentarios para el usuario */}
            <div className="bg-white rounded-lg shadow-sm p-6">
              <h3 className="font-semibold text-gray-900 mb-4 flex items-center gap-2">
                <ChatBubbleLeftRightIcon className="h-5 w-5" />
                Comentarios para el Usuario
              </h3>
              <textarea
                value={comentarios}
                onChange={(e) => setComentarios(e.target.value)}
                disabled={isLocked}
                rows={4}
                placeholder="Escribe comentarios que verá el estudiante..."
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-primary-500 focus:border-transparent resize-none disabled:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>

            {/* Casos de Atención */}
            <div className="bg-white rounded-lg shadow-sm p-6">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h3 className="font-semibold text-gray-900 flex items-center gap-2">
                  <DocumentTextIcon className="h-5 w-5" />
                  Casos de Atención
                </h3>
                {/* ÚNICO origen de un caso. El textarea que había aquí se
                    retiró: eran dos formas de reportar lo mismo, y además el
                    caso se cerraba solo si el guía borraba el texto y volvía a
                    guardar. Ahora el reporte alimenta el módulo de Casos y
                    también el informe de Servicio. */}
                <button
                  type="button"
                  onClick={() => setReportarCaso(true)}
                  disabled={isLocked || !selectedStudent?._id}
                  title="Reportar una situación de este estudiante"
                  className="px-3 py-1.5 rounded-lg bg-primary-600 text-white text-xs font-medium hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Reportar caso
                </button>
              </div>
              <p className="text-sm text-gray-500">
                Usa <span className="font-medium text-gray-700">Reportar caso</span> para dejar constancia de una
                situación del estudiante. El reporte no se puede editar ni borrar; queda en su ficha y en el
                módulo de Casos de Atención.
              </p>
            </div>

          </>
        )}
      </div>

      {/* Modal: motivo de la falta justificada. El motivo es OBLIGATORIO —
          una falta marcada como justificada sin decir por qué no informa nada
          a quien después revise la asistencia. */}
      {escusaModal !== null && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black bg-opacity-60">
          <div className="bg-white rounded-lg max-w-md w-full p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">Motivo de la ausencia</h3>
            <p className="text-sm text-gray-600 mb-3">
              La falta queda justificada, pero <strong>sigue contando como ausencia</strong>.
              Escribe el motivo. <span className="text-red-600 font-medium">Obligatorio.</span>
            </p>
            <textarea
              value={escusaModal}
              onChange={(e) => setEscusaModal(e.target.value)}
              rows={4}
              autoFocus
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm"
              placeholder="Ej: cita médica; el apoderado avisó por WhatsApp…"
            />
            <div className="flex justify-end gap-2 mt-4">
              <button type="button" onClick={() => setEscusaModal(null)}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded hover:bg-gray-50">
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => { setJustificaescusa(escusaModal.trim()); setEscusa(true); setEscusaModal(null) }}
                disabled={!escusaModal.trim()}
                className="px-4 py-2 text-sm font-semibold text-white bg-primary-600 rounded hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed">
                Guardar motivo
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: el usuario ya tiene una nivelación sin resolver. Sale al tocar la
          casilla y también si el servidor rechaza la solicitud (otro la pidió
          mientras el guía llenaba la suya). */}
      {nivelBloqueo && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black bg-opacity-60">
          <div className="bg-white rounded-lg max-w-md w-full p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-gray-900 mb-2 flex items-center gap-2">
              <ExclamationTriangleIcon className="h-6 w-6 text-amber-500" />
              No se puede solicitar la nivelación
            </h3>
            <p className="text-sm text-gray-700 mb-3">
              <strong>
                {nivelBloqueo.nombre
                  || `${selectedStudent?.primerNombre || ''} ${selectedStudent?.primerApellido || ''}`.trim()
                  || 'El usuario'}
              </strong>{' '}
              ya tiene una nivelación <strong>sin resolver</strong>. No se puede generar otra hasta que esa se
              dicte, se cancele o se cierre.
            </p>
            <NivelacionVivaResumen viva={nivelBloqueo} />
            <p className="text-xs text-gray-500 mt-3">
              La gestiona el Área de Nivelación. Si hay que cambiarla o quitarla, consulta con ellos.
            </p>
            <div className="flex justify-end mt-4">
              <button type="button" onClick={() => setNivelBloqueo(null)}
                className="px-4 py-2 text-sm font-semibold text-white bg-primary-600 rounded hover:bg-primary-700">
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: confirmar la solicitud. Se pide confirmación porque el guía no
          puede cambiarla ni quitarla después. */}
      {confirmarNivel && selectedStudent && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black bg-opacity-60">
          <div className="bg-white rounded-lg max-w-md w-full p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">Solicitar nivelación</h3>
            <p className="text-sm text-gray-700 mb-3">
              Vas a solicitar una nivelación para{' '}
              <strong>{`${selectedStudent.primerNombre || ''} ${selectedStudent.primerApellido || ''}`.trim()}</strong>:
            </p>
            <dl className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm grid grid-cols-[auto,1fr] gap-x-3 gap-y-1">
              <dt className="text-gray-500">Módulo</dt><dd className="text-gray-900">{nivelacionModulo || '—'}</dd>
              <dt className="text-gray-500">Lección</dt><dd className="text-gray-900">{nivelacionLeccion}</dd>
              <dt className="text-gray-500">Hora sugerida</dt><dd className="text-gray-900">{nivelacionHora}</dd>
              <dt className="text-gray-500">Duración sugerida</dt>
              <dd className="text-gray-900">{etiquetaDuracionNivelacion(Number(nivelacionDuracion))}</dd>
              <dt className="text-gray-500">Motivo</dt><dd className="text-gray-900 break-words">{nivelacionMotivo.trim()}</dd>
            </dl>
            <p className="text-xs text-amber-700 mt-3">
              Una vez solicitada no podrás cambiarla ni quitarla desde aquí: la gestiona el Área de Nivelación.
            </p>
            <div className="flex justify-end gap-2 mt-4">
              <button type="button" onClick={() => setConfirmarNivel(false)} disabled={savingNivel}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-50">
                Volver
              </button>
              <button type="button" onClick={solicitarNivelacion} disabled={savingNivel || !nivelacionCompleta}
                className="px-4 py-2 text-sm font-semibold text-white bg-amber-600 rounded hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed">
                {savingNivel ? 'Enviando…' : 'Solicitar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Aviso: va a guardar el registro con la casilla de Nivelación marcada y
          la solicitud sin enviar. */}
      {showNivelSinEnviar && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black bg-opacity-60">
          <div className="bg-white rounded-lg max-w-md w-full p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-gray-900 mb-2 flex items-center gap-2">⚠️ Nivelación sin solicitar</h3>
            <p className="text-sm text-gray-700 mb-4">
              Marcaste <strong>Nivelación</strong> pero todavía no la has solicitado. Guardar el registro
              <strong> no la envía</strong>: se solicita con el botón <strong>Solicitar nivelación</strong>.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowNivelSinEnviar(false)}
                className="px-4 py-2 text-sm font-semibold text-white bg-primary-600 rounded hover:bg-primary-700">
                Volver a solicitarla
              </button>
              <button type="button"
                onClick={() => {
                  setShowNivelSinEnviar(false)
                  limpiarBorradorNivelacion(moduloActual)
                  handleSaveClassRecord({ sinNivelacion: true })
                }}
                className="px-4 py-2 text-sm font-semibold text-gray-700 bg-gray-100 rounded hover:bg-gray-200">
                Guardar sin nivelación
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: comentario OBLIGATORIO al cerrar una nivelación (asistió + participó) */}
      {showNivelComentario && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black bg-opacity-60">
          <div className="bg-white rounded-lg max-w-md w-full p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">Comentario de la nivelación</h3>
            <p className="text-sm text-gray-600 mb-3">
              El estudiante asistió y participó. Registra un comentario sobre la nivelación
              (se guarda en el historial). <span className="text-red-600 font-medium">Obligatorio.</span>
            </p>
            <textarea
              value={nivelComentarioText}
              onChange={(e) => setNivelComentarioText(e.target.value)}
              rows={4}
              autoFocus
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm"
              placeholder="Ej: reforzó suma con soroban; avanzó bien en…"
            />
            <div className="flex justify-end gap-2 mt-4">
              <button type="button" onClick={() => setShowNivelComentario(false)}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded hover:bg-gray-50">
                Cancelar
              </button>
              <button type="button" onClick={confirmNivelComentario}
                disabled={!nivelComentarioText.trim() || savingNivelClose}
                className="px-4 py-2 text-sm font-semibold text-white bg-primary-600 rounded hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed">
                {savingNivelClose ? 'Guardando…' : 'Guardar nivelación'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmación: cerrar la nivelación como NO ASISTIÓ */}
      {showNivelNoAsistio && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black bg-opacity-60">
          <div className="bg-white rounded-lg max-w-md w-full p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-gray-900 mb-2 flex items-center gap-2">⚠️ No marcaste nada</h3>
            <p className="text-sm text-gray-700 mb-4">
              No marcaste <strong>Asistió</strong> ni <strong>Participó</strong>. Si continúas, la
              nivelación se cerrará como <strong>NO ASISTIÓ</strong>: pasará al histórico y el
              estudiante tendrá que solicitarla de nuevo.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowNivelNoAsistio(false)}
                className="px-4 py-2 text-sm font-semibold text-gray-700 bg-gray-100 rounded hover:bg-gray-200">
                Cancelar (volver a marcar)
              </button>
              <button type="button"
                onClick={async () => { setShowNivelNoAsistio(false); await doSaveClassRecord() }}
                className="px-4 py-2 text-sm font-semibold text-white bg-red-600 rounded hover:bg-red-700">
                Cerrar como NO ASISTIÓ
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: recordatorio de que la nivelación requiere marcar AMBAS opciones */}
      {showNivelReminder && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black bg-opacity-60">
          <div className="bg-white rounded-lg max-w-md w-full p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-gray-900 mb-2 flex items-center gap-2">⚠️ Asistencia incompleta</h3>
            <p className="text-sm text-gray-700 mb-4">
              La asistencia de la Nivelación requiere marcar <strong>ambas</strong> opciones:
              <strong> Asistió a la clase</strong> y <strong>Participó activamente</strong>.
              Si el estudiante no asistió, deja las dos sin marcar.
            </p>
            <div className="flex justify-end">
              <button type="button" onClick={() => setShowNivelReminder(false)}
                className="px-4 py-2 text-sm font-semibold text-white bg-primary-600 rounded hover:bg-primary-700">
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Aviso: guardar sin marcar nada */}
      {resumenGuardado && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black bg-opacity-60">
          <div className="bg-white rounded-lg max-w-md w-full p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-gray-900 mb-1">✅ Registro guardado</h3>
            <p className="text-sm text-gray-600 mb-4">{resumenGuardado.alumno}</p>
            <div className="space-y-3 text-sm">
              {resumenGuardado.asistio ? (
                <>
                  <p><span className="font-semibold text-green-700">Asistió.</span></p>
                  <div>
                    <p className="font-medium text-gray-700">Métricas cumplidas ({resumenGuardado.cumplidas.length})</p>
                    <p className="text-gray-600">{resumenGuardado.cumplidas.join(', ') || 'Ninguna'}</p>
                  </div>
                  {resumenGuardado.noCumplidas.length > 0 && (
                    <div>
                      <p className="font-medium text-gray-700">No cumplidas ({resumenGuardado.noCumplidas.length})</p>
                      <p className="text-amber-700">{resumenGuardado.noCumplidas.join(', ')}</p>
                    </div>
                  )}
                </>
              ) : (
                <div>
                  <p><span className="font-semibold text-red-700">No asistió.</span></p>
                  {resumenGuardado.justificada ? (
                    <p className="text-gray-700">Falta <b>justificada</b>{resumenGuardado.motivo ? `: ${resumenGuardado.motivo}` : ''}. No cuenta como inasistencia.</p>
                  ) : (
                    <p className="text-gray-700">Falta <b>sin justificar</b>.</p>
                  )}
                </div>
              )}
              <p className="text-gray-700">Nivelación: <b>{resumenGuardado.nivelacion ? 'Requiere / solicitada' : 'No requiere'}</b></p>
              <p className="text-gray-700">Caso de atención: <b>{resumenGuardado.caso ? 'Reportado' : 'No reportado'}</b></p>
              <div>
                <p className="font-medium text-gray-700">Comentario</p>
                <p className="text-gray-600 whitespace-pre-wrap">{resumenGuardado.comentario || 'Sin comentario'}</p>
              </div>
            </div>
            <div className="flex justify-end mt-5">
              <button type="button" onClick={() => setResumenGuardado(null)}
                className="px-4 py-2 text-sm font-semibold text-white bg-primary-600 rounded hover:bg-primary-700">
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}

      {showEmptyWarn && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black bg-opacity-60">
          <div className="bg-white rounded-lg max-w-md w-full p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-gray-900 mb-2 flex items-center gap-2">⚠️ No marcaste nada</h3>
            <p className="text-sm text-gray-700 mb-5">
              No marcaste asistencia ni ninguna evaluación para este estudiante.
              ¿Deseas volver para marcarla, o salir a la lista de estudiantes sin guardar?
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowEmptyWarn(false)}
                className="px-4 py-2 text-sm font-semibold text-gray-700 bg-gray-100 rounded hover:bg-gray-200">
                Cancelar (volver a marcar)
              </button>
              <button type="button"
                onClick={() => { setShowEmptyWarn(false); onStudentSelect(null) }}
                className="px-4 py-2 text-sm font-semibold text-white bg-primary-600 rounded hover:bg-primary-700">
                Aceptar (volver a estudiantes)
              </button>
            </div>
          </div>
        </div>
      )}

      {reportarCaso && selectedStudent && (
        <ReportarCasoModal
          academicaId={selectedStudent._id}
          alumno={`${selectedStudent.primerNombre || ''} ${selectedStudent.primerApellido || ''}`.trim()}
          eventoId={evento?._id}
          bookingId={selectedStudent.classRecord?._id ?? null}
          sesionLabel={evento?.dia
            ? `Sesión del ${new Date(evento.dia).toLocaleDateString('es-CL', { day: '2-digit', month: 'short' })}${evento?.step ? ` · ${evento.step}` : ''}`
            : undefined}
          onClose={() => setReportarCaso(false)}
          onEnviado={(r) => { setCasosReportados(prev => new Set(prev).add(selectedStudent._id)); toast.success(
            r.abrioCaso ? `Reporte enviado. Se abrió el caso ${r.codigo}.` : `Reporte agregado al caso ${r.codigo}.`
          ) }}
        />
      )}
    </div>
  )
}
