/**
 * Calendario semanal de las nivelaciones (dic-2026).
 * ────────────────────────────────────────────────────────────────────────────
 * Casi todas las nivelaciones se dictan el VIERNES, así que la semana del ciclo
 * va de SÁBADO 00:00 a VIERNES, y tiene tres cortes (hora de Chile):
 *
 *   sábado 00:00 ── se abre el ciclo
 *   miércoles (todo el día) ── el guía puede SOLICITAR; cierra el jueves 00:00
 *                   y se reabre el sábado.
 *   jueves (todo el día) ── Servicio puede «+ Adicionar Nivelación»; cierra el
 *                   viernes 00:00 y se reabre el sábado. Aprobar, agrupar y
 *                   agendar siguen abiertas.
 *   viernes 12:00 ── NADIE confirma asistencia (ni el alumno, ni Servicio, ni
 *                    los administradores), o al empezar la nivelación si es antes.
 *                    A esa hora el sistema cancela las solicitudes sin confirmar
 *                    que no tienen evento, y los eventos con todos sus alumnos sin
 *                    confirmar pasan a Depuración.
 *
 * SUPER_ADMIN y ADMIN pueden solicitar y adicionar fuera de plazo; confirmar, no.
 * La regla anterior («hasta 3 horas antes de la nivelación») se eliminó.
 *
 * Todo se mide en **hora de Chile**: comparar contra la hora del navegador daría
 * plazos distintos según el país del usuario. El helper es puro (cliente y
 * servidor): la MISMA regla pinta el aviso y decide si el servidor acepta.
 */
import { TZ_OPERACION, ahoraEnChile } from './cursos-campaign';

export { TZ_OPERACION };

/** Días de la semana (getUTCDay: 0 = domingo). */
const VIERNES = 5;
const MIERCOLES = 3;
const JUEVES = 4;
/** Hora (Chile) de los tres cortes. */
export const HORA_CORTE = 12;

/**
 * Horas en que se puede pedir una nivelación: de 17:00 a 20:30, cada media hora.
 *
 * Es un catálogo cerrado y no un campo libre porque la hora la teclearía cada
 * guía a su manera ('5 pm', '17hrs') y Servicio no podría agrupar por ella. Vive
 * aquí para que el desplegable del panel del guía, el del alta de Servicio y la
 * validación del servidor usen la MISMA lista.
 */
export const HORAS_NIVELACION: string[] = (() => {
  const out: string[] = [];
  for (let m = 17 * 60; m <= 20 * 60 + 30; m += 30) {
    out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  }
  return out;
})();

export function esHoraNivelacionValida(h: unknown): h is string {
  return typeof h === 'string' && HORAS_NIVELACION.includes(h);
}

/**
 * Duración SUGERIDA de la nivelación: de 30 minutos a 1 hora.
 *
 * Es lo que el guía estima que necesita el alumno, no la duración del evento:
 * la hora y la duración de la solicitud son SUGERENCIAS, y es el Área de
 * Nivelación quien decide cómo se realiza al agrupar (`CALENDARIO.duracionMin`,
 * que hoy es 30 ó 60 según la casilla "Ampliar a 1 hora"). Por eso la lista es
 * cerrada, como la de horas, y vive aquí para que el panel del guía, el alta
 * desde Servicio y la validación del servidor usen los MISMOS valores.
 */
export const DURACION_NIVELACION_MIN = 30;
export const DURACION_NIVELACION_MAX = 60;
export const DURACIONES_NIVELACION: number[] = [30, 45, 60];

export function esDuracionNivelacionValida(d: unknown): d is number {
  return typeof d === 'number' && Number.isInteger(d) && DURACIONES_NIVELACION.includes(d);
}

/** `30 → "30 min"`, `60 → "1 hora"` — como se muestra en pantalla y en los CSV. */
export function etiquetaDuracionNivelacion(min: number | null | undefined): string {
  if (!min) return '';
  return min === 60 ? '1 hora' : `${min} min`;
}

/**
 * Aviso que acompaña a la solicitud en TODOS los sitios donde se pide o se
 * lee: la hora y la duración no comprometen a nadie.
 */
export const NOTA_NIVELACION_SUGERIDA =
  'La hora y la duración son sugeridas: el Área de Nivelación determinará cómo se realizará la nivelación.';

export type QuienConfirma = 'ESTUDIANTE' | 'SERVICIO';

/** Lo que guarda `ACADEMICA.detalleNivelacion`. */
export interface DetalleNivelacion {
  leccion?: string | null;
  modulo?: string | null;
  /** Hora SUGERIDA por el guía (catálogo `HORAS_NIVELACION`). */
  hora?: string | null;
  /** Duración SUGERIDA en minutos (catálogo `DURACIONES_NIVELACION`). Las
   *  solicitudes anteriores a sep-2026 no la traen. */
  duracionMin?: number | null;
  motivo?: string | null;
  /** Instante en que el guía la pidió (ISO). */
  fecha?: string | null;
  marcadoPor?: string | null;
  registradoPor?: string | null;
  registradoPorEmail?: string | null;
  /** Instante en que se confirmó (ISO). Ausente = sin confirmar. */
  confirmadoEn?: string | null;
  confirmadoPor?: QuienConfirma | null;
  confirmadoPorNombre?: string | null;
  /** La recuperó Servicio desde el Histórico tras cancelarla el cron (ISO). */
  recuperadaEn?: string | null;
  recuperadaPor?: string | null;
}

/**
 * Desde cuándo corre el ciclo de confirmación: la recuperación si la hubo, si no
 * la solicitud. Con la fecha original, una nivelación recuperada se volvería a
 * cancelar en la siguiente corrida del cron, porque su corte ya pasó.
 */
export function fechaCicloConfirmacion(det: DetalleNivelacion | null | undefined): string | null {
  return det?.recuperadaEn || det?.fecha || null;
}

/** Suma días a una fecha `YYYY-MM-DD` en UTC (el huso del proceso no interviene). */
function sumarDias(iso: string, dias: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + dias)).toISOString().slice(0, 10);
}

/** Día de la semana (0=domingo) de una fecha `YYYY-MM-DD`. */
function diaSemana(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * Un instante (Date | ISO) como `'YYYY-MM-DDTHH:mm'` de Chile, comparable como
 * string. Se formatea en vez de operar con `Date` por la razón del encabezado.
 */
export function enChile(v: any): string {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(v);
  if (isNaN(d.getTime())) return '';
  return ahoraEnChile(d);
}

const hh = String(HORA_CORTE).padStart(2, '0');

/**
 * Viernes del ciclo (sábado → viernes) al que pertenece un día `YYYY-MM-DD`:
 * el viernes de esa misma semana; un sábado o domingo, el viernes siguiente.
 */
export function viernesDelCiclo(dia: string): string {
  return sumarDias(dia, (VIERNES - diaSemana(dia) + 7) % 7);
}

/** Viernes del ciclo de un instante (Chile). */
function viernesDe(v: any): string {
  const s = enChile(v);
  return s ? viernesDelCiclo(s.slice(0, 10)) : '';
}

export interface PlazosSemana {
  viernes: string;
  /** Cortes como `'YYYY-MM-DDTHH:mm'` de Chile. */
  solicitar: string;
  adicionar: string;
  confirmar: string;
  /** Inicio del ciclo siguiente (sábado 00:00), cuando se reabren solicitar y adicionar. */
  reapertura: string;
}

/** Los cortes del ciclo en curso. */
export function plazosSemana(now: Date = new Date()): PlazosSemana {
  const viernes = viernesDe(now);
  return {
    viernes,
    // Todo el miércoles (guía) y todo el jueves (Servicio): el corte es la
    // medianoche que los cierra, o sea el jueves 00:00 y el viernes 00:00.
    solicitar: `${sumarDias(viernes, MIERCOLES - VIERNES + 1)}T00:00`,
    adicionar: `${sumarDias(viernes, JUEVES - VIERNES + 1)}T00:00`,
    confirmar: `${viernes}T${hh}:00`,
    reapertura: `${sumarDias(viernes, 1)}T00:00`,
  };
}

/** ¿El guía todavía puede SOLICITAR una nivelación esta semana? */
export function solicitudAbierta(now: Date = new Date()): boolean {
  return ahoraEnChile(now) < plazosSemana(now).solicitar;
}

/** ¿Servicio todavía puede ADICIONAR una nivelación esta semana? */
export function adicionAbierta(now: Date = new Date()): boolean {
  return ahoraEnChile(now) < plazosSemana(now).adicionar;
}

/**
 * Hasta cuándo se puede confirmar (`'YYYY-MM-DDTHH:mm'` de Chile).
 *  - Con evento: el viernes 12:00 de la semana del EVENTO, o el inicio del evento
 *    si es antes (nunca se confirma una clase que ya empezó).
 *  - Sin evento: el viernes 12:00 del ciclo de la solicitud (o de su recuperación).
 */
export function corteConfirmacion(det: DetalleNivelacion | null | undefined, fechaEvento?: any): string {
  if (fechaEvento) {
    const ev = enChile(fechaEvento);
    if (ev) {
      const viernes = `${viernesDelCiclo(ev.slice(0, 10))}T${hh}:00`;
      return ev < viernes ? ev : viernes;
    }
  }
  const v = viernesDe(fechaCicloConfirmacion(det));
  return v ? `${v}T${hh}:00` : '';
}

export type EstadoConfirmacion = 'sin-solicitud' | 'confirmada' | 'abierta' | 'vencida';

/**
 * En qué punto está la confirmación. `vencida` cierra para TODOS: el alumno,
 * Servicio y los administradores («por ningún medio»).
 */
export function estadoConfirmacion(
  det: DetalleNivelacion | null | undefined,
  now: Date = new Date(),
  fechaEvento?: any,
): EstadoConfirmacion {
  if (!det?.fecha) return 'sin-solicitud';
  if (det.confirmadoEn) return 'confirmada';
  const corte = corteConfirmacion(det, fechaEvento);
  if (!corte) return 'abierta';
  return ahoraEnChile(now) < corte ? 'abierta' : 'vencida';
}

/** ¿Se puede confirmar ahora mismo? Vale igual para el alumno y para Servicio. */
export function puedeConfirmar(
  det: DetalleNivelacion | null | undefined,
  now: Date = new Date(),
  fechaEvento?: any,
): boolean {
  return estadoConfirmacion(det, now, fechaEvento) === 'abierta';
}
/** Alias histórico: ahora la regla es la misma para todos. */
export const puedeConfirmarAlumno = puedeConfirmar;

/**
 * ¿El proceso del viernes 12:00 debe cancelar esta solicitud? Sólo se usa con
 * las que NO tienen evento: venció el viernes de su ciclo y nadie confirmó.
 */
export function debeCancelarse(det: DetalleNivelacion | null | undefined, now: Date = new Date()): boolean {
  if (!det?.fecha || det.confirmadoEn) return false;
  const corte = corteConfirmacion(det);
  return !!corte && ahoraEnChile(now) >= corte;
}

/** `'2026-12-11T12:00'` → `'vie 11-dic 12:00'`. */
export function fmtCorte(s: string): string {
  if (!s) return '';
  const dias = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const f = s.slice(0, 10);
  const [, m, d] = f.split('-').map(Number);
  return `${dias[diaSemana(f)]} ${d}-${meses[m - 1]} ${s.slice(11, 16)}`;
}

export const MENSAJE_CONFIRMACION_VENCIDA =
  'El plazo para confirmar la asistencia ya venció. Las confirmaciones cierran el viernes a las 12:00 (hora de Chile), o al empezar la nivelación si es antes.';
export const MENSAJE_SOLICITUD_CERRADA =
  'El plazo para solicitar nivelaciones de esta semana cerró el miércoles a las 23:59. Podrás solicitar de nuevo desde el sábado a las 00:00 (hora de Chile).';
export const MENSAJE_ADICION_CERRADA =
  'El plazo para adicionar nivelaciones de esta semana cerró el jueves a las 23:59. Podrás adicionar de nuevo desde el sábado a las 00:00 (hora de Chile).';

/** `detail.tipo` de los rechazos por plazo: la pantalla los muestra en un modal. */
export type TipoPlazo = 'confirmacion_vencida' | 'solicitud_cerrada' | 'adicion_cerrada';
