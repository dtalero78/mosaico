import 'server-only';
import { queryMany } from '@/lib/postgres';
import { esAprobadoSql } from '@/lib/estados';
import { cupoOcupadoSql } from '@/lib/cupo';

/**
 * Sesión INTRODUCTORIA: se crea desde el calendario con Módulo = INTRODUCTORIO y
 * agenda sola a los alumnos ACTIVOS de la campaña, curso y salón(es) elegidos. Su
 * asistencia es requerida; en el panel del alumno sale marcada como introductoria.
 */

export const MODULO_INTRODUCTORIO = 'INTRODUCTORIO';
export const LECCION_INTRODUCTORIA = 'Introductoria';

const lista = (v: unknown) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const esTodos = (v: unknown) => { const l = lista(v); return l.length === 0 || l.some((x) => x.toUpperCase() === 'TODOS'); };

export const esModuloIntroductorio = (v: unknown) => String(v ?? '').trim().toUpperCase() === MODULO_INTRODUCTORIO;

/**
 * ACADEMICA._id de los alumnos activos del alcance: beneficiarios aprobados, no
 * inactivos, que ocupan cupo (sin OnHold ni cupo liberado) y con su ficha académica.
 * Campaña, curso y salón aceptan lista ("A, B") o "Todos".
 */
export async function alumnosActivosDelAlcance(a: { campaign?: string | null; curso?: string | null; salon?: string | null }): Promise<string[]> {
  const params: any[] = [];
  let sql = `
    SELECT DISTINCT ac."_id"
      FROM "PEOPLE" p
      JOIN "ACADEMICA" ac ON ac."peopleId" = p."_id" OR (ac."peopleId" IS NULL AND ac."numeroId" = p."numeroId")
     WHERE p."tipoUsuario" = 'BENEFICIARIO'
       AND ${esAprobadoSql('p."aprobacion"')}
       AND p."estadoInactivo" IS NOT TRUE
       AND ac."estadoInactivo" IS NOT TRUE
       AND ${cupoOcupadoSql('p')}
       AND COALESCE(p."contrato",'') NOT LIKE 'PRB-%'
       AND UPPER(COALESCE(p."tipoCurso",'')) NOT IN ('', 'IMPULSA', 'WELCOME')`;
  if (!esTodos(a.campaign)) { params.push(lista(a.campaign).map((s) => s.toUpperCase())); sql += ` AND UPPER(p."campaign") = ANY($${params.length})`; }
  if (!esTodos(a.curso)) { params.push(lista(a.curso).map((s) => s.toUpperCase())); sql += ` AND UPPER(p."tipoCurso") = ANY($${params.length})`; }
  if (!esTodos(a.salon)) { params.push(lista(a.salon).map((s) => s.toUpperCase())); sql += ` AND UPPER(REPLACE(p."salon",' ','')) = ANY($${params.length})`; }
  return (await queryMany<{ _id: string }>(sql, params)).map((r) => r._id);
}
