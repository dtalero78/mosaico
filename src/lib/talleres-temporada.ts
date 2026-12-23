/**
 * Talleres de temporada (verano/invierno): reglas puras, sin base de datos
 * (cliente y servidor).
 *
 * Los horarios sugeridos viven SÓLO aquí, por grupo de cursos. Ninguna otra parte
 * debe asumir que son 6 horarios o 24 eventos: se quitan horarios antes de guardar
 * y los festivos corren fechas.
 */

export const TEMPORADAS = ['VERANO', 'INVIERNO'] as const;
export type Temporada = (typeof TEMPORADAS)[number];
export const etiquetaTemporada = (t: string) => (t === 'INVIERNO' ? 'Invierno' : 'Verano');

/** Eventos que genera cada horario (uno por semana). */
export const EVENTOS_POR_HORARIO = 4;
/** Martes, miércoles y jueves (JS: domingo=0). */
export const DIAS_TALLER = [2, 3, 4] as const;
export const NOMBRE_DIA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

export type GrupoCursos = 'MENORES' | 'ADULTOS';

export interface ConfigGrupo {
  grupo: GrupoCursos;
  etiqueta: string;
  cursos: string[];
  horas: string[];
}

/** Horas sugeridas (hora de Chile) por grupo de cursos. */
export const GRUPOS_TALLER: Record<GrupoCursos, ConfigGrupo> = {
  MENORES: { grupo: 'MENORES', etiqueta: 'YOJI, OKINA, KODOMO', cursos: ['YOJI', 'OKINA', 'KODOMO'], horas: ['10:30', '18:30'] },
  ADULTOS: { grupo: 'ADULTOS', etiqueta: 'DANSHI, SENPAI', cursos: ['DANSHI', 'SENPAI', 'DANSHI-SENPAI'], horas: ['19:00', '20:00'] },
};

const up = (v: unknown) => String(v ?? '').trim().toUpperCase();

/** Grupo al que pertenece un curso (null: no admite talleres de temporada, p. ej. IMPULSA). */
export function grupoDeCurso(curso: string): GrupoCursos | null {
  const c = up(curso);
  for (const g of Object.values(GRUPOS_TALLER)) if (g.cursos.includes(c)) return g.grupo;
  return null;
}

/** ¿Todos los cursos son de UN mismo grupo? Devuelve el grupo o un motivo de rechazo. */
export function grupoDeCursos(cursos: string[]): { grupo: GrupoCursos } | { error: string } {
  const lista = cursos.map(up).filter(Boolean);
  if (!lista.length) return { error: 'Elige al menos un curso.' };
  if (lista.some((c) => c === 'IMPULSA')) return { error: 'IMPULSA no tiene talleres.' };
  const grupos = new Set(lista.map((c) => grupoDeCurso(c)));
  if (grupos.has(null)) return { error: 'Hay un curso que no admite talleres de temporada.' };
  if (grupos.size > 1) {
    return { error: 'No se mezclan cursos de ambos grupos (YOJI/OKINA/KODOMO con DANSHI/SENPAI): sus horas sugeridas son distintas.' };
  }
  return { grupo: Array.from(grupos)[0] as GrupoCursos };
}

export interface HorarioSugerido { diaSemana: number; hora: string }

/** Horarios que se proponen para un grupo: cada día (mar-mié-jue) × cada hora. */
export function horariosSugeridos(grupo: GrupoCursos): HorarioSugerido[] {
  const out: HorarioSugerido[] = [];
  for (const diaSemana of DIAS_TALLER) for (const hora of GRUPOS_TALLER[grupo].horas) out.push({ diaSemana, hora });
  return out;
}

// ── Fechas (YYYY-MM-DD, sin zona: el día de la semana de una fecha de calendario no
//    depende de la zona; la conversión a UTC se hace por fecha en SQL con la zona
//    America/Santiago, nunca con un desfase fijo) ──

const aUtc = (f: string) => {
  const [y, m, d] = f.slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
export function sumarDias(f: string, n: number): string {
  return new Date(aUtc(f) + n * 86400000).toISOString().slice(0, 10);
}
export const diaSemanaDe = (f: string) => new Date(aUtc(f)).getUTCDay();

/**
 * Las fechas de UN horario: la primera vez que cae su día en `inicio` o después y
 * una por semana. Una fecha sin clase (festivo, día declarado) se SALTA y el evento
 * se corre al final, conservando los `n` eventos.
 */
export function fechasDeHorario(opts: {
  inicio: string; diaSemana: number; sinClase?: (fecha: string) => boolean; n?: number;
}): string[] {
  const n = opts.n ?? EVENTOS_POR_HORARIO;
  let f = opts.inicio.slice(0, 10);
  while (diaSemanaDe(f) !== opts.diaSemana) f = sumarDias(f, 1);
  const out: string[] = [];
  for (let i = 0; i < 200 && out.length < n; i++) {
    if (!opts.sinClase || !opts.sinClase(f)) out.push(f);
    f = sumarDias(f, 7);
  }
  return out;
}

/** Lunes (YYYY-MM-DD) de la semana de `f`. */
export function lunesDe(f: string): string {
  const dow = diaSemanaDe(f); // 0=dom
  return sumarDias(f, dow === 0 ? -6 : 1 - dow);
}

/**
 * Desde cuándo rige un cambio de gestión: el lunes SIGUIENTE (un cambio hecho un
 * lunes rige desde el lunes de la semana siguiente). `hoy` en hora de Chile.
 */
export function vigenteDesde(hoy: string): string {
  return sumarDias(lunesDe(hoy), 7);
}

/** ¿Dos intervalos [inicio, inicio+dur) se solapan? (minutos desde un mismo origen). */
export const intervalosSeSolapan = (aIni: number, aDur: number, bIni: number, bDur: number) =>
  aIni < bIni + bDur && bIni < aIni + aDur;

/** Minutos desde 1970 de una fecha local + hora (sólo para comparar solapes entre horarios del mismo día). */
export function minutosLocales(fecha: string, hora: string): number {
  const [h, m] = hora.split(':').map(Number);
  return Math.floor(aUtc(fecha) / 60000) + h * 60 + m;
}

export const HORA_VALIDA = /^([01]\d|2[0-3]):[0-5]\d$/;
