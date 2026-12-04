/**
 * Reporte Académico › pestaña «Cursos»: los informes semanales (salón × semana)
 * con su estado, para cerrarlos en bloque.
 *
 * GET  ?campaign=&curso=&salon=&startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
 *   Un renglón por (salón, semana) en que el salón TUVO clase (ya ocurrida) dentro
 *   del rango — la misma unidad y la misma llave que el cierre del informe
 *   (`REPORTE_ACADEMICO_CIERRE`: curso + salón + campaña + lunes). IMPULSA no aplica.
 *
 * POST { items: [{campaign, curso, salon, semanaInicio}], masivo?: boolean }
 *   Deja cada informe en DEFINITIVO (lo mismo que «Guardar informe» de quien revisa),
 *   salvo los que ya lo están, que se omiten. `masivo=true` lo marca como decisión
 *   administrativa en bloque (`cerradoMasivo`): no cuenta como incumplimiento del
 *   guía en Gestión Coordinación. Sin esa marca cuenta como cerrado por Coordinación.
 *
 * Gate: ACADEMICO.REPORTE_ACADEMICO.REVISAR (el del cierre definitivo). El rol GUIA nunca.
 */
import 'server-only';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { AcademicoPermission } from '@/types/permissions';
import { ForbiddenError, ValidationError } from '@/lib/errors';
import { queryMany, query, enTransaccion } from '@/lib/postgres';
import { generateId } from '@/lib/id-generator';
import { esRolGuia } from '@/services/reporte-academico.service';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ROWS = 3000;
const MAX_CIERRE = 500;

async function gate(session: any) {
  if (esRolGuia(session)) throw new ForbiddenError('El cierre en bloque lo hace quien revisa el informe.');
  await requirePermission(session, AcademicoPermission.REPORTE_ACADEMICO_REVISAR);
}

export const GET = handlerWithAuth(async (request, _ctx, session) => {
  await gate(session);
  const sp = new URL(request.url).searchParams;
  const campaign = (sp.get('campaign') || '').trim();
  const curso = (sp.get('curso') || '').trim();
  const salon = (sp.get('salon') || '').trim();
  const startDate = sp.get('startDate') || '';
  const endDate = sp.get('endDate') || '';
  if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) throw new ValidationError('Fechas en formato YYYY-MM-DD');

  // Opciones de los filtros (en cascada), del catálogo de cursos: no dependen del rango.
  const opciones = await queryMany<any>(
    `SELECT DISTINCT cc."campaign", cc."tipoCurso" AS curso, cc."salon"
       FROM "CURSOS_CAMPAIGN" cc
      WHERE UPPER(COALESCE(cc."tipoCurso",'')) <> 'IMPULSA' AND cc."campaign" IS NOT NULL`);

  const cond: string[] = [];
  const params: any[] = [startDate, endDate];
  if (campaign) { params.push(campaign); cond.push(`cc."campaign" = $${params.length}`); }
  if (curso) { params.push(curso); cond.push(`cc."tipoCurso" = $${params.length}`); }
  if (salon) { params.push(salon); cond.push(`cc."salon" = $${params.length}`); }

  const rows = await queryMany<any>(
    `WITH semanas AS (
       SELECT cc."campaign", cc."tipoCurso" AS curso, cc."salon", cc."guia",
              (date_trunc('week', c."dia" AT TIME ZONE 'America/Santiago'))::date AS "semanaInicio",
              COUNT(*)::int AS sesiones
         FROM "CALENDARIO" c
         JOIN "CURSOS_CAMPAIGN" cc ON cc."_id" = c."cursoCampaignId"
        WHERE c."dia" >= ($1::date)::timestamp AT TIME ZONE 'America/Santiago'
          AND c."dia" <  ($2::date + 1)::timestamp AT TIME ZONE 'America/Santiago'
          AND c."dia" < NOW()
          AND UPPER(COALESCE(cc."tipoCurso",'')) <> 'IMPULSA'
          ${cond.length ? 'AND ' + cond.join(' AND ') : ''}
        GROUP BY 1,2,3,4,5
     )
     SELECT s.*, g."nombreCompleto" AS "guiaNombre",
            COALESCE(ci."estado", 'BORRADOR') AS estado,
            ci."cerradoGuiaPor", ci."cerradoAdminPor", ci."cerradoMasivo",
            (SELECT COUNT(*)::int FROM "PEOPLE" pe
              WHERE pe."tipoUsuario" = 'BENEFICIARIO' AND pe."campaign" = s."campaign"
                AND pe."tipoCurso" = s.curso AND pe."salon" = s."salon"
                AND COALESCE(pe."contrato",'') NOT LIKE 'PRB-%') AS alumnos,
            (SELECT COUNT(*)::int FROM "REPORTE_ACADEMICO_NOTAS" n
              WHERE n."curso" = s.curso AND n."salon" = s."salon" AND n."semanaInicio" = s."semanaInicio"
                AND (n."campaign" = s."campaign" OR n."campaign" IS NULL)) AS "notasGuardadas"
       FROM semanas s
       LEFT JOIN "GUIAS" g ON g."_id" = s."guia"
       LEFT JOIN "REPORTE_ACADEMICO_CIERRE" ci
              ON ci."curso" = s.curso AND ci."salon" = s."salon"
             AND ci."campaign" = s."campaign" AND ci."semanaInicio" = s."semanaInicio"
      ORDER BY s."semanaInicio" DESC, s."campaign", s.curso, s."salon"
      LIMIT ${MAX_ROWS}`,
    params);

  return successResponse({
    rows: rows.map(r => ({ ...r, semanaInicio: String(r.semanaInicio).slice(0, 10) })),
    truncado: rows.length >= MAX_ROWS,
    opciones,
  });
});

export const POST = handlerWithAuth(async (request, _ctx, session) => {
  await gate(session);
  const b = await request.json().catch(() => ({}));
  const masivo = b?.masivo === true;
  const items: { campaign: string; curso: string; salon: string; semanaInicio: string }[] =
    (Array.isArray(b?.items) ? b.items : []).map((i: any) => ({
      campaign: String(i?.campaign || '').trim(), curso: String(i?.curso || '').trim(),
      salon: String(i?.salon || '').trim(), semanaInicio: String(i?.semanaInicio || '').trim(),
    }));
  if (!items.length) throw new ValidationError('No hay informes seleccionados');
  if (items.length > MAX_CIERRE) throw new ValidationError(`Máximo ${MAX_CIERRE} informes por cierre`);
  if (items.some(i => !i.campaign || !i.curso || !i.salon || !DATE_RE.test(i.semanaInicio))) {
    throw new ValidationError('Cada informe debe traer campaña, curso, salón y semana');
  }
  const email = (session as any)?.user?.email || 'desconocido';

  return successResponse(await enTransaccion(async () => {
    let cerrados = 0, omitidos = 0;
    for (const i of items) {
      // El estado sólo avanza: un DEFINITIVO no se toca (ni su autor ni su fecha).
      const r = await query(
        `INSERT INTO "REPORTE_ACADEMICO_CIERRE"
           ("_id","curso","salon","campaign","semanaInicio","estado","cerradoAdminPor","cerradoAdminEn","cerradoMasivo")
         VALUES ($1,$2,$3,$4,$5,'DEFINITIVO',$6,NOW(),$7)
         ON CONFLICT ("curso","salon","campaign","semanaInicio") DO UPDATE SET
           "estado" = 'DEFINITIVO', "cerradoAdminPor" = EXCLUDED."cerradoAdminPor",
           "cerradoAdminEn" = NOW(), "cerradoMasivo" = EXCLUDED."cerradoMasivo", "_updatedDate" = NOW()
         WHERE "REPORTE_ACADEMICO_CIERRE"."estado" <> 'DEFINITIVO'`,
        [generateId('rac'), i.curso, i.salon, i.campaign, i.semanaInicio, email, masivo]);
      if ((r.rowCount ?? 0) > 0) cerrados++; else omitidos++;
    }
    return { cerrados, omitidos };
  }));
});
