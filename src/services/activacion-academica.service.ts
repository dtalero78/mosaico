import 'server-only'
import { query } from '@/lib/postgres'
import { CONTRACT_EXPIRED_SQL } from '@/lib/contract-expiry'
import { generarBookingsBeneficiario } from '@/services/cursos-campaign-eventos.service'

/**
 * Activación académica de un beneficiario aprobado: enciende su ficha académica
 * (`ACADEMICA.estadoInactivo = false`) y su login (`USUARIOS_ROLES.activo = true`)
 * cuando su curso empieza en 10 días o menos — o ya empezó.
 *
 * Es la ÚNICA definición y la usan:
 *  - el cron nocturno `activate-academica` (01:30 UTC), para todos los elegibles;
 *  - la aprobación (`approveOnePerson`), para el alumno recién aprobado. Antes la
 *    aprobación no activaba nada y un contrato aprobado con su curso ya empezado
 *    esperaba hasta la corrida de la noche sin poder entrar a clases (dic-2026).
 *
 * Elegible = ACADEMICA inactiva, con `inicioCurso` a ≤10 días, PEOPLE aprobado y
 * ACTIVO (quien está inactivo a propósito —lo inactivó un admin, contrato anulado—
 * queda fuera), sin OnHold y con el contrato vigente.
 */
export const DIAS_ANTES_ACTIVACION = 10

export interface ActivacionDetalle {
  academicId: string
  nombre: string
  success: boolean
  loginActivado: boolean
  bookingsCreados?: number
  error?: string
}

export async function activarElegibles(opts: { academicaIds?: string[] } = {}): Promise<ActivacionDetalle[]> {
  const params: any[] = []
  let filtroIds = ''
  if (opts.academicaIds) {
    if (!opts.academicaIds.length) return []
    params.push(opts.academicaIds)
    filtroIds = `AND a."_id" = ANY($1::text[])`
  }

  const rows = (await query<any>(
    `SELECT a."_id", a."numeroId", a."userLogin", a."primerNombre", a."primerApellido",
            p."campaign" AS "pcampaign", p."tipoCurso" AS "ptipoCurso", p."horarioCurso" AS "phorarioCurso",
            p."salon" AS "psalon", p."celular" AS "pcelular", p."plataforma" AS "pplataforma", p."contrato" AS "pcontrato",
            COALESCE(a."inicioCurso", cc."inicioCurso") AS "inicio"
       FROM "ACADEMICA" a
       JOIN "PEOPLE" p ON p."_id" = a."peopleId"
       -- Si la ficha académica no trae la fecha de inicio, se toma la del curso de
       -- campaña del alumno: sin ella el alumno nunca se activaba (caso dic-2026).
       LEFT JOIN "CURSOS_CAMPAIGN" cc
         ON cc."campaign" = p."campaign" AND cc."tipoCurso" = p."tipoCurso"
        AND cc."horarioCurso" = p."horarioCurso" AND cc."salon" IS NOT DISTINCT FROM p."salon"
      WHERE a."estadoInactivo" = true
        AND COALESCE(a."inicioCurso", cc."inicioCurso") IS NOT NULL
        AND (COALESCE(a."inicioCurso", cc."inicioCurso")::date - INTERVAL '${DIAS_ANTES_ACTIVACION} days') <= CURRENT_DATE
        AND p."aprobacion" = 'Aprobado'
        -- La aprobación deja a PEOPLE activo; quien está inactivo a propósito
        -- (admin, OnHold, contrato anulado) no se reactiva. Sin esto, como el
        -- filtro de fecha también toma cursos YA empezados, cada noche se le
        -- reabría el acceso a todo alumno inactivado (oct-2026).
        AND p."estadoInactivo" IS NOT TRUE
        AND p."fechaOnHold" IS NULL
        AND NOT (p."finalContrato" IS NOT NULL AND ${CONTRACT_EXPIRED_SQL('p."finalContrato"')})
        ${filtroIds}
      ORDER BY "inicio" ASC`,
    params
  )).rows

  const details: ActivacionDetalle[] = []
  for (const a of rows) {
    const nombre = `${a.primerNombre || ''} ${a.primerApellido || ''}`.trim()
    try {
      // Completa también la fecha de inicio si faltaba.
      await query(
        `UPDATE "ACADEMICA" SET "estadoInactivo" = false, "inicioCurso" = COALESCE("inicioCurso", $2), "_updatedDate" = NOW() WHERE "_id" = $1`,
        [a._id, a.inicio]
      )
      // Login por IDENTIDAD (userLogin o numberid), nunca por email: los hermanos
      // comparten el email del apoderado.
      const up = await query(
        `UPDATE "USUARIOS_ROLES"
            SET "activo" = true, "_updatedDate" = NOW()
          WHERE ($2 <> '' AND "userLogin" = $2)
             OR (REPLACE(REPLACE(REPLACE("numberid",'.',''),'-',''),' ','')
                   = REPLACE(REPLACE(REPLACE($1,'.',''),'-',''),' ','')
                 -- Por documento, pero NUNCA la cuenta de otro contrato del mismo
                 -- alumno (una ficha por contrato).
                 AND COALESCE("contrato", '') NOT IN (SELECT COALESCE("contrato", '') FROM "PEOPLE"
                       WHERE "numeroId" = $1 AND COALESCE("contrato", '') NOT IN ('', $3)))`,
        [a.numeroId, a.userLogin || '', a.pcontrato || '']
      )
      // Red de seguridad: agendamientos que falten (idempotente).
      let bookingsCreados = 0
      try {
        bookingsCreados = await generarBookingsBeneficiario(a._id, {
          campaign: a.pcampaign, tipoCurso: a.ptipoCurso, horarioCurso: a.phorarioCurso, salon: a.psalon,
          numeroId: a.numeroId, primerNombre: a.primerNombre, primerApellido: a.primerApellido,
          celular: a.pcelular, plataforma: a.pplataforma,
        })
      } catch (e) {
        console.warn(`activacion-academica: generarBookings falló para ${a._id}:`, e instanceof Error ? e.message : e)
      }
      details.push({ academicId: a._id, nombre, success: true, loginActivado: (up.rowCount ?? 0) > 0, bookingsCreados })
    } catch (err) {
      details.push({ academicId: a._id, nombre, success: false, loginActivado: false, error: err instanceof Error ? err.message : 'Error desconocido' })
    }
  }
  return details
}
