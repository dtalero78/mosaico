/**
 * Cierre administrativo en bloque de las sesiones sin registrar anteriores a una fecha.
 *
 * Uso: node scripts/cierre-masivo-sesiones.js [--hasta=2026-10-01] [--actor=admin@mosaico.com] [--apply]
 *      node scripts/cierre-masivo-sesiones.js --solo-cursos-cerrados [--apply]
 *        → sólo las sesiones ya ocurridas de cursos CERRADOS (su final y su última
 *          clase ya pasaron, hora de Chile); --hasta pasa a ser hoy.
 *
 * Reglas (decididas con el usuario, 30-nov-2026):
 *   - Se cierran TODOS los eventos de CALENDARIO con dia < hasta (hora de Chile) y
 *     sesionCerrada no verdadera.
 *   - Asistencia: SÓLO en los eventos donde nadie tenía asistencia marcada, que no
 *     sean NIVELACION, y sólo a los alumnos ACTIVOS (ACADEMICA.estadoInactivo no
 *     verdadero) con agendamiento no cancelado. En los eventos parciales la falta
 *     que dejó el guía se respeta; los inactivos quedan ausentes.
 *   - motivoCierre: 'SIN_ASISTENTES' si tras el proceso el evento no tiene ningún
 *     presente; si no, 'CIERRE_MASIVO' (no cuenta como gestión de Coordinación).
 *   - timeout = hora de FIN de la clase (duración real) en hora de Chile.
 *   - notasadvisor: se conserva lo escrito por el guía; si está vacío, nota de cierre.
 *   - Snapshot previo en PURGE_LOG (tipoPurga 'CIERRE_MASIVO_SESIONES') para revertir.
 * Ensayo por defecto: no escribe nada sin --apply.
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const { Client } = require('pg');
const crypto = require('crypto');

const arg = (k, d) => (process.argv.find(a => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
const SOLO_CERRADOS = process.argv.includes('--solo-cursos-cerrados');
const HOY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
const HASTA = SOLO_CERRADOS ? arg('hasta', HOY) : arg('hasta', '2026-10-01');
// Curso cerrado = su finalCurso y su última clase ya pasaron (la última clase puede
// caer después del final por los festivos corridos).
const FILTRO_CERRADOS = `AND c."cursoCampaignId" IN (
    SELECT cc."_id" FROM "CURSOS_CAMPAIGN" cc
     WHERE GREATEST(cc."finalCurso",
             (SELECT MAX((x."dia" AT TIME ZONE 'America/Santiago')::date) FROM "CALENDARIO" x WHERE x."cursoCampaignId" = cc."_id"))
           < (NOW() AT TIME ZONE 'America/Santiago')::date)`;
const ETIQUETA = SOLO_CERRADOS ? 'sesiones de cursos ya cerrados' : `sesiones anteriores al ${HASTA}`;
const ACTOR = arg('actor', 'admin@mosaico.com');
const APPLY = process.argv.includes('--apply');
const TZ = 'America/Santiago';

// Misma regla que src/lib/event-duration.ts: duracionMin propio > horario del curso > tipo.
const POR_TIPO = { NIVELACION: 30, GRADUACION: 30, ENTRENAMIENTO: 150, EVALUACION: 150 };
function duracion(ev) {
  const propia = Number(ev.duracionMin);
  if (Number.isFinite(propia) && propia > 0) return propia;
  const m = String(ev.nombreEvento || '').match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
  if (m) {
    const d = (+m[3] * 60 + +m[4]) - (+m[1] * 60 + +m[2]);
    if (d > 0) return d;
  }
  return POR_TIPO[String(ev.tipo || '').toUpperCase()] ?? 60;
}

(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/, ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  await c.query(`SET statement_timeout = '180s'`);
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL lock_timeout = '5s'`);

    const { rows: eventos } = await c.query(
      `SELECT c."_id", c."tipo", c."dia", c."nombreEvento", c."duracionMin", c."advisor",
              c."sesionCerrada", c."fechaCierreSesion", c."motivoCierre", c."timeout", c."notasadvisor"
         FROM "CALENDARIO" c
        WHERE c."dia" < ($1::date)::timestamp AT TIME ZONE '${TZ}'
          AND c."sesionCerrada" IS NOT TRUE
          ${SOLO_CERRADOS ? FILTRO_CERRADOS : ''}
        FOR UPDATE OF c`, [HASTA]);
    const ids = eventos.map(e => e._id);

    const { rows: bks } = await c.query(
      `SELECT b."_id", COALESCE(b."eventoId", b."idEvento") AS ev, b."studentId", b."asistio", b."asistencia",
              b."cancelo",
              -- En cursos cerrados, quien quedó inactivo SÓLO por el cierre del curso
              -- (Ajuste Cursos › Cierre) estaba activo cuando se dictó la clase.
              (a."estadoInactivo" IS TRUE
                AND NOT ($2::boolean AND COALESCE(p."suspenddata"->>'motivo','') LIKE 'Curso cerrado en Ajuste Cursos%')) AS inactivo
         FROM "ACADEMICA_BOOKINGS" b
         LEFT JOIN "ACADEMICA" a ON a."_id" = b."studentId"
         LEFT JOIN "PEOPLE" p ON p."_id" = COALESCE(a."peopleId", a."studentId")
        WHERE (b."eventoId" = ANY($1) OR b."idEvento" = ANY($1)) AND b."cancelo" IS NOT TRUE`, [ids, SOLO_CERRADOS]);

    const porEv = new Map(ids.map(id => [id, []]));
    for (const b of bks) porEv.get(b.ev)?.push(b);

    const aMarcar = [];
    const plan = eventos.map(ev => {
      const lista = porEv.get(ev._id) || [];
      const presentes = lista.filter(b => b.asistio || b.asistencia).length;
      let marcados = [];
      if (lista.length > 0 && presentes === 0 && String(ev.tipo).toUpperCase() !== 'NIVELACION') {
        marcados = lista.filter(b => !b.inactivo);
        aMarcar.push(...marcados);
      }
      const finales = presentes + marcados.length;
      const fin = new Date(new Date(ev.dia).getTime() + duracion(ev) * 60000);
      const timeout = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(fin);
      return { ev, motivo: finales > 0 ? 'CIERRE_MASIVO' : 'SIN_ASISTENTES', timeout, marcados: marcados.length };
    });

    const resumen = {
      eventos: plan.length,
      guias: new Set(eventos.map(e => e.advisor)).size,
      CIERRE_MASIVO: plan.filter(p => p.motivo === 'CIERRE_MASIVO').length,
      SIN_ASISTENTES: plan.filter(p => p.motivo === 'SIN_ASISTENTES').length,
      eventosConMarcado: plan.filter(p => p.marcados > 0).length,
      agendamientosMarcados: aMarcar.length,
      alumnosMarcados: new Set(aMarcar.map(b => b.studentId)).size,
    };
    console.log(APPLY ? 'APLICANDO' : 'ENSAYO (sin --apply no se escribe nada)', { hasta: HASTA, soloCursosCerrados: SOLO_CERRADOS, actor: ACTOR });
    console.table([resumen]);
    console.log('Muestra Time Out:', plan.slice(0, 5).map(p => `${p.ev.tipo} ${new Date(p.ev.dia).toISOString()} → ${p.timeout} (${p.motivo})`));

    if (!APPLY) { await c.query('ROLLBACK'); return; }

    await c.query(
      `INSERT INTO "PURGE_LOG" ("_id","tipoPurga","snapshot","motivo","realizadoPor","realizadoPorNombre","filasBorradas","_createdDate")
       VALUES ($1,'CIERRE_MASIVO_SESIONES',$2,$3,$4,'Super Admin',$5,NOW())`,
      [crypto.randomUUID(),
       JSON.stringify({ eventos, bookingsMarcados: aMarcar.map(b => ({ _id: b._id, asistio: b.asistio, asistencia: b.asistencia })) }),
       `Cierre administrativo en bloque de ${ETIQUETA}`, ACTOR, JSON.stringify(resumen)]);

    await c.query(
      `UPDATE "CALENDARIO" c
          SET "sesionCerrada" = true, "fechaCierreSesion" = NOW(),
              "motivoCierre" = u.motivo, "timeout" = u.timeout,
              "notasadvisor" = COALESCE(NULLIF(TRIM(c."notasadvisor"), ''), $4)
         FROM unnest($1::text[], $2::text[], $3::text[]) AS u(id, motivo, timeout)
        WHERE c."_id" = u.id AND c."sesionCerrada" IS NOT TRUE`,
      [plan.map(p => p.ev._id), plan.map(p => p.motivo), plan.map(p => p.timeout),
       `Cierre administrativo en bloque (${ETIQUETA}) — Super Admin (${ACTOR}).`]);

    if (aMarcar.length) {
      await c.query(
        `UPDATE "ACADEMICA_BOOKINGS" SET "asistio" = true, "asistencia" = true, "_updatedDate" = NOW()
          WHERE "_id" = ANY($1::text[])`, [aMarcar.map(b => b._id)]);
    }
    await c.query('COMMIT');
    console.log('Aplicado.');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    console.error('ERROR, no se escribió nada:', e.message);
    process.exitCode = 1;
  } finally {
    await c.end();
  }
})();
