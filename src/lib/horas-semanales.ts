/**
 * Reglas puras de la asignación semanal de horas administrativas (cliente + servidor).
 * Tabla: 1–3 cursos → 1 h · 4–6 → 2 h · 7–10 → 3 h. Con más de 10 cursos el tope es 3 h.
 */
export const MAX_CURSOS_TABLA = 10;

export function horasPorCursos(cursos: number): number {
  if (cursos <= 0) return 0;
  if (cursos <= 3) return 1;
  if (cursos <= 6) return 2;
  return 3;
}

const dia = (iso: string) => new Date(`${iso}T00:00:00Z`);
export const esLunes = (iso: string) => /^\d{4}-\d{2}-\d{2}$/.test(iso) && dia(iso).getUTCDay() === 1;
export const esDomingo = (iso: string) => /^\d{4}-\d{2}-\d{2}$/.test(iso) && dia(iso).getUTCDay() === 0;

export function sumarDias(iso: string, n: number): string {
  const d = dia(iso); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Lunes de cada semana entre un lunes y un domingo (ambos incluidos). */
export function semanasEntre(lunesInicio: string, domingoFin: string): string[] {
  const out: string[] = [];
  for (let l = lunesInicio; l <= domingoFin; l = sumarDias(l, 7)) out.push(l);
  return out;
}
