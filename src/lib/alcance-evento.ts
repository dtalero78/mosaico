/**
 * ¿Un TALLER u OLIMPIADA del calendario es para este alumno?
 *
 * Se crean desde el calendario con Campaña · Curso · Salón; "Todos" (o vacío)
 * es el comodín que abre esa dimensión al resto. El evento es del alumno si
 * coincide en las TRES:
 *   - campaña: el mismo "KODOMO · Salón 06" existe en varias campañas con otro
 *     guía, así que sin la campaña un taller de AGOSTO le aparecía a JUNIO;
 *   - curso;
 *   - salón, que puede ser una LISTA ("01, 03": un taller para varios salones).
 *
 * Si al alumno le falta un dato, esa dimensión no lo restringe (es lo mismo que
 * hace la consulta de la lista: el filtro sólo se aplica si hay valor).
 *
 * La consulta SQL de `calendar.repository` (`campaignAlumno`, `cursoAlumno`,
 * `salonAlumno`) aplica esta MISMA regla para armar la lista; esta función la
 * aplica el servidor al agendar. Con dos reglas distintas, la lista ofrecería lo
 * que después se rechaza (o al revés).
 */

/** Tipos que el alumno puede agendar desde su panel. */
export const TIPOS_AGENDABLES_PANEL = ['CLUB', 'OLIMPIADA'] as const

const norm = (v: unknown) => String(v ?? '').trim().toUpperCase()
const esComodin = (v: unknown) => ['', 'TODOS'].includes(norm(v))

export interface EventoAlcance { campaign?: string | null; curso?: string | null; salon?: string | null; tipo?: string | null }

/**
 * Cursos que, además del suyo, ven los TALLERES de otros cursos (dic-2026):
 * DANSHI-SENPAI ve los talleres de DANSHI y de SENPAI. Sólo talleres (CLUB) y
 * sólo los abiertos a todos los salones: el salón 03 de DANSHI-SENPAI no es el
 * salón 03 de SENPAI. La consulta SQL de `calendar.repository` usa esta tabla.
 */
export const CURSOS_TALLERES_EXTRA: Record<string, string[]> = {
  'DANSHI-SENPAI': ['DANSHI', 'SENPAI'],
}

/** ¿Un alumno del curso `cursoAlumno` ve un taller del curso `cursoEvento`? */
export function tallerDeOtroCursoVisible(cursoEvento: unknown, cursoAlumno: unknown, salonEvento: unknown): boolean {
  return esComodin(salonEvento) && (CURSOS_TALLERES_EXTRA[norm(cursoAlumno)] || []).includes(norm(cursoEvento))
}
export interface AlumnoAlcance { campaign?: string | null; curso?: string | null; salon?: string | null }

/**
 * La campaña de un evento puede ser una LISTA ("ABRIL2026, JUNIO2026": un evento
 * para varias campañas), igual que el salón. Devuelve sus campañas normalizadas.
 */
export const listaCampanias = (v: unknown): string[] =>
  String(v ?? '').split(',').map(norm).filter(Boolean)

/**
 * ¿La campaña `valor` del evento (comodín, una o varias) incluye a `campania`?
 * Vacío / "Todos" incluye a cualquiera.
 */
export function campaniaIncluye(valor: unknown, campania: unknown): boolean {
  if (esComodin(valor)) return true
  return listaCampanias(valor).includes(norm(campania))
}

/** Motivo por el que el evento NO es del alumno, o null si sí lo es. */
export function motivoFueraDeAlcance(ev: EventoAlcance, al: AlumnoAlcance): string | null {
  if (norm(al.campaign) && !campaniaIncluye(ev.campaign, al.campaign)) {
    return `es de la campaña ${ev.campaign}`
  }
  if (norm(al.curso) && !esComodin(ev.curso) && norm(ev.curso) !== norm(al.curso)
      && !(norm(ev.tipo) === 'CLUB' && tallerDeOtroCursoVisible(ev.curso, al.curso, ev.salon))) {
    return `es del curso ${ev.curso}`
  }
  if (norm(al.salon) && !esComodin(ev.salon)) {
    const salones = String(ev.salon).split(',').map(norm).filter(Boolean)
    if (!salones.includes(norm(al.salon))) return `es del salón ${ev.salon}`
  }
  return null
}

export const eventoEnAlcance = (ev: EventoAlcance, al: AlumnoAlcance) => motivoFueraDeAlcance(ev, al) === null
