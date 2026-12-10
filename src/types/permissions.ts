/**
 * Sistema de Permisos - LGS Admin Panel
 * Tipos y definiciones para el control de acceso basado en roles
 */

// ============================================================================
// TIPOS BASE
// ============================================================================

/**
 * Módulos principales de la aplicación
 */
export enum Module {
  PERSON = 'PERSON',
  STUDENT = 'STUDENT',
  ACADEMICO = 'ACADEMICO',
  INFORMES = 'INFORMES',
  SERVICIO = 'SERVICIO',
  COMERCIAL = 'COMERCIAL',
  APROBACION = 'APROBACION',
  MANTENIMIENTO = 'MANTENIMIENTO',
  RECAUDOS = 'RECAUDOS',
}

/**
 * Roles disponibles en el sistema
 */
export enum Role {
  SUPER_ADMIN = 'SUPER_ADMIN',
  ADMIN = 'ADMIN',
  // MOSAICO: el rol "advisor" se llama GUIA. La key del enum se mantiene (ADVISOR)
  // para no tocar las ~refs Role.ADVISOR; solo cambia el valor (igual que RECAUDOS_ASIST='RECAUDOS_ASESOR').
  ADVISOR = 'GUIA',
  COMERCIAL = 'COMERCIAL',
  APROBADOR = 'APROBADOR',
  APROBACION_GESTOR = 'APROBACION_GESTOR',
  APROBACION_CONTRATOS = 'APROBACION_CONTRATOS',
  TALERO = 'TALERO',
  FINANCIERO = 'FINANCIERO',
  SERVICIO = 'SERVICIO',
  SERVICIO_ASIST = 'SERVICIO_ASIST',
  SERVICIO_JEFE = 'SERVICIO_JEFE',
  RECAUDOS_ASIST = 'RECAUDOS_ASESOR',
  RECAUDOS_JEFE = 'RECAUDOS_JEFE',
  READONLY = 'READONLY',
  COORDINADOR_ACADEMICO = 'COORDINADOR_ACADEMICO',
  ACADEMICO_JEFE = 'ACADEMICO_JEFE',
  ADMINISTRACION_JEFE = 'ADMINISTRACION_JEFE',
  ESTUDIANTE = 'ESTUDIANTE',
}

// ============================================================================
// PERMISOS POR MÓDULO
// ============================================================================

/**
 * Permisos del módulo PERSON (Endpoint /person/)
 */
export enum PersonPermission {
  DESCARGAR_CONTRATO = 'PERSON.INFO.DESCARGAR_CONTRATO',
  VER_CONTRATO = 'PERSON.INFO.VER_CONTRATO',
  // Botón "Seguimiento": la bitácora del contrato (quién hizo qué y cuándo).
  SEGUIMIENTO = 'PERSON.INFO.SEGUIMIENTO',
  /** Notas Comercial del contrato (columna del Libro de Producción y ventana de la ficha): ver. */
  NOTA_COMERCIAL_VER = 'PERSON.INFO.NOTA_COMERCIAL_VER',
  /** Notas Comercial: agregar (hoy Aprobación). */
  NOTA_COMERCIAL_AGREGAR = 'PERSON.INFO.NOTA_COMERCIAL_AGREGAR',
  SEGUIMIENTO_COMENTAR = 'PERSON.INFO.SEGUIMIENTO_COMENTAR',
  /** Etiqueta "Sobre la aprobación" en un comentario del Seguimiento (equipo de Aprobación). */
  SEGUIMIENTO_SOBRE_APROBACION = 'PERSON.INFO.SEGUIMIENTO_SOBRE_APROBACION',
  /** Etiqueta "Para aprobación" (directores comerciales; el ejecutivo del contrato la tiene en los suyos). */
  SEGUIMIENTO_PARA_APROBACION = 'PERSON.INFO.SEGUIMIENTO_PARA_APROBACION',
  RESUMEN = 'PERSON.INFO.RESUMEN',
  VER_DOCUMENTACION = 'PERSON.INFO.VER_DOCUMENTACION',
  ADICION_DOCUMENTACION = 'PERSON.INFO.ADICION_DOCUMENTACION',
  ELIMINAR_DOCUMENTACION = 'PERSON.INFO.ELIMINAR_DOCUMENTACION',
  CAMBIO_CELULAR = 'PERSON.INFO.CAMBIO_CELULAR',
  CAMBIAR_ESTADO = 'PERSON.INFO.CAMBIAR_ESTADO',
  MODIFICAR = 'PERSON.INFO.MODIFICAR',
  AGREGAR_BENEFICIARIO = 'PERSON.INFO.AGREGAR_BENEFICIARIO',
  WHATSAPP = 'PERSON.INFO.WHATSAPP',
  ELIMINAR = 'PERSON.INFO.ELIMINAR',
  ASIGNAR_GESTOR_RECAUDO = 'PERSON.FINANCIERA.ASIGNAR_GESTOR_RECAUDO',
  CAMBIO_ESTADO_CARTERA  = 'PERSON.FINANCIERA.CAMBIO_ESTADO_CARTERA',
  MARCAR_OPCIONAL        = 'PERSON.FINANCIERA.MARCAR_OPCIONAL',
  RESUMEN_FINANCIERO_VER = 'PERSON.FINANCIERA.RESUMEN_VER',
  INFO_PAGOS_VER         = 'PERSON.FINANCIERA.INFO_PAGOS_VER',
  PAGOS_VER              = 'PERSON.FINANCIERA.PAGOS_VER',
  PAGOS_REGISTRAR        = 'PERSON.FINANCIERA.PAGOS_REGISTRAR',
  PAGOS_EDITAR           = 'PERSON.FINANCIERA.PAGOS_EDITAR',
  PAGOS_VALIDAR          = 'PERSON.FINANCIERA.PAGOS_VALIDAR',
  PAGOS_ELIMINAR         = 'PERSON.FINANCIERA.PAGOS_ELIMINAR',
  PAGOS_RECIBO           = 'PERSON.FINANCIERA.PAGOS_RECIBO',
  PAGOS_FACTURAR         = 'PERSON.FINANCIERA.PAGOS_FACTURAR',
  /** Facturar con el número "ADMIN" (sin número propio), en bloque o en la fila. */
  PAGOS_FACTURAR_ADMIN   = 'PERSON.FINANCIERA.PAGOS_FACTURAR_ADMIN',
  /** "Leer recibo" en Verificación Inscripción: la IA lee el comprobante y el gestor corrige. */
  LEER_RECIBO            = 'PERSON.FINANCIERA.LEER_RECIBO',
  ESTADO_CUENTA          = 'PERSON.FINANCIERA.ESTADO_CUENTA',
  /** Botón "Pago Especial": pago de un titular con varias matrículas (y, después, la penalidad). */
  PAGO_ESPECIAL          = 'PERSON.FINANCIERA.PAGO_ESPECIAL',
  /** Pago Especial › Última Penalidad: activar y aprobar el plan del 30% del saldo. */
  PAGO_ESPECIAL_PENALIDAD = 'PERSON.FINANCIERA.PAGO_ESPECIAL_PENALIDAD',
  /** Pago Especial › Última Penalidad: cancelar el plan y volver al plan inicial (jefatura). */
  PAGO_ESPECIAL_CANCELAR_PENALIDAD = 'PERSON.FINANCIERA.PAGO_ESPECIAL_CANCELAR_PENALIDAD',

  // Legacy permissions (keeping for backward compatibility)
  ACTIVAR_DESACTIVAR = 'PERSON.ADMIN.ACTIVAR_DESACTIVAR',
  APROBAR = 'PERSON.ADMIN.APROBAR',
}

/**
 * Permisos del módulo STUDENT (Endpoint /student/[id])
 */
export enum StudentPermission {
  // Globales
  ENVIAR_MENSAJE = 'STUDENT.GLOBAL.ENVIAR_MENSAJE',
  GUARDAR_PLANTILLA = 'STUDENT.GLOBAL.GUARDAR_PLANTILLA',
  CONSULTA_CONTRATO = 'STUDENT.GLOBAL.CONSULTA_CONTRATO',
  GENERAR_ESTADO_CUENTA = 'STUDENT.GLOBAL.GENERAR_ESTADO_CUENTA',
  /** Botón «Perfil» de /student: edita los datos personales y la foto del alumno. */
  EDITAR_PERFIL = 'STUDENT.GLOBAL.EDITAR_PERFIL',

  // Academia
  VER_ASISTENCIA = 'STUDENT.ACADEMIA.VER_ASISTENCIA',
  NIVELACION_HISTORIAL = 'STUDENT.ACADEMIA.NIVELACION_HISTORIAL',
  CAMBIO_ACADEMICO = 'STUDENT.ACADEMIA.CAMBIO_ACADEMICO',
  BUSQUEDA_LECCION = 'STUDENT.ACADEMIA.BUSQUEDA_LECCION',
  TABLA_FILTROS = 'STUDENT.ACADEMIA.TABLA_FILTROS',
  TABLA_DESCARGAR = 'STUDENT.ACADEMIA.TABLA_DESCARGAR',
  COMO_VOY = 'STUDENT.ACADEMIA.COMO_VOY',
  EVALUACION = 'STUDENT.ACADEMIA.EVALUACION',
  // Las dos cajas de texto del modal "Detalles de la Clase" se controlan en DOS
  // niveles: el permiso base deja VER la caja (sólo lectura) y el `…_EDITAR`
  // deja escribir en ella. Antes la edición estaba clavada por rol
  // (SUPER_ADMIN/COORDINADOR_ACADEMICO), así que cambiar permisos no la movía.
  ANOTACION_ADVISOR = 'STUDENT.ACADEMIA.ANOTACION_ADVISOR',
  ANOTACION_ADVISOR_EDITAR = 'STUDENT.ACADEMIA.ANOTACION_ADVISOR.EDITAR',
  COMENTARIOS_ESTUDIANTE = 'STUDENT.ACADEMIA.COMENTARIOS_ESTUDIANTE',
  COMENTARIOS_ESTUDIANTE_EDITAR = 'STUDENT.ACADEMIA.COMENTARIOS_ESTUDIANTE.EDITAR',
  ELIMINAR_EVENTO = 'STUDENT.ACADEMIA.ELIMINAR_EVENTO',
  AGENDAR_CLASE = 'STUDENT.ACADEMIA.AGENDAR_CLASE',
  MARCAR_STEP = 'STUDENT.ACADEMIA.MARCAR_STEP',
  APROBAR_WELCOME = 'STUDENT.ACADEMIA.APROBAR_WELCOME',
  MOVIMIENTO_ACADEMICO = 'STUDENT.ACADEMIA.MOVIMIENTO_ACADEMICO',

  // Contrato
  CONSULTA = 'STUDENT.CONTRATO.CONSULTA',
  ACTIVAR_HOLD = 'STUDENT.CONTRATO.ACTIVAR_HOLD',
  EXTENDER_VIGENCIA = 'STUDENT.CONTRATO.EXTENDER_VIGENCIA',

  // Financiera
  GENERAR_ESTADO = 'STUDENT.FINANCIERA.GENERAR_ESTADO',
  REGISTRAR_PAGO = 'STUDENT.FINANCIERA.REGISTRAR_PAGO',
  ENVIO_RECORDATORIO = 'STUDENT.FINANCIERA.ENVIO_RECORDATORIO',

  // Panel del estudiante (vista propia del alumno, rol ESTUDIANTE)
  PANEL_VER_VIDEO = 'STUDENT.PANEL.VER_VIDEO',
  // Botón "Seguimiento" de las cajas Entrenamientos/Evaluaciones: abre el historial
  // del propio alumno (último resultado por cuestionario, detalle imprimible y
  // presentación de los que le queden pendientes).
  PANEL_SEGUIMIENTO = 'STUDENT.PANEL.SEGUIMIENTO',
}

/**
 * Permisos del módulo ACADEMICO (Menú Académico)
 */
export enum AcademicoPermission {
  // Agenda Sesiones
  VER_CALENDARIO = 'ACADEMICO.AGENDA.VER_CALENDARIO',
  VER_AGENDA = 'ACADEMICO.AGENDA.VER_AGENDA',
  CALENDARIO_VER = 'ACADEMICO.AGENDA.CALENDARIO_VER',
  LISTA_VER = 'ACADEMICO.AGENDA.LISTA_VER',
  FILTRO = 'ACADEMICO.AGENDA.FILTRO',
  NUEVO_EVENTO = 'ACADEMICO.AGENDA.NUEVO_EVENTO',
  EXPORTAR_CSV = 'ACADEMICO.AGENDA.EXPORTAR_CSV',
  EDITAR = 'ACADEMICO.AGENDA.EDITAR',
  ELIMINAR = 'ACADEMICO.AGENDA.ELIMINAR',
  CREAR_EVENTO = 'ACADEMICO.AGENDA.CREAR_EVENTO',
  VER_AGENDA_ACADEMICA = 'ACADEMICO.AGENDA.VER_AGENDA_ACADEMICA',
  // Agendar por encima del cupo del evento. Es aparte de poder agendar: pasarse
  // del límite es una excepción que alguien autoriza y queda registrada.
  SOBRECUPO_AUTORIZAR = 'ACADEMICO.AGENDA.SOBRECUPO',
  IR_A_SESION = 'ACADEMICO.SESION.IR_A_SESION',
  // Botón "Actividad IA" de /sesion/[id]: genera la actividad del grupo y la
  // envía por WhatsApp a los apoderados de los inscritos.
  SESION_ACTIVIDAD_IA = 'ACADEMICO.SESION.ACTIVIDAD_IA',
  // Marcar/corregir asistencia SIN la ventana del guía (antes de +15 min, pasadas las
  // 24 h, o con la sesión ya cerrada). Sin él, sólo el guía del evento, dentro de su ventana.
  ASISTENCIA_CORREGIR = 'ACADEMICO.ASISTENCIA.CORREGIR',

  // Agenda Académica
  VER = 'ACADEMICO.ACADEMICA.VER',
  AGENDAMIENTO = 'ACADEMICO.ACADEMICA.AGENDAMIENTO',
  ACADEMICA_EXPORTAR_CSV = 'ACADEMICO.ACADEMICA.EXPORTAR_CSV',
  ESTADISTICAS = 'ACADEMICO.ACADEMICA.ESTADISTICAS',
  EXPORTAR_STATS_CSV = 'ACADEMICO.ACADEMICA.EXPORTAR_STATS_CSV',

  // Advisor / Guía
  LISTA_ADVISORS_VER = 'ACADEMICO.ADVISOR.LISTA_VER',
  ADVISOR_VER_ENLACE = 'ACADEMICO.ADVISOR.VER_ENLACE',
  AGREGAR = 'ACADEMICO.ADVISOR.AGREGAR',
  ESTADISTICA = 'ACADEMICO.ADVISOR.ESTADISTICA',
  GUIA_EDITAR = 'ACADEMICO.GUIA.EDITAR', // editar info del guía (ver = LISTA_ADVISORS_VER)
  GUIA_ACTIVAR = 'ACADEMICO.GUIA.ACTIVAR', // activar / desactivar al guía (y su acceso)

  // Material
  ACTUALIZAR_MATERIAL = 'ACADEMICO.MATERIAL.ACTUALIZAR',

  // Control Horas
  CONTROL_HORAS_VER = 'ACADEMICO.CONTROL_HORAS.VER',
  // Permite seleccionar/cambiar de advisor en Ctrl Horas (ver el de otros,
  // no sólo el propio). SUPER_ADMIN/ADMIN lo tienen implícito.
  CONTROL_HORAS_VER_TODOS = 'ACADEMICO.CONTROL_HORAS.VER_TODOS',

  // Panel del guía — "Mis alumnos por curso" (/panel-advisor/alumnos).
  // VER: el guía ve sus propios cursos. VER_TODOS: elegir el panel de cualquier
  // guía (Coordinación). SUPER_ADMIN/ADMIN lo tienen implícito.
  PANEL_ALUMNOS_VER = 'ACADEMICO.PANEL_ALUMNOS.VER',
  PANEL_ALUMNOS_VER_TODOS = 'ACADEMICO.PANEL_ALUMNOS.VER_TODOS',
  PANEL_ALUMNOS_RESETEAR_EVALUACION = 'ACADEMICO.PANEL_ALUMNOS.RESETEAR_EVALUACION',

  // Evaluaciones Jump (Bot Tutor) — revisar/aprobar reportes del bot
  JUMP_EVAL_REVISAR = 'ACADEMICO.JUMP_EVAL.REVISAR',

  // Performance Evaluation — dashboard de evaluaciones de estudiantes a advisors
  PERFORMANCE_EVAL_VER         = 'ACADEMICO.PERFORMANCE_EVAL.VER',
  PERFORMANCE_EVAL_EXPORTAR    = 'ACADEMICO.PERFORMANCE_EVAL.EXPORTAR',
  PERFORMANCE_EVAL_POR_ADVISOR = 'ACADEMICO.PERFORMANCE_EVAL.POR_ADVISOR',

  // Sesiones sin gestión — backlog de eventos pasados sin cerrar
  SESIONES_SIN_GESTION_VER   = 'ACADEMICO.SESIONES_SIN_GESTION.VER',
  SESIONES_SIN_GESTION_CERRAR = 'ACADEMICO.SESIONES_SIN_GESTION.CERRAR',

  // Reporte Académico sin gestión — salones que no cerraron su informe semanal
  RPT_ACADEMICO_SIN_GESTION_VER = 'ACADEMICO.RPT_ACADEMICO_SIN_GESTION.VER',

  // Procesos sin gestión — columna "Autoriza": deja que el guía gestione lo vencido
  PROCESOS_SIN_GESTION_AUTORIZAR = 'ACADEMICO.PROCESOS_SIN_GESTION.AUTORIZAR',

  // Admin Events — eventos administrativos del advisor (Training/Support/...)
  ADMIN_EVENTS_GESTIONAR  = 'ACADEMICO.ADMIN_EVENTS.GESTIONAR',  // crear/editar/eliminar
  ADMIN_EVENTS_REGISTRAR  = 'ACADEMICO.ADMIN_EVENTS.REGISTRAR',  // advisor registra timeout+notas
  ADMIN_EVENTS_VER_TODOS  = 'ACADEMICO.ADMIN_EVENTS.VER_TODOS',  // ver de cualquier advisor
  // Asignación Horas Administrativas — horas que nacen registradas y cuentan solas
  HORAS_ADMIN_ASIGNAR     = 'ACADEMICO.HORAS_ADMIN.ASIGNAR',
  // Pestaña «Vacaciones»: programa las semanas de vacaciones de los guías (suspende la tabla automática)
  HORAS_ADMIN_VACACIONES  = 'ACADEMICO.HORAS_ADMIN.VACACIONES',
  // Aviso «horas perdidas por informes sin cerrar» en el Control de Horas del GUÍA (se habilita con Coordinación)
  HORAS_ADMIN_VER_PERDIDAS = 'ACADEMICO.HORAS_ADMIN.VER_PERDIDAS',

  // Crea Campaña — gestión de campañas/cursos (CURSOS_CAMPAIGN)
  CAMPANA_CREAR = 'ACADEMICO.CAMPANA.CREAR',
  // Campañas › Ajuste Cursos: cerrar un curso antes de tiempo (borra sus clases
  // futuras) o ampliarlo (agrega clases). Aparte de CREAR porque el cierre borra.
  CAMPANA_AJUSTAR = 'ACADEMICO.CAMPANA.AJUSTAR',
  // Catálogo de horarios por tipo de curso (Académico › Horarios): agregar y
  // desactivar. El catálogo sólo llena el desplegable de Campañas.
  HORARIOS_GESTION = 'ACADEMICO.HORARIOS.GESTION',
  TIPOS_CURSO_GESTION = 'ACADEMICO.TIPOS_CURSO.GESTION',
  // Académico › Mantenimiento › Ajuste masivo: el Ajuste Lecciones de la ficha
  // aplicado a todo un salón (sólo hacia adelante).
  AJUSTE_MASIVO = 'ACADEMICO.AJUSTE_MASIVO.APLICAR',

  // Académico › Gestión Cursos: tres consultas (sólo lectura) para vigilar que los
  // cursos no se vacíen y que no haya desbalance entre guías.
  GESTION_CURSOS_AUSENCIAS   = 'ACADEMICO.GESTION_CURSOS.AUSENCIAS',
  GESTION_CURSOS_SEGUIMIENTO = 'ACADEMICO.GESTION_CURSOS.SEGUIMIENTO',
  GESTION_CURSOS_CURSO_GUIA  = 'ACADEMICO.GESTION_CURSOS.CURSO_GUIA',
  GESTION_CURSOS_EXPORTAR    = 'ACADEMICO.GESTION_CURSOS.EXPORTAR',

  // Lista de Usuarios — reporte de estudiantes (Académico › Guías)
  LISTA_USUARIOS_VER      = 'ACADEMICO.LISTA_USUARIOS.VER',
  LISTA_USUARIOS_EXPORTAR = 'ACADEMICO.LISTA_USUARIOS.EXPORTAR',
  LISTA_USUARIOS_EDITAR   = 'ACADEMICO.LISTA_USUARIOS.EDITAR',

  // Casos Usuarios — módulo de Casos de Atención (Académico). El rol GUIA sólo
  // ve los casos que él mismo reportó; los demás roles ven todos.
  CASOS_USUARIOS_VER = 'ACADEMICO.CASOS_USUARIOS.VER',
  CASOS_USUARIOS_ADICIONAR = 'ACADEMICO.CASOS_USUARIOS.ADICIONAR', // botón "+ Adicionar caso"

  // Evaluaciones — resultados de evaluaciones/cuestionarios por curso (Académico)
  EVALUACIONES_VER = 'ACADEMICO.EVALUACIONES.VER',

  // Entrenamientos — misma pantalla que Evaluaciones pero sobre los módulos
  // "Entrenamiento NN". Permiso aparte para poder darle uno sin el otro.
  ENTRENAMIENTOS_VER = 'ACADEMICO.ENTRENAMIENTOS.VER',

  // Ver Evaluación / Ver Entrenamiento — el CONTENIDO de los cuestionarios de un
  // curso, tal como lo ve el alumno (con opción de mostrar las respuestas).
  // Aparte de los de resultados: ver el examen no es ver las notas.
  VER_EVALUACION = 'ACADEMICO.VER_EVALUACION.VER',
  VER_ENTRENAMIENTO = 'ACADEMICO.VER_ENTRENAMIENTO.VER',

  // Reporte Académico — consolidado semanal de métricas por salón (Académico › Guías)
  REPORTE_ACADEMICO_VER = 'ACADEMICO.REPORTE_ACADEMICO.VER',
  REPORTE_ACADEMICO_PDF = 'ACADEMICO.REPORTE_ACADEMICO.PDF',             // imprimir / generar PDF del salón
  REPORTE_ACADEMICO_INDIVIDUAL = 'ACADEMICO.REPORTE_ACADEMICO.INDIVIDUAL', // informe por estudiante + enviar WhatsApp
  REPORTE_ACADEMICO_REVISAR = 'ACADEMICO.REPORTE_ACADEMICO.REVISAR',       // revisar el informe que cerró el Guía y darle el cierre definitivo

  // Refuerzo de Sesiones (antes "Solicitud de Sesiones" / Repetir Lección).
  // Los códigos NO se renombran: sólo cambió la etiqueta del menú, y renombrarlos
  // obligaría a re-sembrar los roles que ya los tienen.
  SOLICITUD_SESIONES_VER      = 'ACADEMICO.SOLICITUD_SESIONES.VER',
  SOLICITUD_SESIONES_GESTION  = 'ACADEMICO.SOLICITUD_SESIONES.GESTION',
  SOLICITUD_SESIONES_EXPORTAR = 'ACADEMICO.SOLICITUD_SESIONES.EXPORTAR',

  // Suspender Sesiones — suspende clases de un curso/salón/guía en una fecha.
  // La sesión suspendida se corre al final del curso para TODO el salón.
  SUSPENDER_SESIONES_VER     = 'ACADEMICO.SUSPENDER_SESIONES.VER',
  SUSPENDER_SESIONES_GESTION = 'ACADEMICO.SUSPENDER_SESIONES.GESTION',
  // Suspender una clase YA PASADA que no se dictó (sin registro): se borra y se corre al final.
  SUSPENDER_SESIONES_PASADAS = 'ACADEMICO.SUSPENDER_SESIONES.PASADAS',
  FESTIVOS_GESTION           = 'ACADEMICO.FESTIVOS.GESTION',
}

/**
 * Permisos del módulo INFORMES (Menú Informes)
 */
export enum InformesPermission {
  // Acceso general al módulo
  VER = 'INFORMES.VER',
  BENEFICIARIOS = 'INFORMES.BENEFICIARIOS',
  EXPORTAR = 'INFORMES.EXPORTAR',

  // Grupos individuales
  ASISTENCIA = 'INFORMES.ASISTENCIA',
  PROGRAMACION = 'INFORMES.PROGRAMACION',
  ADVISORS = 'INFORMES.ADVISORS',
  ACADEMICA = 'INFORMES.ACADEMICA',
  USUARIOS = 'INFORMES.USUARIOS',
  CONTRATOS = 'INFORMES.CONTRATOS',
  PLANTA = 'INFORMES.PLANTA',
  ESTADISTICAS = 'INFORMES.ESTADISTICAS',

  // Exportar / imprimir por grupo
  ASISTENCIA_EXPORTAR    = 'INFORMES.ASISTENCIA.EXPORTAR',
  PROGRAMACION_EXPORTAR  = 'INFORMES.PROGRAMACION.EXPORTAR',
  ADVISORS_EXPORTAR      = 'INFORMES.ADVISORS.EXPORTAR',
  USUARIOS_EXPORTAR      = 'INFORMES.USUARIOS.EXPORTAR',
  USUARIOS_IMPRIMIR      = 'INFORMES.USUARIOS.IMPRIMIR',
  CONTRATOS_EXPORTAR     = 'INFORMES.CONTRATOS.EXPORTAR',
  PLANTA_EXPORTAR        = 'INFORMES.PLANTA.EXPORTAR',
  ESTADISTICAS_EXPORTAR  = 'INFORMES.ESTADISTICAS.EXPORTAR',

  // ── Nivel 3 (nietos) — un permiso por reporte individual ──────────────
  // Asistencia
  ASIS_SESIONES          = 'INFORMES.ASISTENCIA.SESIONES',
  ASIS_CLUBES            = 'INFORMES.ASISTENCIA.CLUBES',
  ASIS_COMPLEMENTARIAS   = 'INFORMES.ASISTENCIA.COMPLEMENTARIAS',
  ASIS_WELCOME           = 'INFORMES.ASISTENCIA.WELCOME',
  ASIS_XPAIS             = 'INFORMES.ASISTENCIA.XPAIS',
  // Programación
  PROG_SESIONES_JUMPS    = 'INFORMES.PROGRAMACION.SESIONES_JUMPS',
  PROG_TRAINING_CLUBS    = 'INFORMES.PROGRAMACION.TRAINING_CLUBS',
  PROG_WELCOME           = 'INFORMES.PROGRAMACION.WELCOME',
  // Académica
  ACAD_HORAS_ADVISOR     = 'INFORMES.ACADEMICA.HORAS_ADVISOR',
  ACAD_INFOACADEMIC      = 'INFORMES.ACADEMICA.INFOACADEMIC',
  ACAD_HOLD_VIGENCIAS    = 'INFORMES.ACADEMICA.HOLD_VIGENCIAS',
  ACAD_X_NIVELES         = 'INFORMES.ACADEMICA.X_NIVELES',
  ACAD_CONCILIACION_STEPS = 'INFORMES.ACADEMICA.CONCILIACION_STEPS',
  ACAD_POR_VENCER        = 'INFORMES.ACADEMICA.POR_VENCER',
  // Contratos
  CONTRATOS_MATRICULAS     = 'INFORMES.CONTRATOS.MATRICULAS',
  CONTRATOS_MATRICULAS_EXP = 'INFORMES.CONTRATOS.MATRICULAS.EXPORTAR',
  CONTRATOS_MATRICULAS_PDF = 'INFORMES.CONTRATOS.MATRICULAS.IMPRIMIR',
  // Advisors
  ADV_SESIONES           = 'INFORMES.ADVISORS.SESIONES',
  ADV_JUMPS              = 'INFORMES.ADVISORS.JUMPS',
  ADV_TRAINING           = 'INFORMES.ADVISORS.TRAINING',
  ADV_CLUBES             = 'INFORMES.ADVISORS.CLUBES',
  ADV_WELCOME            = 'INFORMES.ADVISORS.WELCOME',
  ADV_ESSENTIAL          = 'INFORMES.ADVISORS.ESSENTIAL',
  ADV_RESUMEN            = 'INFORMES.ADVISORS.RESUMEN',
  // Planta
  PLANTA_ADVISORS        = 'INFORMES.PLANTA.ADVISORS',
  PLANTA_ADMINISTRATIVOS = 'INFORMES.PLANTA.ADMINISTRATIVOS',
  // Estadísticas
  EST_NIVELES            = 'INFORMES.ESTADISTICAS.NIVELES',
  EST_HORARIOS           = 'INFORMES.ESTADISTICAS.HORARIOS',

  // ── Botones por informe (Descargar CSV / Generar PDF) ─────────────────
  // Un permiso de export por reporte, listado debajo del informe en la matriz.
  // Los filtros NO llevan permiso (implícitos al autorizar el informe).
  ASIS_SESIONES_EXP        = 'INFORMES.ASISTENCIA.SESIONES.EXPORTAR',
  ASIS_CLUBES_EXP          = 'INFORMES.ASISTENCIA.CLUBES.EXPORTAR',
  ASIS_COMPLEMENTARIAS_EXP = 'INFORMES.ASISTENCIA.COMPLEMENTARIAS.EXPORTAR',
  ASIS_WELCOME_EXP         = 'INFORMES.ASISTENCIA.WELCOME.EXPORTAR',
  ASIS_XPAIS_EXP           = 'INFORMES.ASISTENCIA.XPAIS.EXPORTAR',
  PROG_SESIONES_JUMPS_EXP  = 'INFORMES.PROGRAMACION.SESIONES_JUMPS.EXPORTAR',
  PROG_TRAINING_CLUBS_EXP  = 'INFORMES.PROGRAMACION.TRAINING_CLUBS.EXPORTAR',
  PROG_WELCOME_EXP         = 'INFORMES.PROGRAMACION.WELCOME.EXPORTAR',
  ADV_SESIONES_EXP         = 'INFORMES.ADVISORS.SESIONES.EXPORTAR',
  ADV_JUMPS_EXP            = 'INFORMES.ADVISORS.JUMPS.EXPORTAR',
  ADV_TRAINING_EXP         = 'INFORMES.ADVISORS.TRAINING.EXPORTAR',
  ADV_CLUBES_EXP           = 'INFORMES.ADVISORS.CLUBES.EXPORTAR',
  ADV_WELCOME_EXP          = 'INFORMES.ADVISORS.WELCOME.EXPORTAR',
  ADV_ESSENTIAL_EXP        = 'INFORMES.ADVISORS.ESSENTIAL.EXPORTAR',
  ADV_RESUMEN_EXP          = 'INFORMES.ADVISORS.RESUMEN.EXPORTAR',
  ACAD_HORAS_ADVISOR_EXP   = 'INFORMES.ACADEMICA.HORAS_ADVISOR.EXPORTAR',
  ACAD_USUARIOS_EXP        = 'INFORMES.ACADEMICA.USUARIOS.EXPORTAR',
  ACAD_INFOACADEMIC_EXP    = 'INFORMES.ACADEMICA.INFOACADEMIC.EXPORTAR',
  ACAD_INFOACADEMIC_PDF    = 'INFORMES.ACADEMICA.INFOACADEMIC.IMPRIMIR',
  ACAD_HOLD_VIGENCIAS_EXP  = 'INFORMES.ACADEMICA.HOLD_VIGENCIAS.EXPORTAR',
  ACAD_X_NIVELES_EXP       = 'INFORMES.ACADEMICA.X_NIVELES.EXPORTAR',
  ACAD_CONCILIACION_STEPS_EXP = 'INFORMES.ACADEMICA.CONCILIACION_STEPS.EXPORTAR',
  ACAD_POR_VENCER_EXP      = 'INFORMES.ACADEMICA.POR_VENCER.EXPORTAR',
  EST_NIVELES_EXP          = 'INFORMES.ESTADISTICAS.NIVELES.EXPORTAR',
  EST_HORARIOS_EXP         = 'INFORMES.ESTADISTICAS.HORARIOS.EXPORTAR',
}

/**
 * Permisos del módulo SERVICIO (Menú Servicio)
 */
export enum ServicioPermission {
  // Welcome Session
  WELCOME_CARGAR_EVENTOS = 'SERVICIO.WELCOME.CARGAR_EVENTOS',
  WELCOME_EXPORTAR_CSV = 'SERVICIO.WELCOME.EXPORTAR_CSV',
  WELCOME_REAGENDAR = 'SERVICIO.WELCOME.REAGENDAR',
  // Pestaña "Video Welcome": ver y enviar el video a quien faltó a su 2.ª bienvenida
  WELCOME_VIDEO_VER = 'SERVICIO.WELCOME.VIDEO_VER',
  // Reemplazar el video que se envía
  WELCOME_VIDEO_REEMPLAZAR = 'SERVICIO.WELCOME.VIDEO_REEMPLAZAR',

  // Lista de Sesiones
  SESIONES_CARGAR_EVENTOS = 'SERVICIO.SESIONES.CARGAR_EVENTOS',
  SESIONES_EXPORTAR_CSV = 'SERVICIO.SESIONES.EXPORTAR_CSV',

  // Usuarios sin perfil
  USUARIOS_ACTUALIZAR = 'SERVICIO.USUARIOS.ACTUALIZAR',
  USUARIOS_EXPORTAR_CSV = 'SERVICIO.USUARIOS.EXPORTAR_CSV',

  // Nivelaciones — reporte de estudiantes marcados para nivelación (aprobar/cancelar)
  NIVELACIONES_VER      = 'SERVICIO.NIVELACIONES.VER',
  NIVELACIONES_GESTION  = 'SERVICIO.NIVELACIONES.GESTION',  // aprobar/cancelar
  NIVELACIONES_EXPORTAR = 'SERVICIO.NIVELACIONES.EXPORTAR', // descargar CSV
  NIVELACIONES_AGRUPACIONES_VER = 'SERVICIO.NIVELACIONES.AGRUPACIONES_VER', // pestaña Agrupaciones
  NIVELACIONES_PENDIENTES_VER   = 'SERVICIO.NIVELACIONES.PENDIENTES_VER',   // pestaña Pendientes
  NIVELACIONES_ADICIONAR        = 'SERVICIO.NIVELACIONES.ADICIONAR',        // botón "+ Adicionar Nivelación"
  NIVELACIONES_DEVOLVER_PENDIENTE = 'SERVICIO.NIVELACIONES.DEVOLVER_PENDIENTE', // Histórico → devolver a Pendientes
  NIVELACIONES_DEPURACION       = 'SERVICIO.NIVELACIONES.DEPURACION',       // pestaña Depuración + cancelar eventos

  // Casos de Atención — bookings marcados por el guía (casoAtencion=true) para seguimiento
  CASOS_ATENCION_VER      = 'SERVICIO.CASOS_ATENCION.VER',
  CASOS_ATENCION_GESTION  = 'SERVICIO.CASOS_ATENCION.GESTION',  // marcar Resuelto
  CASOS_ATENCION_EXPORTAR = 'SERVICIO.CASOS_ATENCION.EXPORTAR', // descargar CSV

  // Gestión Justificación — inasistencias del último mes y su justificación.
  // Con el rol GUIA se ven sólo los ausentes de los cursos del propio guía.
  JUSTIFICACION_VER       = 'SERVICIO.JUSTIFICACION.VER',
  JUSTIFICACION_JUSTIFICAR = 'SERVICIO.JUSTIFICACION.JUSTIFICAR', // justificar / quitar
  JUSTIFICACION_EXPORTAR  = 'SERVICIO.JUSTIFICACION.EXPORTAR',   // descargar CSV

  // Talleres — próximos (con recordatorio por WhatsApp) e histórico con asistencia.
  TALLERES_VER      = 'SERVICIO.TALLERES.VER',
  TALLERES_ENVIAR   = 'SERVICIO.TALLERES.ENVIAR',   // enviar el recordatorio
  TALLERES_EXPORTAR = 'SERVICIO.TALLERES.EXPORTAR', // descargar CSV
  TALLERES_GESTION_USUARIO = 'SERVICIO.TALLERES.GESTION_USUARIO', // sacar o trasladar a un alumno de un taller
}

/**
 * Permisos del módulo COMERCIAL (Menú Comercial)
 */
export enum ComercialPermission {
  // Contrato
  MODIFICAR_CONTRATO = 'COMERCIAL.CONTRATO.MODIFICAR',
  ENVIAR_PDF = 'COMERCIAL.CONTRATO.ENVIAR_PDF',
  DESCARGAR = 'COMERCIAL.CONTRATO.DESCARGAR',
  /** Botón "Acción Administrativa" (ex "Auto-Aprobar Consentimiento") en el detalle del contrato. */
  APROBACION_AUTONOMA = 'COMERCIAL.CONTRATO.APROBACION_AUTONOMA',
  /** Subir / reemplazar el recibo de inscripción del contrato (se lee con IA al subirlo). */
  SUBIR_RECIBO_INSCRIPCION = 'COMERCIAL.CONTRATO.SUBIR_RECIBO',
  /** Botón «InfoFinanciera» del detalle: re-captura el paso 6 y regenera el PDF en Drive. */
  INFO_FINANCIERA = 'COMERCIAL.CONTRATO.INFO_FINANCIERA',

  // Prospectos
  VER_PROSPECTOS = 'COMERCIAL.PROSPECTOS.VER',

  // Otros
  SUBIR_LOTE = 'COMERCIAL.SUBIR_LOTE',           // importar personas (CSV) — /subir-lote
  CONSULTA_CURSOS = 'COMERCIAL.CONSULTA_CURSOS', // consulta de cursos de campaña (read-only)
  CONSULTA_CURSOS_EXPORTAR = 'COMERCIAL.CONSULTA_CURSOS.EXPORTAR', // botón descargar CSV
  GESTION_CONTRATO = 'COMERCIAL.GESTION_CONTRATO.VER', // contratos firmados sin aprobar (adjuntar docs / dejar listo)
  // Botón amarillo "Contrato Para Aprobación" del detalle del contrato. Permiso
  // PROPIO: antes compartía el de Gestión Contrato, y quitar esa pantalla a un rol
  // le quitaba también este botón, que es otra cosa (marca el contrato para que
  // salga en el Centro de Aprobación; no reserva cupo).
  CONTRATO_LISTO_APROBACION = 'COMERCIAL.CONTRATO.LISTO_APROBACION',
  // Autorizar que un beneficiario entre a un salón LLENO al dejar el contrato listo.
  // Aparte de VER a propósito: es ampliar el salón de hecho, y el comercial sólo
  // debería poder cambiarlo de horario.
  GESTION_CONTRATO_SOBRECUPO = 'COMERCIAL.GESTION_CONTRATO.SOBRECUPO',
  // Dar de baja = BORRAR el contrato y todos sus registros. Irreversible desde
  // la interfaz (queda el snapshot en PURGE_LOG). Va aparte de VER a propósito.
  GESTION_CONTRATO_DAR_BAJA = 'COMERCIAL.GESTION_CONTRATO.DAR_BAJA',
  // Pestaña "Abonos Inscripción" de Gestión Contrato: el comercial registra un
  // abono a la inscripción de un titular (queda a su nombre).
  GESTION_CONTRATO_ABONO_INSCRIPCION = 'COMERCIAL.GESTION_CONTRATO.ABONO_INSCRIPCION',
  // Comercial › Vencimientos: contratos aprobados que vencen pronto (titular,
  // contacto, módulo sí/no). Incluye descargar el CSV.
  VENCIMIENTOS = 'COMERCIAL.VENCIMIENTOS.VER',
  // Comercial › Matrículas (traída de LGS): consulta de todos los contratos,
  // el resumen de cada uno y el borrado de los que están SIN FIRMAR.
  MATRICULAS_VER = 'COMERCIAL.MATRICULAS.VER',
  MATRICULAS_DETALLE = 'COMERCIAL.MATRICULAS.DETALLE',
  MATRICULAS_BORRAR = 'COMERCIAL.MATRICULAS.BORRAR',
}

/**
 * Permisos del módulo MANTENIMIENTO (Menú Mantenimiento - SUPER_ADMIN)
 */
export enum MantenimientoPermission {
  // Contratos
  MIGRAR_CONTRATO   = 'MANTENIMIENTO.CONTRATOS.MIGRAR',
  IMPORTAR_CONTRATO_PDF = 'MANTENIMIENTO.CONTRATOS.IMPORTAR_PDF',
  BLOQUEAR_CONTRATO = 'MANTENIMIENTO.CONTRATOS.BLOQUEAR',
  // Usuarios
  CLEAR_HISTORIC    = 'MANTENIMIENTO.USUARIOS.CLEAR_HISTORIC',
  EDICION_CONTRATO  = 'MANTENIMIENTO.USUARIOS.EDICION_CONTRATO',
  ENVIO_MENSAJES    = 'MANTENIMIENTO.USUARIOS.ENVIO_MENSAJES',
  CREAR_ROL         = 'MANTENIMIENTO.USUARIOS.CREAR_ROL',
  CAMBIAR_ROL       = 'MANTENIMIENTO.USUARIOS.CAMBIAR_ROL',
  // Acciones por fila en Gestión de Usuarios (consulta por rol).
  USUARIO_EDITAR    = 'MANTENIMIENTO.USUARIOS.EDITAR',
  USUARIO_CLAVE     = 'MANTENIMIENTO.USUARIOS.CLAVE',
  USUARIO_ELIMINAR  = 'MANTENIMIENTO.USUARIOS.ELIMINAR',
  GENERAR_CONTRATO  = 'MANTENIMIENTO.USUARIOS.GENERAR_CONTRATO',
  CONTRATOS_PRUEBA  = 'MANTENIMIENTO.USUARIOS.CONTRATOS_PRUEBA',
  BOOKING           = 'MANTENIMIENTO.USUARIOS.BOOKING',
  LINK_CONTINGENCIA = 'MANTENIMIENTO.USUARIOS.ENVIO_LINK_CONTINGENCIA',
  CONTINGENCIA_WHATSAPP = 'MANTENIMIENTO.CONTINGENCIA.WHATSAPP',
  // Avisos
  AVISOS_TICKER     = 'MANTENIMIENTO.AVISOS.TICKER',
  AVISOS_BANNER     = 'MANTENIMIENTO.AVISOS.BANNER',
  // Material
  ACTUALIZAR_VIDEOS = 'MANTENIMIENTO.MATERIAL.ACTUALIZAR_VIDEOS',
  // Plantillas
  PLANTILLAS_GESTION = 'MANTENIMIENTO.PLANTILLAS.GESTION',
  // Scripts
  SCRIPTS_USUARIOS_PEGADOS = 'MANTENIMIENTO.SCRIPTS.USUARIOS_PEGADOS',
  SCRIPTS_CONSULTA         = 'MANTENIMIENTO.SCRIPTS.CONSULTA',
  // Diagnostico
  DIAGNOSTICO              = 'MANTENIMIENTO.DIAGNOSTICO.VER',
}

/**
 * Permisos del módulo RECAUDOS (Menú Recaudos)
 */
export enum RecaudosPermission {
  GESTION_VER          = 'RECAUDOS.GESTION.VER',
  BANCOS_VER           = 'RECAUDOS.BANCOS.VER',
  ASIGNACION_VER       = 'RECAUDOS.ASIGNACION.VER',
  ASIGNACION_EXPORTAR  = 'RECAUDOS.ASIGNACION.EXPORTAR',
  /** Migrar TODA la cartera de un gestor a otro (retiro / reemplazo). */
  ASIGNACION_MIGRAR    = 'RECAUDOS.ASIGNACION.MIGRAR',
  APROBACIONES_VER     = 'RECAUDOS.APROBACIONES.VER',
  APROBACIONES_ASIGNAR = 'RECAUDOS.APROBACIONES.ASIGNAR',
  // Aprobar (validar) pagos e inscripciones EN BLOQUE desde el Centro de Validación.
  APROBACION_MASIVA    = 'RECAUDOS.APROBACION_MASIVA',
  // Pestaña Ajustes del Centro de Validación: corregir lo YA validado.
  AJUSTES_INSCRIPCION  = 'RECAUDOS.AJUSTES.INSCRIPCION',
  AJUSTES_PAGO         = 'RECAUDOS.AJUSTES.PAGO',
  AJUSTES_FACTURACION  = 'RECAUDOS.AJUSTES.FACTURACION',
  USUARIOS_MORA_VER    = 'RECAUDOS.USUARIOS_MORA.VER',
  // Recaudos › Informes: uno para la pestaña, uno por informe y uno de descarga.
  INFORMES_VER         = 'RECAUDOS.INFORMES.VER',
  INFORMES_RECAUDO     = 'RECAUDOS.INFORMES.RECAUDO',
  INFORMES_CUMPLIMIENTO = 'RECAUDOS.INFORMES.CUMPLIMIENTO',
  INFORMES_CARTERA     = 'RECAUDOS.INFORMES.CARTERA',
  INFORMES_AUDITORIA   = 'RECAUDOS.INFORMES.AUDITORIA',
  INFORMES_EXPORTAR    = 'RECAUDOS.INFORMES.EXPORTAR',
}

/**
 * Permisos del módulo APROBACION (Menú Aprobación)
 */
export enum AprobacionPermission {
  // Acceso por ítem del submenú Aprobación (MOSAICO)
  CENTRO_VER = 'APROBACION.CENTRO.VER',
  GESTION_VER = 'APROBACION.GESTION.VER',
  APROBADOS_VER = 'APROBACION.APROBADOS.VER',

  // Modificar (usado en Wix)
  ACTUALIZAR = 'APROBACION.MODIFICAR.ACTUALIZAR',
  EXPORTAR_CSV = 'APROBACION.MODIFICAR.EXPORTAR_CSV',
  VER_CONTRATO = 'APROBACION.MODIFICAR.CONTRATO',
  ENVIAR_PDF = 'APROBACION.MODIFICAR.ENVIAR_PDF',
  DESCARGAR = 'APROBACION.MODIFICAR.DESCARGAR',
  APROBACION_AUTONOMA = 'APROBACION.MODIFICAR.APROBACION_AUTONOMA',
  // Autoaprobar desde el centro de aprobación: aprueba el contrato (titular +
  // beneficiarios, sin WhatsApp) + registra el consentimiento AUTOMÁTICA, y
  // opcionalmente promueve a los beneficiarios de WELCOME a su curso real.
  AUTOAPROBAR = 'APROBACION.MODIFICAR.AUTOAPROBAR',
  // Pestaña "Migración" del centro: ver los contratos migrados y aprobarlos en
  // lote (firma + listo + aprobación + PDF en Drive, WhatsApp opcional).
  MIGRACION_APROBAR = 'APROBACION.MIGRACION.APROBAR',

  // Libro de Producción (contratos por vigencia comercial, estilo hoja de Excel)
  LIBRO_PRODUCCION_VER = 'APROBACION.LIBRO_PRODUCCION.VER',
  LIBRO_PRODUCCION_EXPORTAR = 'APROBACION.LIBRO_PRODUCCION.EXPORTAR',
  LIBRO_PRODUCCION_VIGENCIAS = 'APROBACION.LIBRO_PRODUCCION.VIGENCIAS',
  LIBRO_PRODUCCION_CASILLAS = 'APROBACION.LIBRO_PRODUCCION.CASILLAS',
  // Botón "Ajuste Escala" del detalle del Libro (corregir la escala comercial del contrato).
  LIBRO_PRODUCCION_ESCALERA = 'APROBACION.LIBRO_PRODUCCION.ESCALERA',
  LIBRO_PRODUCCION_EDITAR = 'APROBACION.LIBRO_PRODUCCION.EDITAR',
  LIBRO_PRODUCCION_PLANES = 'APROBACION.LIBRO_PRODUCCION.PLANES',
  // Pestaña "Gestión" (Gestión Comercial: conteos por semana, filial y asesor).
  LIBRO_PRODUCCION_GESTION = 'APROBACION.LIBRO_PRODUCCION.GESTION',
  // Depurar (borrar) un contrato desde el libro y ratificar por correo el que no se firmó.
  LIBRO_PRODUCCION_DEPURAR = 'APROBACION.LIBRO_PRODUCCION.DEPURAR',
  LIBRO_PRODUCCION_RATIFICAR = 'APROBACION.LIBRO_PRODUCCION.RATIFICAR',
  /** Mover contratos a la vigencia contigua (ampliación de plazo, devoluciones) y devolverlos. */
  LIBRO_PRODUCCION_TRASLADAR_VIGENCIA = 'APROBACION.LIBRO_PRODUCCION.TRASLADAR_VIGENCIA',

  // Legacy (mantener compatibilidad)
  GLOBAL_ACTUALIZAR = 'APROBACION.GLOBAL.ACTUALIZAR',
  GLOBAL_EXPORTAR_CSV = 'APROBACION.GLOBAL.EXPORTAR_CSV',
}

// ============================================================================
// TIPO UNION DE TODOS LOS PERMISOS
// ============================================================================

/**
 * Tipo que representa cualquier permiso válido en el sistema
 */
export type Permission =
  | PersonPermission
  | StudentPermission
  | AcademicoPermission
  | ServicioPermission
  | ComercialPermission
  | AprobacionPermission
  | MantenimientoPermission
  | InformesPermission
  | RecaudosPermission;

// ============================================================================
// INTERFACES
// ============================================================================

/**
 * Definición de un permiso con sus metadatos
 */
export interface PermissionDefinition {
  code: Permission;
  module: Module;
  section: string;
  name: string;
  description: string;
}

/**
 * Matriz de permisos para un rol específico
 */
export interface RolePermissions {
  role: Role;
  permissions: Permission[];
}

/**
 * Usuario con rol y permisos
 */
export interface UserWithPermissions {
  id: string;
  email: string;
  name: string;
  role: Role;
  permissions: Permission[];
}

/**
 * Resultado de verificación de permisos
 */
export interface PermissionCheck {
  allowed: boolean;
  reason?: string;
}
