'use client'

import { useState, useEffect } from 'react'
import { format } from 'date-fns'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { MAX_CURSOS_COMPARTIDOS, claveCursoCompartido, extractClubPrefix } from '@/lib/evento-compartido'
import { extractStepNumber } from '@/lib/motor-academico'
import { TIPOS_TALLER } from '@/lib/tipos-sesion'
import { campaniaIncluye } from '@/lib/alcance-evento'

interface CalendarEvent {
  _id: string
  dia: Date
  evento?: 'SESSION' | 'CLUB' | 'WELCOME' | 'NIVELACION' | 'OLIMPIADA' | 'RECUPERACION' | 'GRADUACION'
  tipo?: string
  tituloONivel: string
  nombreEvento?: string
  nivel?: string
  step?: string
  advisor: string
  observaciones?: string
  limiteUsuarios: number
  linkZoom?: string
}

interface Advisor {
  _id: string
  primerNombre: string
  primerApellido: string
  zoom?: string
}

interface Nivel {
  _id: string
  code: string
  steps: string[]
  clubs: string[]
  orden?: number | null
}

interface StepOption {
  value: string
  label: string
}

interface ClubOption {
  value: string
  label: string
}

interface EventModalProps {
  isOpen: boolean
  editingEvent: CalendarEvent | null
  advisors: Advisor[]
  selectedDate?: Date | null
  onSave: (eventData: any) => void
  onClose: () => void
}

export default function EventModal({
  isOpen,
  editingEvent,
  advisors,
  selectedDate,
  onSave,
  onClose
}: EventModalProps) {
  const [formData, setFormData] = useState({
    fecha: '',
    hora: '',
    evento: 'SESSION' as 'SESSION' | 'CLUB' | 'WELCOME' | 'NIVELACION' | 'OLIMPIADA' | 'RECUPERACION' | 'GRADUACION',
    tituloONivel: '',   // = Módulo (código de NIVELES) o 'Todos'
    nombreEvento: '',   // = Lección (step) o 'Todos'
    advisor: '',
    observaciones: '',
    limiteUsuarios: 20,
    // Nivelación: dura 30 min salvo que se marque la casilla de 1 hora.
    nivelacionUnaHora: false,
    linkZoom: '',
    clubStep: '',
    // MOSAICO — alcance Campaña → Curso → Salón ('Todos' = comodín)
    campaign: '',
    curso: '',
    salon: '',
  })

  // MOSAICO — catálogo de cursos de campaña + módulos del curso seleccionado
  const [cursosCampaign, setCursosCampaign] = useState<Array<{ campaign: string; tipoCurso: string; salon?: string; guia?: string | null; horarioCurso?: string }>>([])
  // Graduación en edición: guía dueño del alcance (puede diferir del que la dicta).
  const [guiaAlcanceEdit, setGuiaAlcanceEdit] = useState('')
  // Graduación: a cuántos alumnos del guía convocaría la selección actual.
  const [graduacionPreview, setGraduacionPreview] = useState<{ total: number; salones: Array<{ campaign?: string; tipoCurso: string; salon: string | null; horarioCurso: string; alumnos: number }> } | null>(null)
  // Graduaciones conjuntas (sólo editando una graduación): las ya enlazadas y las que se pueden unir.
  type GradFila = { _id: string; dia: string; hora: string; guia?: string; campaign?: string; curso?: string; salon?: string; convocados?: number }
  const [gradConj, setGradConj] = useState<{ grupo: GradFila[]; unibles: GradFila[] } | null>(null)
  const [gradSel, setGradSel] = useState<string[]>([])
  const [gradBusy, setGradBusy] = useState(false)
  const [gradMsg, setGradMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // Caché de módulos POR CURSO (solo crece, nunca se limpia). El dropdown deriva sus
  // opciones de modulosByCurso[cursoActual]; así ningún re-render/efecto puede dejarlo vacío.
  const [modulosByCurso, setModulosByCurso] = useState<Record<string, Array<{ code: string; steps: string[] }>>>({})
  // Clubs (Talleres) por curso: { clubsPorLeccion: {leccion: string[]}, clubsCurso: string[] }
  const [clubsByCurso, setClubsByCurso] = useState<Record<string, { clubsPorLeccion: Record<string, string[]>; clubsCurso: string[] }>>({})
  const TODOS = 'Todos'

  const [niveles, setNiveles] = useState<Nivel[]>([])
  const [codigosNivel, setCodigosNivel] = useState<string[]>([])
  const [stepOptions, setStepOptions] = useState<StepOption[]>([])
  const [clubOptions, setClubOptions] = useState<ClubOption[]>([])
  const [showClubStep, setShowClubStep] = useState(false)
  const [showNombreClub, setShowNombreClub] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isEditMode, setIsEditMode] = useState(false)
  const [savedNombreEvento, setSavedNombreEvento] = useState('')

  // Evento compartido entre niveles (solo modo CREAR — al editar no se cambia
  // la composición del grupo, sólo los campos comunes que se propagan).
  // Cada entrada del array es un nivel adicional con su propio step.
  const [compartidoActivo, setCompartidoActivo] = useState(false)
  // Cada hijo del grupo lleva su PROPIO alcance (campaña, curso, salón) y su
  // propia lección — es justo lo que lo distingue del padre.
  const [compartidoCon, setCompartidoCon] = useState<Array<{
    campaign: string; curso: string; salon: string; modulo: string; leccion: string
  }>>([])

  // Cargar códigos únicos al montar el componente
  useEffect(() => {
    if (isOpen) {
      loadCodigosNivel()
    }
  }, [isOpen])

  // MOSAICO — catálogo de cursos de campaña al abrir
  useEffect(() => {
    if (!isOpen) return
    fetch('/api/postgres/cursos-campaign', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : { rows: [] }))
      .then(d => setCursosCampaign(Array.isArray(d.rows) ? d.rows : []))
      .catch(() => setCursosCampaign([]))
  }, [isOpen])

  // MOSAICO — curso cuyos módulos debe mostrar el dropdown: 'WELCOME' si el evento es Welcome,
  // si no el curso elegido. Las opciones se derivan del caché por curso.
  // WELCOME es ahora un CURSO más (no un tipo de evento). El curso a mostrar es siempre
  // formData.curso; sus módulos (MOSAICO/IMPULSA para WELCOME) salen del caché por curso.
  const cursoModulos = formData.curso
  const currentModulos = modulosByCurso[cursoModulos] || []

  // ── TALLER (CLUB): "Módulo" se reemplaza por "Tipo" (clubs de NIVELES.clubs) ──
  // Para Taller: Lección = todas las lecciones del curso + "Todas" (Todas = todo el
  // curso puede acceder). "Tipo" = clubs de la lección elegida (o de todo el curso
  // si Lección = Todas). Se guarda tituloONivel = Tipo (club), nombreEvento = Lección.
  // OLIMPIADA usa la MISMA estructura que TALLER (curso + "Tipo" del catálogo de
  // clubs + Lección con "Todas"); sólo cambia el tipo guardado y el color.
  const esTaller = formData.evento === 'CLUB' || formData.evento === 'OLIMPIADA'
  // GRADUACION: acto de cierre. Se convoca a TODOS los cursos o a algunos, y a
  // todos los salones o a algunos; no lleva Módulo ni Lección.
  const esGraduacion = formData.evento === 'GRADUACION'
  // Al editar, los cursos son los del guía ORIGINAL aunque se cambie quien la dicta.
  const scopeGuia = isEditMode ? (guiaAlcanceEdit || (editingEvent as any)?.advisor?._id || (editingEvent as any)?.advisor || formData.advisor) : formData.advisor
  // El TALLER no lleva lección: su Tipo es BASICO / INTERMEDIO / AVANZADO
  // (TIPOS_TALLER). La OLIMPIADA conserva el catálogo de clubs + Lección.
  const tallerSinLeccion = formData.evento === 'CLUB'
  const cursoClubs = clubsByCurso[cursoModulos] || { clubsPorLeccion: {}, clubsCurso: [] }
  const todasLeccionesCurso = Array.from(new Set(currentModulos.flatMap(m => m.steps)))
  const tipoClubsOpciones: string[] = tallerSinLeccion
    ? [...TIPOS_TALLER]
    : (formData.nombreEvento && formData.nombreEvento !== TODOS)
      ? (cursoClubs.clubsPorLeccion[formData.nombreEvento] || [])
      : cursoClubs.clubsCurso

  // Carga (idempotente) de módulos al caché. No limpia nada: solo agrega/actualiza la clave
  // del curso. Re-llamarla con el mismo curso es inocuo.
  const loadModulos = (curso: string) => {
    if (!curso || curso === TODOS || curso.includes(',')) return
    fetch(`/api/postgres/niveles?curso=${encodeURIComponent(curso)}`, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : { modulos: [] }))
      .then(d => {
        setModulosByCurso(prev => ({ ...prev, [curso]: Array.isArray(d.modulos) ? d.modulos : [] }))
        setClubsByCurso(prev => ({ ...prev, [curso]: { clubsPorLeccion: d.clubsPorLeccion || {}, clubsCurso: Array.isArray(d.clubsCurso) ? d.clubsCurso : [] } }))
      })
      .catch(() => {})
  }

  // Dispara la carga cuando cambia el curso a mostrar (cubre selección manual y la
  // asignación programática de 'WELCOME' por el efecto Welcome). Idempotente vía caché.
  useEffect(() => {
    if (!isOpen) return
    if (cursoModulos && cursoModulos !== TODOS && !modulosByCurso[cursoModulos]) loadModulos(cursoModulos)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, cursoModulos])

  // MOSAICO — Curso WELCOME: Salón fijo 'Salon 00' y Lección fija 'Leccion 00' (el Módulo
  // será MOSAICO/IMPULSA). Se fijan en cuanto el curso es WELCOME.
  useEffect(() => {
    if (formData.curso === 'WELCOME' && (formData.salon !== 'Salon 00' || formData.nombreEvento !== 'Leccion 00')) {
      setFormData(prev => ({ ...prev, salon: 'Salon 00', nombreEvento: 'Leccion 00' }))
    }
  }, [formData.curso])

  // Sólo Taller y Olimpiada admiten varios salones. Si se cambia el tipo a otro
  // con una lista ya marcada, se limpia: el desplegable de un solo salón no puede
  // representar "01, 02" y el evento quedaría con un valor que nadie puede leer.
  useEffect(() => {
    if (!esTaller && !esGraduacion && formData.salon.includes(',')) {
      setFormData(prev => ({ ...prev, salon: '' }))
    }
    // Una lista de cursos sólo la representa la graduación.
    if (!esGraduacion && formData.curso.includes(',')) {
      setFormData(prev => ({ ...prev, curso: '', salon: '' }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.evento])

  // GRADUACIÓN — al cambiar de guía se conserva el alcance (cursos y salones) en lo
  // que el guía nuevo también tenga; lo que no tiene se quita.
  useEffect(() => {
    // Sólo al CREAR: al editar, cambiar de guía no toca cursos ni salones.
    if (isEditMode || !esGraduacion || !formData.advisor || cursosCampaign.length === 0) return
    const propios = cursosCampaign.filter(r => (formData.campaign === TODOS || r.campaign === formData.campaign) && r.guia === formData.advisor)
    const cursosV = new Set(propios.map(r => r.tipoCurso))
    setFormData(prev => {
      const cursoNuevo = prev.curso === TODOS ? TODOS
        : prev.curso.split(',').map(s => s.trim()).filter(c => cursosV.has(c)).join(', ')
      const lista = cursoNuevo === TODOS || !cursoNuevo ? null : cursoNuevo.split(',').map(s => s.trim())
      const salonesV = new Set(propios.filter(r => !lista || lista.includes(r.tipoCurso)).map(r => r.salon).filter(Boolean) as string[])
      const salonNuevo = prev.salon === TODOS ? TODOS
        : prev.salon.split(',').map(s => s.trim()).filter(s => salonesV.has(s)).join(', ')
      if (cursoNuevo === prev.curso && salonNuevo === prev.salon) return prev
      return { ...prev, curso: cursoNuevo, salon: salonNuevo }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.advisor, esGraduacion, cursosCampaign, formData.campaign])

  // GRADUACIÓN — vista previa de a quién se convocaría.
  useEffect(() => {
    if (!isOpen || !esGraduacion || !formData.campaign || !scopeGuia || !formData.curso || !formData.salon) {
      setGraduacionPreview(null)
      return
    }
    let cancelado = false
    const qs = new URLSearchParams({ campaign: formData.campaign, advisor: scopeGuia, curso: formData.curso, salon: formData.salon })
    fetch(`/api/postgres/events/graduacion-alcance?${qs}`, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelado) setGraduacionPreview(d ? { total: d.total ?? 0, salones: d.salones ?? [] } : null) })
      .catch(() => { if (!cancelado) setGraduacionPreview(null) })
    return () => { cancelado = true }
  }, [isOpen, esGraduacion, formData.campaign, scopeGuia, formData.curso, formData.salon])

  // Graduaciones conjuntas: carga las enlazadas y las que se pueden unir.
  useEffect(() => {
    if (!isOpen || !editingEvent || !esGraduacion) { setGradConj(null); setGradSel([]); setGradMsg(null); return }
    let cancelado = false
    fetch(`/api/postgres/events/${(editingEvent as any)._id}/graduaciones`, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelado && d) setGradConj({ grupo: d.grupo || [], unibles: d.unibles || [] }) })
      .catch(() => {})
    return () => { cancelado = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, (editingEvent as any)?._id, esGraduacion])

  const gradLlamar = async (method: 'POST' | 'DELETE', qs = '', body?: any) => {
    if (!editingEvent) return
    setGradBusy(true); setGradMsg(null)
    try {
      const r = await fetch(`/api/postgres/events/${(editingEvent as any)._id}/graduaciones${qs}`, {
        method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) { setGradMsg({ ok: false, text: d?.error || 'No se pudo completar la acción' }); return }
      setGradConj({ grupo: d.grupo || [], unibles: d.unibles || [] })
      setGradSel([])
      setGradMsg({ ok: true, text: method === 'POST' ? 'Graduaciones unidas. Actualiza el calendario para ver los cambios.' : 'Graduación separada del grupo.' })
    } catch { setGradMsg({ ok: false, text: 'Error de conexión' }) } finally { setGradBusy(false) }
  }
  const gradFmt = (g: GradFila) => {
    const d = new Date(g.dia)
    return `${d.toLocaleDateString('es', { day: '2-digit', month: 'short' })} ${d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}`
  }

  // Graduación en edición: se lee el guía dueño del alcance.
  useEffect(() => {
    if (!isOpen || !editingEvent || !esGraduacion) { setGuiaAlcanceEdit(''); return }
    let cancelado = false
    fetch(`/api/postgres/events/${(editingEvent as any)._id}`, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelado) setGuiaAlcanceEdit(d?.event?.guiaAlcance || '') })
      .catch(() => {})
    return () => { cancelado = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, (editingEvent as any)?._id, esGraduacion])

  // Ejecutar cargarNombreStep cuando cambia tipo de evento (si ya hay nivel)
  useEffect(() => {
    if (formData.tituloONivel) {
      cargarNombreStep()
    }
  }, [formData.evento])

  // Ejecutar cargarNombreStep cuando cambia nivel (si ya hay tipo)
  useEffect(() => {
    if (formData.evento) {
      cargarNombreStep()
    }
  }, [formData.tituloONivel])

  // Manejar cambio de tipo de evento y nivel
  useEffect(() => {
    if (formData.evento && formData.tituloONivel) {
      // Cargar opciones cuando hay tipo de evento y nivel seleccionados
      cargarNombreStep()
    } else {
      // Limpiar todo si falta información
      setShowClubStep(false)
      setShowNombreClub(false)
      setStepOptions([])
      setClubOptions([])
    }
  }, [formData.evento, formData.tituloONivel])

  // Manejar cambio de step cuando es CLUB
  useEffect(() => {
    if (formData.evento === 'CLUB' && formData.clubStep && formData.tituloONivel) {
      loadClubsPorNivelYStep(formData.tituloONivel, formData.clubStep)
    }
  }, [formData.clubStep, formData.tituloONivel, formData.evento])

  // Generar opciones de horas (6:00 AM - 10:00 PM) en pasos de 15 minutos.
  // Los eventos de Nivelación duran 30 min, así que se necesitan slots :30
  // para poder agendar dos por hora (ej. 6:00 y 6:30). Para los demás tipos
  // (1 hora) el admin igual puede elegir en punto.
  const generateHourOptions = () => {
    const hours: { value: string; label: string }[] = []
    for (let i = 6; i <= 22; i++) {
      for (const m of [0, 15, 30, 45]) {
        if (i === 22 && m > 0) continue // tope en 22:00 (10:00 PM)
        const mm = m.toString().padStart(2, '0')
        const value = `${i.toString().padStart(2, '0')}:${mm}`
        const h12 = i % 12 === 0 ? 12 : i % 12
        const ampm = i < 12 ? 'AM' : 'PM'
        hours.push({ value, label: `${h12}:${mm} ${ampm}` })
      }
    }
    return hours
  }

  const hourOptions = generateHourOptions()

  // Inicializar formulario cuando hay un evento para editar o cuando se abre el modal
  useEffect(() => {
    if (editingEvent) {
      const eventDate = new Date(editingEvent.dia)

      // Extraer advisor ID si viene como objeto
      let advisorId = editingEvent.advisor
      if (typeof editingEvent.advisor === 'object' && editingEvent.advisor !== null) {
        advisorId = (editingEvent.advisor as any)._id
      }

      // Guardar nombreEvento antes de cargar opciones
      const nombreEventoValue = editingEvent.nombreEvento || ''
      setSavedNombreEvento(nombreEventoValue)
      setIsEditMode(true)

      // Resolve nivel: prefer separate `nivel` field, fallback to parsing tituloONivel
      const resolvedNivel = editingEvent.nivel
        || editingEvent.tituloONivel?.split(' - ')[0]?.trim()
        || editingEvent.tituloONivel

      setFormData({
        fecha: format(eventDate, 'yyyy-MM-dd'),
        hora: format(eventDate, 'HH:mm'),
        evento: (editingEvent.evento || editingEvent.tipo || 'SESSION') as 'SESSION' | 'CLUB' | 'WELCOME' | 'NIVELACION' | 'OLIMPIADA' | 'RECUPERACION' | 'GRADUACION',
        // Eventos de un curso de campaña: el módulo y la lección salen del calendario del salón.
        tituloONivel: (editingEvent as any).sesionModulo || resolvedNivel,
        nombreEvento: (editingEvent as any).sesionLeccion || nombreEventoValue,
        advisor: advisorId,
        observaciones: editingEvent.observaciones || '',
        limiteUsuarios: editingEvent.limiteUsuarios,
        nivelacionUnaHora: Number((editingEvent as any).duracionMin) === 60,
        linkZoom: editingEvent.linkZoom || '',
        clubStep: '',
        campaign: (editingEvent as any).campaign || '',
        curso: (editingEvent as any).curso || '',
        salon: (editingEvent as any).salon || '',
      })

      // Precarga de módulos del curso guardado (WELCOME o curso real)
      loadModulos((editingEvent as any).curso || '')

      const eventType = editingEvent.evento || editingEvent.tipo
      // Cargar opciones de step/club después de un pequeño delay para asegurar que niveles esté cargado
      setTimeout(() => {
        if (niveles.length === 0) {
          // Si niveles no está cargado, cargarlos primero
          loadCodigosNivel().then((loadedNiveles) => {
            // Luego cargar opciones de step/club con los niveles recién cargados
            if (eventType === 'SESSION' || eventType === 'CLUB' || eventType === 'NIVELACION') {
              cargarNombreStepForEdit(resolvedNivel, eventType, nombreEventoValue, loadedNiveles)
            }
          })
        } else {
          // Si niveles ya está cargado, cargar directamente
          if (eventType === 'SESSION' || eventType === 'CLUB' || eventType === 'NIVELACION') {
            cargarNombreStepForEdit(resolvedNivel, eventType, nombreEventoValue, niveles)
          }
        }
      }, 100)
    } else {
      // Reset form for new event
      setIsEditMode(false)
      setSavedNombreEvento('')
      const defaultDate = selectedDate || new Date()
      setFormData({
        fecha: format(defaultDate, 'yyyy-MM-dd'),
        hora: '18:00', // Default to 6:00 PM
        evento: 'SESSION',
        tituloONivel: '',
        nombreEvento: '',
        advisor: '',
        observaciones: '',
        limiteUsuarios: 20,
        nivelacionUnaHora: false,
        linkZoom: '',
        clubStep: '',
        campaign: '',
        curso: '',
        salon: '',
      })
    }
  }, [editingEvent, selectedDate, isOpen])

  const loadCodigosNivel = async () => {
    try {
      const response = await fetch('/api/postgres/niveles', {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' }
      })

      if (response.ok) {
        const data = await response.json()
        // API puede devolver "niveles" o "data" dependiendo del endpoint
        const nivelesArray = data.niveles || data.data || []
        if (data.success && nivelesArray.length > 0) {
          setNiveles(nivelesArray)
          // Extraer códigos únicos (eliminar duplicados)
          const codigos = [...new Set(nivelesArray.map((nivel: any) => nivel.code))] as string[]
          setCodigosNivel(codigos)
          console.log('✅ Niveles loaded:', nivelesArray.length, 'códigos únicos:', codigos.length)
          return nivelesArray
        }
      }
      return []
    } catch (error) {
      console.error('Error loading códigos nivel:', error)
      return []
    }
  }

  const loadStepsPorNivel = async (codigoNivel: string) => {
    try {
      // Buscar el nivel por código en el nuevo formato
      const nivelEncontrado = niveles.find(nivel => nivel.code === codigoNivel)
      if (nivelEncontrado && nivelEncontrado.steps) {
        const steps = nivelEncontrado.steps.map(step => ({
          value: step,
          label: getStepLabel(step)
        }))
        setStepOptions(steps)
        console.log('✅ Steps loaded for', codigoNivel, ':', steps.length)
      }
    } catch (error) {
      console.error('Error loading steps:', error)
    }
  }

  const loadClubsPorNivelYStep = async (codigoNivel: string, step?: string) => {
    try {
      // En el nuevo formato, los clubs están a nivel de código, no de step específico
      const nivelEncontrado = niveles.find(nivel => nivel.code === codigoNivel)
      if (nivelEncontrado && nivelEncontrado.clubs) {
        const clubs = nivelEncontrado.clubs.map(club => ({
          value: club,
          label: club
        }))
        setClubOptions(clubs)
        setShowClubStep(false)
        setShowNombreClub(true)
        console.log('✅ Clubs loaded for', codigoNivel, ':', clubs.length)
      }
    } catch (error) {
      console.error('Error loading clubs:', error)
    }
  }

  const getStepLabel = (step: string): string => {
    if (!step) return "Sin Step"

    const jumps = [5, 10, 15, 20, 25, 30, 35, 40, 45]
    const stepNumber = parseInt(step.replace("Step ", ""))

    if (jumps.includes(stepNumber)) {
      return `Jump (Step ${stepNumber})`
    } else if (!isNaN(stepNumber)) {
      return `Step ${stepNumber}`
    } else {
      return step
    }
  }

  // Función especial para cargar opciones en modo edición
  const cargarNombreStepForEdit = (nivel: string, tipoEvento: string, nombreEventoToRestore: string, nivelesData: Nivel[]) => {
    console.log("🔧 cargarNombreStepForEdit - Nivel:", nivel, "Tipo:", tipoEvento, "nombreEvento:", nombreEventoToRestore)
    console.log("🔧 Niveles disponibles:", nivelesData.length)

    if (!nivel) {
      console.log("❌ No hay nivel seleccionado")
      return
    }

    // Buscar el nivel por código en el nuevo formato estructurado
    const nivelEncontrado = nivelesData.find(n => n.code === nivel)
    console.log("🔍 Nivel encontrado:", nivelEncontrado ? nivelEncontrado.code : 'NO ENCONTRADO')

    if (nivelEncontrado) {
      let opciones: { value: string, label: string }[] = []

      if (tipoEvento === "CLUB") {
        // Si el evento es CLUB, obtener los valores del array "clubs"
        const clubs = nivelEncontrado.clubs || []
        opciones = clubs.map(club => ({
          value: club,
          label: club
        }))
        console.log("✅ Opciones de clubs cargadas:", opciones.length)
        setClubOptions(opciones)
        setShowClubStep(false)
        setShowNombreClub(true)
      } else {
        // Si no es CLUB (SESSION), obtener los valores de steps
        const steps = nivelEncontrado.steps || []
        opciones = steps.map(step => ({
          value: step,
          label: getStepLabel(step)
        }))
        console.log("✅ Opciones de steps cargadas:", opciones.length)
        setStepOptions(opciones)
        setShowClubStep(false)
        setShowNombreClub(true)  // Mostrar dropdown para SESSION también
      }

      // Restaurar nombreEvento después de cargar opciones
      setTimeout(() => {
        setFormData(prev => ({
          ...prev,
          nombreEvento: nombreEventoToRestore
        }))
        console.log("✅ nombreEvento restaurado:", nombreEventoToRestore)
      }, 50)
    }
  }

  // Función que replica exactamente cargarNombreStep() de CALENDARIO.js
  // Helper sin side-effects: devuelve las opciones (step o club) de un nivel.
  // Usado por la UI de "Evento compartido" — cada nivel adicional necesita
  // su propio dropdown de step y no podemos pisar setStepOptions/setClubOptions.
  //
  // Para CLUB: si se pasa `clubPrefixFilter`, filtra las opciones para que
  // solo aparezcan las del mismo tipo de club (ej. solo KARAOKE si el base
  // es KARAOKE). Esto impide mezclar tipos en un grupo compartido.
  // ─────────────────────────────────────────────────────────────────────
  // Helpers para AUTO-SUGERENCIA del step pedagógico al agregar un nivel
  // adicional al grupo compartido.
  //
  // Regla: para grupos compartidos, el step debería avanzar +5 por cada
  // nivel consecutivo dentro de la misma etapa (BN1→BN2 = +5, BN1→BN3 = +10,
  // P1→P3 = +10, etc.). El "5" es el tamaño estándar de cada nivel del
  // programa (cada nivel tiene 5 steps).
  //
  // Ej: base = CLUB LISTENING BN1 Step 3
  //   - agregar BN2 → sugiere "LISTENING - Step 8" (3 + 5)
  //   - agregar BN3 → sugiere "LISTENING - Step 13" (3 + 10)
  //
  // Si la opción sugerida NO existe en los clubs/steps del nivel adicional
  // (datos faltantes en NIVELES), dejamos el dropdown vacío y el admin elige.
  // ─────────────────────────────────────────────────────────────────────

  /** Extrae el número del step. "Step 3" → 3, "LISTENING - Step 16" → 16, null si no matchea. */
  // extractStepNumber vive en lib/motor-academico. Aqui habia una copia que
  // exigia un espacio y a "Step7" le devolvia null.

  /** Reemplaza el número del step preservando el prefijo del club.
   *  "LISTENING - Step 3" + 8 → "LISTENING - Step 8". */
  const replaceStepNumber = (stepStr: string, newN: number): string => {
    return (stepStr || '').replace(/Step\s+\d+/i, `Step ${newN}`)
  }

  /** Calcula el offset pedagógico entre dos niveles usando NIVELES.orden.
   *  Devuelve 0 si no encuentra los niveles (no aplica auto-sugerencia). */
  const calcStepOffset = (baseNivelCode: string, adicNivelCode: string): number => {
    const ordBase = niveles.find(n => n.code === baseNivelCode)?.orden
    const ordAdic = niveles.find(n => n.code === adicNivelCode)?.orden
    if (typeof ordBase !== 'number' || typeof ordAdic !== 'number') return 0
    return 5 * (ordAdic - ordBase)
  }

  const getOptionsForNivelTipo = (
    nivelCode: string,
    tipo: 'SESSION' | 'CLUB' | 'WELCOME' | 'NIVELACION' | 'OLIMPIADA' | 'RECUPERACION' | 'GRADUACION',
    clubPrefixFilter?: string | null,
  ): StepOption[] => {
    const niv = niveles.find(n => n.code === nivelCode)
    if (!niv) return []
    if (tipo === 'CLUB') {
      let opts = (niv.clubs || []).map(c => ({ value: c, label: c }))
      if (clubPrefixFilter) {
        opts = opts.filter(o => extractClubPrefix(o.value) === clubPrefixFilter)
      }
      return opts
    }
    return (niv.steps || []).map(s => ({ value: s, label: getStepLabel(s) }))
  }

  // Compatibilidad del evento actual para activar el toggle de compartido.
  // En CREAR usa formData.evento + formData.nombreEvento (que ya contiene
  // el step seleccionado del dropdown). NO se muestra en EDIT — para evitar
  // que el admin "convierta" un evento existente en compartido (eso requiere
  // crear los hermanos desde 0).
  // Los eventos WELCOME (curso WELCOME) NO se comparten entre niveles.
  // En MOSAICO cualquier tipo de evento se puede compartir: lo único que lo
  // impide es estar EDITANDO (la composición del grupo se define al crear).
  const compartibleHabilitado = !isEditMode
  const compartibleMotivo = isEditMode
    ? 'Para compartir entre cursos crea un evento nuevo desde 0 — al editar uno existente sólo cambian sus campos.'
    : null

  // Si se entra a modo edición con el toggle activo, se apaga.
  useEffect(() => {
    if (!compartibleHabilitado && compartidoActivo) {
      setCompartidoActivo(false)
      setCompartidoCon([])
    }
  }, [compartibleHabilitado, compartidoActivo])

  // Destinos ya usados (padre + hijos): no se puede repetir campaña+curso+salón.
  const destinosUsados = new Set<string>([
    claveCursoCompartido({ campaign: formData.campaign, curso: formData.curso, salon: formData.salon }),
    ...compartidoCon.map(claveCursoCompartido),
  ])

  // Prefijo de club del evento BASE (ej. "KARAOKE" si nombreEvento = "KARAOKE - Step 16").
  // Para SESSION devuelve null. Se usa para filtrar las opciones de step de
  // los niveles adicionales: en grupos CLUB, todos deben ser del mismo tipo.
  const baseClubPrefix = formData.evento === 'CLUB'
    ? extractClubPrefix(formData.nombreEvento)
    : null

  // ── Cursos adicionales del grupo compartido ──
  // Cada hijo se arma con la MISMA cascada que el padre (Campaña → Curso →
  // Salón → Módulo → Lección), leyendo de las mismas fuentes: `cursosCampaign`
  // para el alcance y `modulosByCurso` para el currículo del curso elegido.
  const campaniasDisponibles = Array.from(new Set(cursosCampaign.map(r => r.campaign).filter(Boolean)))
  // En Graduación sólo cuentan los cursos DEL GUÍA elegido.
  const delGuia = (r: { guia?: string | null }) => !esGraduacion || (!!scopeGuia && r.guia === scopeGuia)
  const cursosDeCampania = (campaign: string) =>
    Array.from(new Set(cursosCampaign.filter(r => campaniaIncluye(campaign, r.campaign) && delGuia(r)).map(r => r.tipoCurso).filter(Boolean)))
  // Prefijo de campaña de un curso (del guía): "ABRIL132026M · SENPAI"; con varias, se listan.
  const etiquetaCurso = (campaign: string, curso: string) => {
    const camps = Array.from(new Set(cursosCampaign
      .filter(r => r.tipoCurso === curso && campaniaIncluye(campaign, r.campaign) && delGuia(r))
      .map(r => r.campaign).filter(Boolean))).sort()
    return camps.length ? `${camps.join(', ')} · ${curso}` : curso
  }
  const salonesDeCurso = (campaign: string, curso: string) => {
    // `curso` puede ser una lista ("YOJI, OKINA") o Todos: la graduación une los
    // salones de todos los cursos elegidos.
    const lista = curso === TODOS ? null : curso.split(',').map(c => c.trim()).filter(Boolean)
    return Array.from(new Set(cursosCampaign
      .filter(r => campaniaIncluye(campaign, r.campaign) && delGuia(r) && (!lista || lista.includes(r.tipoCurso)))
      .map(r => r.salon).filter(Boolean))).sort((a, b) => String(a).localeCompare(String(b), 'es', { numeric: true })) as string[]
  }
  // ── Curso en Graduación: todos, uno o varios ──
  const cursosDisponibles = cursosDeCampania(formData.campaign)
  const todosLosCursos = formData.curso === TODOS
  const cursosElegidos = (!formData.curso || todosLosCursos)
    ? []
    : formData.curso.split(',').map(s => s.trim()).filter(Boolean)
  const toggleCurso = (c: string) => {
    const next = cursosElegidos.includes(c) ? cursosElegidos.filter(x => x !== c) : [...cursosElegidos, c]
    next.sort((a, b) => cursosDisponibles.indexOf(a) - cursosDisponibles.indexOf(b))
    const curso = next.join(', ')
    // Se conservan sólo los salones que siguen existiendo en los cursos elegidos.
    const validos = salonesDeCurso(formData.campaign, curso || TODOS)
    const salon = formData.salon === TODOS ? TODOS
      : formData.salon.split(',').map(s => s.trim()).filter(s => validos.includes(s)).join(', ')
    setFormData(prev => ({ ...prev, curso, salon }))
  }
  // ── Salón en Taller / Olimpiada: varios salones en UN solo evento ──
  // A un taller se convoca a más de un salón, y es una sola clase (un guía, un
  // Zoom, una lista de asistencia), así que no se parte en un evento por salón:
  // la selección se guarda como lista en el mismo campo ("01, 02"). 'Todos' es
  // el comodín y no se combina con salones sueltos.
  const salonesElegidos = (!formData.salon || formData.salon === TODOS)
    ? []
    : formData.salon.split(',').map(s => s.trim()).filter(Boolean)
  const todosLosSalones = formData.salon === TODOS
  const toggleSalon = (s: string) => {
    const next = salonesElegidos.includes(s)
      ? salonesElegidos.filter(x => x !== s)
      : [...salonesElegidos, s]
    // Se ordenan para que el texto guardado no dependa del orden en que se marcaron.
    next.sort((a, b) => a.localeCompare(b, 'es', { numeric: true }))
    handleInputChange('salon', next.join(', '))
  }

  // ── Campaña en Taller / Olimpiada: todas, una o varias en UN solo evento ──
  // Igual que el salón: lista en el mismo campo ("ABRIL2026, JUNIO2026"); 'Todos'
  // es el comodín y no se combina con campañas sueltas.
  const campaniasElegidas = (!formData.campaign || formData.campaign === TODOS)
    ? []
    : formData.campaign.split(',').map(s => s.trim()).filter(Boolean)
  const todasLasCampanias = formData.campaign === TODOS
  const cambiarCampania = (campaign: string) =>
    setFormData(prev => ({ ...prev, campaign, curso: '', salon: '', tituloONivel: '', nombreEvento: '' }))
  const toggleCampania = (c: string) => {
    const next = campaniasElegidas.includes(c) ? campaniasElegidas.filter(x => x !== c) : [...campaniasElegidas, c]
    next.sort((a, b) => campaniasDisponibles.indexOf(a) - campaniasDisponibles.indexOf(b))
    cambiarCampania(next.join(', '))
  }

  const modulosDeCurso = (curso: string) => modulosByCurso[curso] || []
  const leccionesDeModulo = (curso: string, modulo: string) =>
    modulosDeCurso(curso).find(m => m.code === modulo)?.steps || []
  // Taller/Olimpiada van a nivel de curso: el hijo elige lección de TODO el curso.
  const leccionesDeCurso = (curso: string) =>
    Array.from(new Set(modulosDeCurso(curso).flatMap(m => m.steps)))

  const agregarCursoCompartido = () => {
    if (compartidoCon.length >= MAX_CURSOS_COMPARTIDOS - 1) return
    // La campaña del padre viene precargada porque es el caso habitual, pero
    // se puede cambiar: un grupo puede juntar cohortes de campañas distintas.
    setCompartidoCon([...compartidoCon, { campaign: formData.campaign || '', curso: '', salon: '', modulo: '', leccion: '' }])
  }
  const quitarCursoCompartido = (idx: number) => {
    setCompartidoCon(compartidoCon.filter((_, i) => i !== idx))
  }
  /** Actualiza un hijo; al cambiar campaña o curso limpia lo que queda abajo en
   *  la cascada (un salón/módulo de otro curso no tiene sentido aquí). */
  const actualizarCursoCompartido = (idx: number, patch: Partial<{ campaign: string; curso: string; salon: string; modulo: string; leccion: string }>) => {
    setCompartidoCon(prev => prev.map((c, i) => {
      if (i !== idx) return c
      const next = { ...c, ...patch }
      if (patch.campaign !== undefined && patch.campaign !== c.campaign) {
        next.curso = ''; next.salon = ''; next.modulo = ''; next.leccion = ''
      }
      if (patch.curso !== undefined && patch.curso !== c.curso) {
        next.salon = ''; next.modulo = ''; next.leccion = ''
        if (patch.curso) loadModulos(patch.curso)   // idempotente (caché por curso)
      }
      if (patch.modulo !== undefined && patch.modulo !== c.modulo) next.leccion = ''
      return next
    }))
  }

  const cargarNombreStep = () => {
    const nivelSeleccionado = formData.tituloONivel
    const tipoEventoSeleccionado = formData.evento

    console.log("Nivel seleccionado:", nivelSeleccionado)
    console.log("Tipo de evento seleccionado:", tipoEventoSeleccionado)

    if (!nivelSeleccionado) return

    // Buscar el nivel por código en el nuevo formato estructurado
    const nivelEncontrado = niveles.find(nivel => nivel.code === nivelSeleccionado)

    if (nivelEncontrado) {
      let opciones: { value: string, label: string }[] = []

      if (tipoEventoSeleccionado === "CLUB") {
        // Si el evento es CLUB, obtener los valores del array "clubs"
        const clubs = nivelEncontrado.clubs || []
        opciones = clubs.map(club => ({
          value: club,
          label: club
        }))
        console.log("Opciones cargadas desde clubs:", opciones)
        setClubOptions(opciones)
        setShowClubStep(false)
        setShowNombreClub(true)
      } else {
        // Si no es CLUB (SESSION), obtener los valores de steps
        const steps = nivelEncontrado.steps || []
        opciones = steps.map(step => ({
          value: step,
          label: getStepLabel(step)
        }))
        console.log("Opciones cargadas desde steps:", opciones)
        setStepOptions(opciones)
        setShowClubStep(false)
        setShowNombreClub(true)  // Mostrar dropdown para SESSION también
      }

      // NO limpiar nombreEvento si estamos en modo edición.
      // Para el curso WELCOME la Lección es fija 'Leccion 00' — NO se limpia
      // (si no, al elegir el Módulo se borraba y la validación fallaba en "Lección").
      if (!isEditMode) {
        setFormData(prev => ({
          ...prev,
          nombreEvento: prev.curso === 'WELCOME' ? 'Leccion 00' : ''
        }))
      }
    }
  }

  // Estado para confirmación de cambio de advisor (Ctrl Horas hook)
  const [pendingAdvisorChange, setPendingAdvisorChange] = useState<{
    eventData: any
    oldAdvisorName: string
    newAdvisorName: string
  } | null>(null)
  const [confirmReassignChecked, setConfirmReassignChecked] = useState(false)
  const [reassignMotivo, setReassignMotivo] = useState('')
  /** Modo "Restructuración" para cambio de advisor — no registra en
   *  ADVISOR_EVENT_LOG. Útil cuando es fix de planificación, no cancelación
   *  real del advisor original (mismo patrón que el modal de Cancelar Evento). */
  const [reassignSkipLog, setReassignSkipLog] = useState(false)

  /** Confirmación de cambio de nivel/step (sólo cuando 0 estudiantes inscritos).
   *  Si hay inscritos > 0, se muestra `nivelChangeBlocked` en su lugar. */
  const [pendingNivelChange, setPendingNivelChange] = useState<{
    eventData: any
    oldLabel: string
    newLabel: string
    /** Inscritos sin asistencia marcada: sus agendamientos se actualizan. */
    inscritos: number
  } | null>(null)
  /** Modal bloqueante cuando el evento tiene inscritos y se intenta cambiar
   *  nivel/step. Sólo permite cerrar (Salir) — no permite proceder. */
  /**
   * RECUPERACIÓN: al guardarla se ofrece agendar al salón completo. Se pide la
   * lista ANTES de crear el evento, se confirma, y evento + agendamientos se
   * mandan juntos: si se crearan por separado, un fallo dejaría la recuperación
   * creada y sin nadie dentro.
   */
  const [pendingRecuperacion, setPendingRecuperacion] = useState<{
    eventData: any
    alumnos: Array<{ academicaId: string; nombre: string; numeroId: string }>
  } | null>(null)
  const [recuSeleccion, setRecuSeleccion] = useState<Record<string, boolean>>({})

  const [nivelChangeBlocked, setNivelChangeBlocked] = useState<{
    oldLabel: string
    newLabel: string
    inscritos: number
  } | null>(null)

  function advisorNameById(id: string): string {
    const a = advisors.find(x => x._id === id)
    if (!a) return id
    return `${a.primerNombre ?? ''} ${a.primerApellido ?? ''}`.trim() || id
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setError(null)

    try {
      // Validaciones básicas (cascada MOSAICO: Campaña→Curso→Salón→Módulo→Lección)
      if (!formData.fecha || !formData.hora || !formData.advisor ||
          !formData.campaign || !formData.curso || !formData.salon ||
          (!esGraduacion && (!formData.tituloONivel || (!tallerSinLeccion && !formData.nombreEvento)))) {
        setError(tallerSinLeccion
          ? 'Completa todos los campos obligatorios (Campaña, Curso, Salón, Tipo, Guía).'
          : 'Completa todos los campos obligatorios (Campaña, Curso, Salón, Módulo, Lección, Guía).')
        return
      }

      // Combinar fecha y hora para crear la fecha completa
      const dateTimeString = `${formData.fecha}T${formData.hora}:00`
      const eventDateTime = new Date(dateTimeString)

      // Evento compartido: cada curso adicional necesita al menos su curso.
      // La unicidad de destinos (campaña+curso+salón) la repite el backend como
      // defensa en profundidad.
      let compartidoConPayload: Array<Record<string, string>> | undefined
      if (compartidoActivo && compartidoCon.length > 0) {
        if (compartidoCon.some(c => !c.curso)) {
          setError('Elige el curso de cada curso adicional del evento compartido.')
          return
        }
        const claves = [
          claveCursoCompartido({ campaign: formData.campaign, curso: formData.curso, salon: formData.salon }),
          ...compartidoCon.map(claveCursoCompartido),
        ]
        if (new Set(claves).size !== claves.length) {
          setError('Los cursos del grupo deben ser distintos (campaña + curso + salón).')
          return
        }
        compartidoConPayload = compartidoCon.map(c => ({
          campaign: c.campaign, curso: c.curso, salon: c.salon,
          modulo: c.modulo, leccion: tallerSinLeccion ? '' : c.leccion,
        }))
      }

      // Preparar datos para enviar
      const eventData: Record<string, any> = {
        dia: eventDateTime.toISOString(),
        evento: formData.evento,
        tituloONivel: formData.tituloONivel,
        nombreEvento: formData.nombreEvento || undefined,
        advisor: formData.advisor,
        observaciones: formData.observaciones || undefined,
        limiteUsuarios: Number(formData.limiteUsuarios),
        // Sólo la nivelación lleva duración propia; el resto la deriva del
        // horario del curso o de su tipo, como siempre.
        duracionMin: (formData.evento === 'NIVELACION' || formData.evento === 'GRADUACION')
          ? (formData.nivelacionUnaHora ? 60 : 30)
          : null,
        linkZoom: formData.linkZoom || undefined,
        // MOSAICO — alcance del evento
        campaign: formData.campaign || undefined,
        curso: formData.curso || undefined,
        salon: formData.salon || undefined,
      }
      if (compartidoConPayload) eventData.compartidoCon = compartidoConPayload

      // TALLER (CLUB) y OLIMPIADA: "Tipo" (tituloONivel del form) = el club;
      // "Lección" (nombreEvento) = la lección. Se mandan como `club` y `leccion`;
      // el backend arma nivel=curso, step=lección, nombreEvento=club y
      // tituloONivel="Curso - Tipo". (Lección='Todos' → todo el curso accede.)
      if (esGraduacion) {
        // Sin módulo ni lección: el backend arma el título con los cursos elegidos.
        eventData.tituloONivel = undefined
        eventData.nombreEvento = undefined
      }
      if (esTaller) {
        eventData.club = formData.tituloONivel || undefined
        eventData.leccion = tallerSinLeccion ? undefined : (formData.nombreEvento || undefined)
        // Evitar que el backend interprete tituloONivel/nombreEvento del form
        // (que aquí significan Tipo/Lección) como nivel/step.
        eventData.tituloONivel = undefined
        eventData.nombreEvento = undefined
      }

      // Guarda de integridad al cambiar nivel o step (nombreEvento):
      //   - Si alguien YA CURSÓ la clase (asistencia marcada) → modal BLOQUEANTE
      //   - Si no → modal de confirmación "BN3 - Step 11 → P1 - Step 16"
      //
      // Lo que bloquea es la asistencia registrada, no la inscripción: en un
      // evento que aún no se dicta nadie cursó nada, así que corregir la lección
      // es arreglar un error de captura. Los agendamientos se actualizan solos
      // con la lección nueva. El backend valida lo mismo como autoridad final
      // (y mira además participación y evaluación, que aquí no se conocen).
      if (editingEvent) {
        // Debe coincidir con lo que precarga el formulario (módulo/lección del salón en eventos de curso).
        const oldNivel = (editingEvent as any).sesionModulo || (editingEvent as any).nivel || (editingEvent as any).tituloONivel || ''
        const oldStep  = (editingEvent as any).sesionLeccion || (editingEvent as any).step  || (editingEvent as any).nombreEvento || ''
        const newNivel = formData.tituloONivel || ''
        const newStep  = formData.nombreEvento || ''
        const nivelChanged = !esGraduacion && oldNivel && newNivel && oldNivel !== newNivel
        const stepChanged  = !esGraduacion && oldStep && newStep && oldStep !== newStep
        if (nivelChanged || stepChanged) {
          const inscritos = Number((editingEvent as any).inscritos ?? 0)
          const cursaron  = Number((editingEvent as any).asistieron ?? 0)
          const oldLabel = `${oldNivel}${oldStep ? ` - ${oldStep}` : ''}`
          const newLabel = `${newNivel}${newStep ? ` - ${newStep}` : ''}`
          if (cursaron > 0) {
            setNivelChangeBlocked({ oldLabel, newLabel, inscritos: cursaron })
            setLoading(false)
            return
          }
          // Nadie cursó todavía → confirmación. Si el advisor también cambió,
          // se mostrará el modal de advisor DESPUÉS (en confirmNivelChange).
          setPendingNivelChange({ eventData, oldLabel, newLabel, inscritos })
          setLoading(false)
          return
        }
      }

      // Hook Ctrl Horas: si estamos editando Y cambia el advisor, pedir confirmación
      const isAdvisorChange = !!editingEvent && (editingEvent as any).advisor && (editingEvent as any).advisor !== formData.advisor
      if (isAdvisorChange) {
        setPendingAdvisorChange({
          eventData,
          oldAdvisorName: advisorNameById((editingEvent as any).advisor),
          newAdvisorName: advisorNameById(formData.advisor),
        })
        setConfirmReassignChecked(false)
        setReassignMotivo('')
        setReassignSkipLog(false)
        return
      }

      // RECUPERACIÓN nueva: antes de crearla, ofrecer el salón para agendar.
      if (!editingEvent && formData.evento === 'RECUPERACION') {
        try {
          const qs = new URLSearchParams({
            campaign: formData.campaign, curso: formData.curso, salon: formData.salon,
          })
          const res = await fetch(`/api/postgres/events/alumnos-salon?${qs}`)
          const json = await res.json()
          if (!res.ok) { setError(json?.error || 'No se pudo cargar el salón'); return }
          const alumnos = json?.items || []
          // Todos marcados: confirmar sin tocar nada agenda al salón completo.
          const sel: Record<string, boolean> = {}
          alumnos.forEach((a: any) => { sel[a.academicaId] = true })
          setRecuSeleccion(sel)
          setPendingRecuperacion({ eventData, alumnos })
          return
        } finally { setLoading(false) }
      }

      onSave(eventData)
    } catch (error) {
      console.error('Error saving event:', error)
      setError('Error al guardar el evento')
    } finally {
      setLoading(false)
    }
  }

  function confirmAdvisorReassignment() {
    if (!pendingAdvisorChange || !confirmReassignChecked) return
    const enriched = {
      ...pendingAdvisorChange.eventData,
      _motivoCambioAdvisor: reassignMotivo.trim() || undefined,
      // Restructuración: el backend honra _skipLog=true y NO inserta
      // entrada Canceled en ADVISOR_EVENT_LOG.
      _skipLog: reassignSkipLog || undefined,
    }
    setPendingAdvisorChange(null)
    onSave(enriched)
  }

  function cancelAdvisorReassignment() {
    setPendingAdvisorChange(null)
    setConfirmReassignChecked(false)
    setReassignMotivo('')
    setReassignSkipLog(false)
    setLoading(false)
  }

  /** Confirmar cambio de nivel/step cuando NO hay estudiantes inscritos.
   *  Tras confirmar, si el advisor también cambió, se dispara el modal
   *  de cambio de advisor en cascada; si no, se guarda directamente. */
  function confirmNivelChange() {
    if (!pendingNivelChange) return
    const eventData = pendingNivelChange.eventData
    setPendingNivelChange(null)
    // Re-check advisor change y disparar su propio modal si aplica
    const isAdvisorChange = !!editingEvent && (editingEvent as any).advisor && (editingEvent as any).advisor !== formData.advisor
    if (isAdvisorChange) {
      setPendingAdvisorChange({
        eventData,
        oldAdvisorName: advisorNameById((editingEvent as any).advisor),
        newAdvisorName: advisorNameById(formData.advisor),
      })
      setConfirmReassignChecked(false)
      setReassignMotivo('')
      setReassignSkipLog(false)
      return
    }
    onSave(eventData)
  }

  function cancelNivelChange() {
    setPendingNivelChange(null)
    setLoading(false)
  }

  const handleInputChange = (field: string, value: any) => {
    setFormData(prev => ({
      ...prev,
      [field]: value
    }))

    // Manejar cambios específicos
    if (field === 'advisor' && value) {
      // Auto-llenar zoom del advisor
      const selectedAdvisor = advisors.find(advisor => advisor._id === value)
      const advisorZoom = selectedAdvisor?.zoom || ''

      console.log('📹 Advisor seleccionado:', selectedAdvisor?.primerNombre, selectedAdvisor?.primerApellido)
      console.log('📹 Zoom link encontrado:', advisorZoom)

      setFormData(prev => ({
        ...prev,
        advisor: value,
        linkZoom: advisorZoom
      }))
    }
  }

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="fixed inset-0 bg-gray-500 bg-opacity-75" onClick={onClose}></div>

        <div className="relative bg-gray-50 rounded-lg max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-xl">
          {/* Header */}
          <div className="flex items-center justify-between p-6 border-b border-gray-200 bg-white rounded-t-lg mx-4 mt-4">
            <h3 className="text-lg font-medium text-gray-900">
              {editingEvent ? 'Editar Evento' : 'Crear Nuevo Evento'}
            </h3>
            <button
              onClick={onClose}
              className="text-gray-400 hover:text-gray-600 transition-colors"
            >
              <XMarkIcon className="h-6 w-6" />
            </button>
          </div>

          {/* Form */}
          <form onSubmit={handleSubmit} className="p-6 space-y-6 bg-white rounded-b-lg mx-4 mb-4">
            {error && (
              <div className="bg-red-50 border border-red-200 rounded-md p-4">
                <div className="flex">
                  <div className="text-red-500 text-sm">{error}</div>
                </div>
              </div>
            )}

            {/* ── Bloque superior: 2 columnas ── */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-4">
              {/* Fecha */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Fecha *</label>
                <input type="date" value={formData.fecha} onChange={(e) => handleInputChange('fecha', e.target.value)} className="input w-full" required />
              </div>
              {/* Hora */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Hora *</label>
                <select value={formData.hora} onChange={(e) => handleInputChange('hora', e.target.value)} className="input w-full" required>
                  <option value="">Seleccionar hora</option>
                  {hourOptions.map((hour) => (<option key={hour.value} value={hour.value}>{hour.label}</option>))}
                </select>
              </div>
              {/* Tipo de Evento */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Tipo de Evento *</label>
                <select
                  value={formData.evento}
                  onChange={(e) => handleInputChange('evento', e.target.value)}
                  disabled={isEditMode && String((editingEvent as any)?.evento || (editingEvent as any)?.tipo || '').toUpperCase() === 'GRADUACION'}
                  className="input w-full" required
                >
                  <option value="SESSION">Sesión</option>
                  <option value="CLUB">Taller</option>
                  <option value="OLIMPIADA">Olimpiada</option>
                  <option value="NIVELACION">Nivelación</option>
                  <option value="RECUPERACION">Recuperación</option>
                  <option value="GRADUACION" disabled={isEditMode && String((editingEvent as any)?.evento || (editingEvent as any)?.tipo || '').toUpperCase() !== 'GRADUACION'}>Graduación</option>
                </select>
              </div>
              {/* Campaña */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Campaña *</label>
                {esTaller ? (
                  <>
                    <div className="border border-gray-300 rounded-lg p-2 max-h-36 overflow-y-auto space-y-1">
                      <label className="flex items-center gap-2 text-sm cursor-pointer">
                        <input
                          type="checkbox"
                          checked={todasLasCampanias}
                          onChange={(e) => cambiarCampania(e.target.checked ? TODOS : '')}
                          className="rounded border-gray-300"
                        />
                        <span className="font-medium">Todas las campañas</span>
                      </label>
                      {campaniasDisponibles.map(c => (
                        <label key={c} className={`flex items-center gap-2 text-sm ${todasLasCampanias ? 'opacity-40' : 'cursor-pointer'}`}>
                          <input
                            type="checkbox"
                            disabled={todasLasCampanias}
                            checked={campaniasElegidas.includes(c)}
                            onChange={() => toggleCampania(c)}
                            className="rounded border-gray-300"
                          />
                          <span>{c}</span>
                        </label>
                      ))}
                    </div>
                    <p className="text-xs text-gray-500 mt-1">
                      {todasLasCampanias
                        ? 'Lo verán los alumnos de cualquier campaña.'
                        : campaniasElegidas.length > 0
                          ? `Campañas: ${campaniasElegidas.join(', ')}`
                          : 'Marca una o varias campañas, o "Todas".'}
                    </p>
                  </>
                ) : (
                <select
                  value={formData.campaign}
                  onChange={(e) => cambiarCampania(e.target.value)}
                  className="input w-full" required
                >
                  <option value="">Seleccionar campaña</option>
                  {esGraduacion && <option value={TODOS}>Todas las campañas</option>}
                  {Array.from(new Set(cursosCampaign.map(r => r.campaign).filter(Boolean))).map(c => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
                )}
              </div>
              {/* GRADUACIÓN: el guía va primero — los cursos y salones son LOS DEL GUÍA */}
              {esGraduacion && (
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Guía *</label>
                  <select value={formData.advisor} onChange={(e) => handleInputChange('advisor', e.target.value)} className="input w-full" required>
                    <option value="">Seleccionar guía</option>
                    {advisors.slice().sort((a, b) => `${a.primerNombre} ${a.primerApellido}`.toLowerCase().localeCompare(`${b.primerNombre} ${b.primerApellido}`.toLowerCase())).map((advisor) => (
                      <option key={advisor._id} value={advisor._id}>{advisor.primerNombre} {advisor.primerApellido}</option>
                    ))}
                  </select>
                  <p className="text-xs text-gray-500 mt-1">
                    {isEditMode
                      ? 'Cambiar el guía lo reemplaza: sus horas pasan al nuevo guía y los alumnos verán su nombre y enlace. Cursos, salones y agendamiento se conservan.'
                      : formData.advisor ? 'Se usa el enlace de Zoom del guía. Cursos y salones: los de este guía.' : 'Elige primero el guía para ver sus cursos y salones.'}
                  </p>
                </div>
              )}
              {/* Curso */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Curso *</label>
                {esGraduacion ? (
                  <>
                    <div className="border border-gray-300 rounded-lg p-2 max-h-36 overflow-y-auto space-y-1">
                      <label className="flex items-center gap-2 text-sm cursor-pointer">
                        <input
                          type="checkbox"
                          checked={todosLosCursos}
                          disabled={!formData.campaign}
                          onChange={(e) => setFormData(prev => ({ ...prev, curso: e.target.checked ? TODOS : '', salon: e.target.checked ? TODOS : '' }))}
                          className="rounded border-gray-300"
                        />
                        <span className="font-medium">Todos</span>
                      </label>
                      {cursosDisponibles.map(c => (
                        <label key={c} className={`flex items-center gap-2 text-sm ${todosLosCursos ? 'opacity-40' : 'cursor-pointer'}`}>
                          <input
                            type="checkbox"
                            disabled={todosLosCursos}
                            checked={cursosElegidos.includes(c)}
                            onChange={() => toggleCurso(c)}
                            className="rounded border-gray-300"
                          />
                          <span>{etiquetaCurso(formData.campaign, c)}</span>
                        </label>
                      ))}
                    </div>
                    <p className="text-xs text-gray-500 mt-1">
                      {todosLosCursos ? (formData.campaign === TODOS ? 'Todos los cursos del guía en todas las campañas.' : 'Todos los cursos de la campaña.') : cursosElegidos.length > 0 ? `Cursos: ${cursosElegidos.join(', ')}` : 'Marca uno o varios cursos, o "Todos".'}
                    </p>
                  </>
                ) : (
                <select
                  value={formData.curso} disabled={!formData.campaign}
                  onChange={(e) => {
                    const v = e.target.value
                    if (v === TODOS) setFormData(prev => ({ ...prev, curso: TODOS, salon: TODOS, tituloONivel: TODOS, nombreEvento: TODOS }))
                    else if (v === 'WELCOME') { setFormData(prev => ({ ...prev, curso: 'WELCOME', salon: 'Salon 00', tituloONivel: '', nombreEvento: '' })); loadModulos('WELCOME') }
                    else { setFormData(prev => ({ ...prev, curso: v, salon: '', tituloONivel: '', nombreEvento: '' })); loadModulos(v) }
                  }}
                  className="input w-full" required
                >
                  <option value="">Seleccionar curso</option>
                  <option value="WELCOME">WELCOME</option>
                  <option value={TODOS}>Todos</option>
                  {Array.from(new Set(cursosCampaign.filter(r => campaniaIncluye(formData.campaign, r.campaign)).map(r => r.tipoCurso).filter(Boolean))).map(c => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
                )}
              </div>
              {/* Salón — Taller y Olimpiada admiten VARIOS salones en el mismo evento */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Salón *</label>
                {((esTaller && formData.curso && formData.curso !== TODOS && formData.curso !== 'WELCOME') || (esGraduacion && formData.curso)) ? (
                  <>
                    <div className="border border-gray-300 rounded-lg p-2 max-h-36 overflow-y-auto space-y-1">
                      <label className="flex items-center gap-2 text-sm cursor-pointer">
                        <input
                          type="checkbox"
                          checked={todosLosSalones}
                          onChange={(e) => handleInputChange('salon', e.target.checked ? TODOS : '')}
                          className="rounded border-gray-300"
                        />
                        <span className="font-medium">Todos</span>
                      </label>
                      {salonesDeCurso(formData.campaign, formData.curso).map(s => (
                        <label key={s} className={`flex items-center gap-2 text-sm ${todosLosSalones ? 'opacity-40' : 'cursor-pointer'}`}>
                          <input
                            type="checkbox"
                            disabled={todosLosSalones}
                            checked={salonesElegidos.includes(s)}
                            onChange={() => toggleSalon(s)}
                            className="rounded border-gray-300"
                          />
                          <span>{s}</span>
                        </label>
                      ))}
                    </div>
                    <p className="text-xs text-gray-500 mt-1">
                      {todosLosSalones
                        ? 'Lo verán los alumnos de cualquier salón del curso.'
                        : salonesElegidos.length > 0
                          ? `Salones: ${salonesElegidos.join(', ')}`
                          : 'Marca uno o varios salones, o "Todos".'}
                    </p>
                  </>
                ) : (
                  <select
                    value={formData.salon} disabled={!formData.curso || formData.curso === TODOS || formData.curso === 'WELCOME'}
                    onChange={(e) => handleInputChange('salon', e.target.value)}
                    className="input w-full" required
                  >
                    {formData.curso === 'WELCOME' ? (
                      <option value="Salon 00">Salon 00</option>
                    ) : (
                      <>
                        <option value="">Seleccionar salón</option>
                        <option value={TODOS}>Todos</option>
                        {salonesDeCurso(formData.campaign, formData.curso).map(s => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </>
                    )}
                  </select>
                )}
              </div>
              {esGraduacion && formData.curso && formData.salon && (
                <div className="sm:col-span-2 rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm text-teal-900">
                  {graduacionPreview === null ? 'Calculando alumnos…' : graduacionPreview.total === 0
                    ? 'Con esta selección no hay alumnos del guía para convocar.'
                    : <>
                        Se agendarán <b>{graduacionPreview.total}</b> alumno(s) a este evento; si tienen otra clase a esa hora, <b>la graduación prevalece</b> y esa clase se cancela solo para ellos.
                        <span className="block text-xs text-teal-800 mt-1">
                          {graduacionPreview.salones.map(s => `${s.campaign ? s.campaign + ' · ' : ''}${s.tipoCurso} ${s.salon ?? ''} (${s.alumnos})`).join(' · ')}
                        </span>
                      </>}
                </div>
              )}
              {isEditMode && esGraduacion && gradConj && (
                <div className="sm:col-span-2 rounded-lg border border-violet-200 bg-violet-50 p-3 text-sm text-violet-900 space-y-2">
                  <div className="font-medium">Realizar junto con otras graduaciones</div>
                  {gradConj.grupo.length > 1 && (
                    <div>
                      <div className="text-xs text-violet-800 mb-1">Se realizan juntas ({gradConj.grupo.length}):</div>
                      <ul className="space-y-1">
                        {gradConj.grupo.map(g => (
                          <li key={g._id} className="flex items-center justify-between gap-2 text-xs bg-white/70 rounded px-2 py-1">
                            <span>{g.guia || 'Sin guía'} · {g.campaign} · {g.curso} {g.salon} · {g.convocados ?? 0} alumno(s){g._id === (editingEvent as any)._id ? ' (esta)' : ''}</span>
                            <button type="button" disabled={gradBusy} onClick={() => gradLlamar('DELETE', `?quitar=${g._id}`)}
                              className="text-red-600 hover:underline disabled:opacity-50">Separar</button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {gradConj.unibles.length > 0 ? (
                    <div>
                      <div className="text-xs text-violet-800 mb-1">
                        Unir otras graduaciones (del mismo guía o de otro). Pasan a la fecha, hora, duración y Zoom de ésta y las dicta el guía de ésta; sus alumnos no cambian:
                      </div>
                      <div className="max-h-36 overflow-y-auto space-y-1">
                        {gradConj.unibles.map(g => (
                          <label key={g._id} className="flex items-center gap-2 text-xs bg-white/70 rounded px-2 py-1 cursor-pointer">
                            <input type="checkbox" checked={gradSel.includes(g._id)}
                              onChange={e => setGradSel(prev => e.target.checked ? [...prev, g._id] : prev.filter(x => x !== g._id))} />
                            <span>{g.guia || 'Sin guía'} · {g.campaign} · {g.curso} {g.salon} · {g.convocados ?? 0} alumno(s) · {gradFmt(g)}</span>
                          </label>
                        ))}
                      </div>
                      <button type="button" disabled={gradBusy || gradSel.length === 0}
                        onClick={() => gradLlamar('POST', '', { eventIds: gradSel })}
                        className="mt-2 px-3 py-1.5 text-xs font-medium rounded-md text-white bg-violet-700 hover:bg-violet-800 disabled:opacity-50">
                        {gradBusy ? 'Uniendo…' : `Unir ${gradSel.length || ''} graduación(es)`}
                      </button>
                      <p className="text-[11px] text-violet-700 mt-1">Guarda antes los cambios de esta graduación: la unión usa la fecha y hora ya guardadas.</p>
                    </div>
                  ) : gradConj.grupo.length <= 1 && (
                    <p className="text-xs text-violet-800">No hay otras graduaciones próximas para unir.</p>
                  )}
                  {gradMsg && <p className={`text-xs ${gradMsg.ok ? 'text-green-700' : 'text-red-700'}`}>{gradMsg.text}</p>}
                </div>
              )}
              {/* Módulo (Sesión/Nivelación) — o Tipo=clubs (Taller). La graduación no lo lleva. */}
              {!esGraduacion && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">{esTaller ? 'Tipo *' : 'Módulo *'}</label>
                {esTaller ? (
                  <select
                    value={formData.tituloONivel}
                    disabled={!formData.curso || (!tallerSinLeccion && formData.curso === TODOS)}
                    onChange={(e) => setFormData(prev => ({ ...prev, tituloONivel: e.target.value }))}
                    className="input w-full" required
                  >
                    <option value="">
                      {tipoClubsOpciones.length ? 'Seleccionar tipo' : (formData.nombreEvento ? 'Sin clubs para esta lección' : 'Elige la lección primero')}
                    </option>
                    {tipoClubsOpciones.map(c => (<option key={c} value={c}>{c}</option>))}
                  </select>
                ) : (
                  <select
                    value={formData.tituloONivel} disabled={!formData.curso || formData.curso === TODOS}
                    onChange={(e) => {
                      const v = e.target.value
                      // WELCOME: la Lección es siempre 'Leccion 00' (se fija al elegir módulo).
                      if (v === TODOS) setFormData(prev => ({ ...prev, tituloONivel: TODOS, nombreEvento: TODOS }))
                      // INTRODUCTORIO: sesión sin lección que agenda sola a los alumnos activos del alcance.
                      else if (v === 'INTRODUCTORIO') setFormData(prev => ({ ...prev, tituloONivel: v, nombreEvento: 'Introductoria' }))
                      else setFormData(prev => ({ ...prev, tituloONivel: v, nombreEvento: prev.curso === 'WELCOME' ? 'Leccion 00' : '' }))
                    }}
                    className="input w-full" required
                  >
                    <option value="">Seleccionar módulo</option>
                    {formData.curso !== 'WELCOME' && <option value={TODOS}>Todos</option>}
                    {formData.curso !== 'WELCOME' && formData.evento === 'SESSION' && <option value="INTRODUCTORIO">INTRODUCTORIO</option>}
                    {currentModulos.map(m => (<option key={m.code} value={m.code}>{m.code}</option>))}
                  </select>
                )}
              </div>
              )}
              {/* Lección — el Taller no la lleva (es del curso, no de una lección) */}
              {!tallerSinLeccion && !esGraduacion && formData.tituloONivel !== 'INTRODUCTORIO' && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Lección *</label>
                {esTaller ? (
                  <select
                    value={formData.nombreEvento}
                    disabled={!formData.curso || formData.curso === TODOS}
                    onChange={(e) => setFormData(prev => ({ ...prev, nombreEvento: e.target.value, tituloONivel: '' }))}
                    className="input w-full" required
                  >
                    <option value="">Seleccionar lección</option>
                    <option value={TODOS}>Todas</option>
                    {todasLeccionesCurso.map(s => (<option key={s} value={s}>{s}</option>))}
                  </select>
                ) : (
                <select
                  value={formData.nombreEvento}
                  disabled={formData.curso === 'WELCOME' || !formData.tituloONivel || formData.tituloONivel === TODOS || formData.curso === TODOS}
                  onChange={(e) => handleInputChange('nombreEvento', e.target.value)}
                  className="input w-full" required
                >
                  {formData.curso === 'WELCOME' ? (
                    <option value="Leccion 00">Leccion 00</option>
                  ) : (
                    <>
                      <option value="">Seleccionar lección</option>
                      <option value={TODOS}>Todas</option>
                      {(currentModulos.find(m => m.code === formData.tituloONivel)?.steps || []).map(s => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </>
                  )}
                </select>
                )}
              </div>
              )}
              {/* Duración de la nivelación / graduación. Son 30 minutos por defecto; la
                  casilla la amplía a una hora. No aplica a los demás tipos,
                  que derivan su duración del horario del curso. */}
              {(formData.evento === 'NIVELACION' || formData.evento === 'GRADUACION') && (
                <div className="sm:col-span-2">
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formData.nivelacionUnaHora}
                      onChange={(e) => handleInputChange('nivelacionUnaHora', e.target.checked)}
                      className="mt-0.5 w-4 h-4 text-primary-600 rounded focus:ring-primary-500"
                    />
                    <span className="text-sm text-gray-700">
                      Ampliar a <b>1 hora</b>
                      <span className="block text-xs text-gray-500">
                        Sin marcar, {formData.evento === 'GRADUACION' ? 'la graduación' : 'la nivelación'} dura 30 minutos.
                      </span>
                    </span>
                  </label>
                </div>
              )}

              {/* Límite de Usuarios (la graduación lo toma de los convocados) */}
              {!esGraduacion && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Límite de Usuarios *</label>
                <input type="number" value={formData.limiteUsuarios} onChange={(e) => handleInputChange('limiteUsuarios', Number(e.target.value))} className="input w-full" min="1" max="100" required />
              </div>
              )}
            </div>

            {/* ── Bloque inferior: 1 columna ── */}
            {/* Guía (en Graduación va arriba, antes de los cursos) */}
            {!esGraduacion && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Guía *</label>
              <select value={formData.advisor} onChange={(e) => handleInputChange('advisor', e.target.value)} className="input w-full" required>
                <option value="">Seleccionar guía</option>
                {advisors.slice().sort((a, b) => {
                  const nameA = `${a.primerNombre} ${a.primerApellido}`.toLowerCase()
                  const nameB = `${b.primerNombre} ${b.primerApellido}`.toLowerCase()
                  return nameA.localeCompare(nameB)
                }).map((advisor) => (
                  <option key={advisor._id} value={advisor._id}>{advisor.primerNombre} {advisor.primerApellido}</option>
                ))}
              </select>
            </div>
            )}

            {/* Link Zoom */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Link de Zoom</label>
              <input type="url" value={formData.linkZoom} onChange={(e) => handleInputChange('linkZoom', e.target.value)} className="input w-full" placeholder="https://zoom.us/..." />
            </div>

            {/* Evento compartido entre niveles — sólo en CREAR */}
            {!isEditMode && !esGraduacion && (
              <div className="border border-indigo-200 bg-indigo-50/40 rounded-lg p-4">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="flex-1 min-w-[280px]">
                    <label className="flex items-center gap-2 text-sm font-medium text-gray-800 select-none">
                      <input
                        type="checkbox"
                        checked={compartidoActivo}
                        onChange={e => {
                          setCompartidoActivo(e.target.checked)
                          if (!e.target.checked) setCompartidoCon([])
                        }}
                        disabled={!compartibleHabilitado}
                        className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      Evento compartido entre cursos
                    </label>
                    <p className="text-xs text-gray-500 mt-1">
                      {compartibleHabilitado
                        ? `Crea la misma clase en hasta ${MAX_CURSOS_COMPARTIDOS - 1} cursos adicionales, cada uno con su salón y su lección (misma hora, guía y Zoom). Para el guía cuenta como 1 sola hora.`
                        : compartibleMotivo}
                    </p>
                  </div>
                </div>

                {compartidoActivo && compartibleHabilitado && (
                  <div className="mt-4 space-y-3">
                    {compartidoCon.map((c, idx) => {
                      const cursos = cursosDeCampania(c.campaign)
                      const salones = salonesDeCurso(c.campaign, c.curso)
                      const modulos = modulosDeCurso(c.curso)
                      const lecciones = esTaller ? leccionesDeCurso(c.curso) : leccionesDeModulo(c.curso, c.modulo)
                      return (
                        <div key={idx} className="rounded-lg border border-indigo-200 bg-white p-3">
                          <div className="flex items-center justify-between mb-2">
                            <span className="text-xs font-semibold text-indigo-800">Curso adicional #{idx + 1}</span>
                            <button type="button" onClick={() => quitarCursoCompartido(idx)}
                              className="text-xs text-red-600 hover:text-red-800" title="Quitar este curso del grupo">✕ Quitar</button>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <div>
                              <label className="block text-xs text-gray-600 mb-1">Campaña</label>
                              <select value={c.campaign} onChange={e => actualizarCursoCompartido(idx, { campaign: e.target.value })} className="input w-full">
                                <option value="">— Campaña —</option>
                                {campaniasDisponibles.map(cp => <option key={cp} value={cp}>{cp}</option>)}
                              </select>
                            </div>
                            <div>
                              <label className="block text-xs text-gray-600 mb-1">Curso *</label>
                              <select value={c.curso} onChange={e => actualizarCursoCompartido(idx, { curso: e.target.value })} className="input w-full">
                                <option value="">— Curso —</option>
                                {cursos.map(cu => <option key={cu} value={cu}>{cu}</option>)}
                              </select>
                            </div>
                            <div>
                              <label className="block text-xs text-gray-600 mb-1">Salón</label>
                              <select value={c.salon} onChange={e => actualizarCursoCompartido(idx, { salon: e.target.value })} className="input w-full" disabled={!c.curso}>
                                <option value="">— Salón —</option>
                                {salones.map(sa => <option key={sa} value={sa}>{sa}</option>)}
                              </select>
                            </div>
                            {!esTaller && (
                              <div>
                                <label className="block text-xs text-gray-600 mb-1">Módulo</label>
                                <select value={c.modulo} onChange={e => actualizarCursoCompartido(idx, { modulo: e.target.value })} className="input w-full" disabled={!c.curso}>
                                  <option value="">— Módulo —</option>
                                  {modulos.map(m => <option key={m.code} value={m.code}>{m.code}</option>)}
                                </select>
                              </div>
                            )}
                            {!tallerSinLeccion && (
                            <div>
                              <label className="block text-xs text-gray-600 mb-1">Lección</label>
                              <select value={c.leccion} onChange={e => actualizarCursoCompartido(idx, { leccion: e.target.value })}
                                className="input w-full" disabled={!c.curso || (!esTaller && !c.modulo)}>
                                <option value="">— Lección —</option>
                                {esTaller && <option value={TODOS}>Todas</option>}
                                {lecciones.map(le => <option key={le} value={le}>{le}</option>)}
                              </select>
                            </div>
                            )}
                          </div>
                          {destinosUsados.size < compartidoCon.length + 1 && (
                            <p className="text-[11px] text-red-600 mt-1">Este destino ya está en el grupo — cambia curso o salón.</p>
                          )}
                        </div>
                      )
                    })}
                    {compartidoCon.length < MAX_CURSOS_COMPARTIDOS - 1 && (
                      <button type="button" onClick={agregarCursoCompartido}
                        className="text-xs text-indigo-700 hover:text-indigo-900 font-medium">
                        + Agregar curso ({compartidoCon.length + 1} de {MAX_CURSOS_COMPARTIDOS - 1})
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Banner informativo en EDIT de evento compartido */}
            {isEditMode && (editingEvent as any)?.eventoCompartidoId && (
              <div className="border-l-4 border-indigo-500 bg-indigo-50 rounded-r-lg p-3 text-sm text-indigo-900">
                <strong>🔗 Evento compartido entre cursos.</strong> Los cambios en
                advisor, hora, link de Zoom u observaciones se propagarán a los demás
                eventos del grupo. Curso y lección se mantienen por evento.
              </div>
            )}

            {/* Observaciones */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Observaciones
              </label>
              <textarea
                value={formData.observaciones}
                onChange={(e) => handleInputChange('observaciones', e.target.value)}
                className="input w-full"
                rows={3}
                placeholder="Notas adicionales sobre el evento"
              />
            </div>

            {/* Buttons */}
            <div className="flex justify-end gap-3 pt-6 border-t border-gray-200">
              <button
                type="button"
                onClick={onClose}
                className="btn btn-secondary"
                disabled={loading}
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={loading}
              >
                {loading ? (
                  <div className="flex items-center gap-2">
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div>
                    {editingEvent ? 'Actualizando...' : 'Creando...'}
                  </div>
                ) : (
                  editingEvent ? 'Actualizar Evento' : 'Crear Evento'
                )}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Modal de confirmación de cambio de advisor (Ctrl Horas hook) */}
      {/* RECUPERACIÓN: confirmar a quién se agenda */}
      {pendingRecuperacion && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black bg-opacity-60">
          <div className="bg-white rounded-lg max-w-lg w-full p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-gray-900 mb-1">Agendar la recuperación</h3>
            <p className="text-sm text-gray-600 mb-4">
              {formData.curso} · Salón {formData.salon} · {formData.campaign}
            </p>

            {pendingRecuperacion.alumnos.length === 0 ? (
              <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-3 mb-4">
                Este salón no tiene alumnos con cupo activo. La recuperación se creará vacía y
                podrás inscribir a mano desde el evento.
              </p>
            ) : (
              <>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-sm text-gray-700">
                    <strong>{Object.values(recuSeleccion).filter(Boolean).length}</strong> de{' '}
                    {pendingRecuperacion.alumnos.length} alumno(s)
                  </span>
                  <div className="flex gap-2">
                    <button type="button" className="text-xs text-blue-600 hover:underline"
                      onClick={() => { const s: Record<string, boolean> = {}; pendingRecuperacion.alumnos.forEach(a => { s[a.academicaId] = true }); setRecuSeleccion(s) }}>
                      Marcar todos
                    </button>
                    <button type="button" className="text-xs text-gray-500 hover:underline"
                      onClick={() => setRecuSeleccion({})}>
                      Ninguno
                    </button>
                  </div>
                </div>
                <div className="border border-gray-200 rounded-md max-h-64 overflow-y-auto divide-y divide-gray-100 mb-4">
                  {pendingRecuperacion.alumnos.map(a => (
                    <label key={a.academicaId} className="flex items-center gap-3 px-3 py-2 hover:bg-gray-50 cursor-pointer">
                      <input type="checkbox" className="h-4 w-4"
                        checked={!!recuSeleccion[a.academicaId]}
                        onChange={e => setRecuSeleccion(prev => ({ ...prev, [a.academicaId]: e.target.checked }))} />
                      <span className="flex-1 text-sm text-gray-900">{a.nombre}</span>
                      <span className="text-xs text-gray-500 tabular-nums">{a.numeroId}</span>
                    </label>
                  ))}
                </div>
              </>
            )}

            <div className="flex justify-end gap-3">
              <button type="button" onClick={() => setPendingRecuperacion(null)}
                className="px-4 py-2 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 text-sm">
                Cancelar
              </button>
              <button type="button"
                onClick={() => {
                  const ids = Object.entries(recuSeleccion).filter(([, v]) => v).map(([k]) => k)
                  const data = { ...pendingRecuperacion.eventData, agendarAlumnos: ids }
                  setPendingRecuperacion(null)
                  onSave(data)
                }}
                className="px-4 py-2 bg-rose-600 text-white rounded-md hover:bg-rose-700 text-sm font-medium">
                Crear y agendar ({Object.values(recuSeleccion).filter(Boolean).length})
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingAdvisorChange && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black bg-opacity-60">
          <div className="bg-white rounded-lg max-w-md w-full p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-gray-900 mb-3 flex items-center gap-2">
              ⚠️ Confirmar cambio de guía
            </h3>
            <p className="text-sm text-gray-700 mb-4">
              Esta acción registrará en el historial de <strong>{pendingAdvisorChange.oldAdvisorName}</strong> que
              la sesión fue cancelada para él/ella y se reasigna a <strong>{pendingAdvisorChange.newAdvisorName}</strong>.
              Las notas (Time Out y observaciones) que haya escrito el guía anterior quedarán congeladas en su historial.
            </p>
            <label className="flex items-start gap-2 mb-3 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmReassignChecked}
                onChange={(e) => setConfirmReassignChecked(e.target.checked)}
                className="mt-0.5 rounded border-gray-300 text-yellow-600 focus:ring-yellow-500"
              />
              <span className="text-sm text-gray-800">
                Confirmo: <strong>{pendingAdvisorChange.oldAdvisorName}</strong> canceló la sesión y se reasigna a <strong>{pendingAdvisorChange.newAdvisorName}</strong>
              </span>
            </label>
            {/* Restructuración: skip ADVISOR_EVENT_LOG — mismo patrón que el
                modal de Cancelar Evento. Útil para fix de planificación
                donde el advisor original NO canceló realmente. */}
            <label className="flex items-start gap-2 mb-4 cursor-pointer">
              <input
                type="checkbox"
                checked={reassignSkipLog}
                onChange={(e) => setReassignSkipLog(e.target.checked)}
                className="mt-0.5 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
              />
              <span className="text-sm text-gray-800">
                Restructuración
                <span className="block text-xs text-gray-500 mt-0.5">
                  La reasignación se aplica pero <strong>NO queda registro</strong> en Ctrl Horas del guía original.
                </span>
              </span>
            </label>
            <div className="mb-4">
              <label htmlFor="reassign-motivo" className="block text-xs font-medium text-gray-700 mb-1">
                Motivo (opcional)
              </label>
              <textarea
                id="reassign-motivo"
                value={reassignMotivo}
                onChange={(e) => setReassignMotivo(e.target.value)}
                rows={2}
                className="w-full border border-gray-300 rounded px-3 py-1.5 text-sm"
                placeholder="Ej: el guía original tuvo un imprevisto familiar"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={cancelAdvisorReassignment}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded hover:bg-gray-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmAdvisorReassignment}
                disabled={!confirmReassignChecked}
                className="px-4 py-2 text-sm font-semibold text-white bg-yellow-600 rounded hover:bg-yellow-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Confirmar reasignación
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal BLOQUEANTE: el evento tiene inscritos y se intentó cambiar
          nivel/step. Sólo permite Salir — el admin debe primero cancelar
          las inscripciones o crear un evento nuevo con el nivel correcto. */}
      {nivelChangeBlocked && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black bg-opacity-60">
          <div className="bg-white rounded-lg max-w-md w-full p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-gray-900 mb-3 flex items-center gap-2">
              🚫 La clase ya se dictó
            </h3>
            <p className="text-sm text-gray-700 mb-4">
              <strong>{nivelChangeBlocked.inscritos}</strong> estudiante(s) ya tienen asistencia registrada
              en este evento. Cambiar la lección dejaría su historial apuntando a una que no cursaron.
            </p>
            <div className="bg-gray-50 border border-gray-200 rounded p-3 mb-4 text-sm">
              <div className="text-gray-500 text-xs">Cambio intentado</div>
              <div className="font-medium text-gray-900">
                {nivelChangeBlocked.oldLabel} → {nivelChangeBlocked.newLabel}
              </div>
            </div>
            <p className="text-xs text-gray-500 mb-4">
              Crea un evento nuevo con la lección correcta. Un evento que todavía no se dicta sí se puede corregir, aunque tenga inscritos.
            </p>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setNivelChangeBlocked(null)}
                className="px-4 py-2 text-sm font-medium text-white bg-gray-700 rounded hover:bg-gray-800"
              >
                Salir
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de confirmación de cambio de nivel/step — se llega aquí cuando
          NADIE cursó la clase todavía. Puede haber inscritos: sus agendamientos
          se actualizan con la lección nueva, y el modal lo dice. */}
      {pendingNivelChange && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black bg-opacity-60">
          <div className="bg-white rounded-lg max-w-md w-full p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-gray-900 mb-3 flex items-center gap-2">
              ⚠️ Confirmar cambio de nivel
            </h3>
            <p className="text-sm text-gray-700 mb-4">
              Vas a cambiar el nivel/step del evento. Esta acción <strong>NO queda registrada</strong>
              en Ctrl Horas (no es una cancelación para el guía).
            </p>
            <div className="bg-gray-50 border border-gray-200 rounded p-3 mb-4 text-sm space-y-2">
              <div>
                <div className="text-gray-500 text-xs">Antes</div>
                <div className="font-medium text-gray-900">{pendingNivelChange.oldLabel}</div>
              </div>
              <div>
                <div className="text-gray-500 text-xs">Después</div>
                <div className="font-medium text-blue-700">{pendingNivelChange.newLabel}</div>
              </div>
            </div>
            {pendingNivelChange.inscritos > 0 ? (
              <p className="text-xs text-amber-700 mb-4">
                Hay <strong>{pendingNivelChange.inscritos}</strong> estudiante(s) inscrito(s), pero
                ninguno tiene asistencia registrada: la clase todavía no se dictó. Sus
                agendamientos quedarán con la lección nueva.
              </p>
            ) : (
              <p className="text-xs text-emerald-700 mb-4">
                ✓ Evento sin inscritos — el cambio es seguro.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={cancelNivelChange}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded hover:bg-gray-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmNivelChange}
                className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 rounded hover:bg-blue-700"
              >
                Confirmar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}