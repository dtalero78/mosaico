/**
 * Recupera lo que borró una regeneración masiva de cursos (4-dic-2026: «Recolocar
 * clases» tras declarar el receso de fin de año regeneró 140 cursos).
 *
 * Regenerar borra y recrea los eventos y agendamientos de cada curso con ids NUEVOS:
 * se conservaban sólo 7 columnas de asistencia, así que se perdieron el cierre de las
 * sesiones (Registrar Sesión, Time Out, notas del guía) y en los agendamientos las
 * anotaciones, la rúbrica, las faltas justificadas, los casos, quién agendó y las
 * cancelaciones. Además quedaron apuntando a ids muertos las tablas que guardan el id
 * del evento o del agendamiento (gestión de inasistencias, casos, autorizaciones,
 * accesos a Zoom, evaluaciones…).
 *
 * Fuente: una copia de la base restaurada a un minuto ANTERIOR a la regeneración
 * (`doctl databases create … --restore-from-timestamp`), pasada en RESCATE_URL.
 *
 * Emparejamiento (los ids cambiaron):
 *   evento        → (cursoCampaignId, dia)
 *   agendamiento  → (evento emparejado, idEstudiante)
 *
 * Reglas:
 *   - Cierre de sesión: se repone si el evento actual NO está cerrado, o si lo cerró
 *     el cierre en bloque re-corrido hoy (CIERRE_MASIVO con fecha posterior a la
 *     regeneración). Un cierre hecho por un guía después de la regeneración se respeta.
 *   - Agendamientos: se reponen las columnas sólo si el agendamiento no se tocó
 *     después de la regeneración (_updatedDate <= FIN_REGEN).
 *   - Referencias: se cambia el id viejo por el nuevo sólo donde el id viejo ya no
 *     existe; en tablas con llave única no se duplica.
 *
 * Uso: RESCATE_URL=postgres://… node scripts/recuperar-regeneracion-cursos.js
 *        [--ini=2026-12-04T17:00:00Z] [--fin=2026-12-04T17:51:00Z] [--apply]
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const { Client } = require('pg');
const crypto = require('crypto');

const arg = (k, d) => (process.argv.find(a => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const INI = arg('ini', '2026-12-04T17:00:00Z');
const FIN = arg('fin', '2026-12-04T17:51:00Z');
const APPLY = process.argv.includes('--apply');
const strip = u => u.replace(/[?&]sslmode=[^&]*/, '');

const COLS_BOOKING = [
  'asistencia', 'asistio', 'participacion', 'noAprobo', 'cancelo', 'calificacion', 'anotaciones', 'comentarios',
  'advisorAnotaciones', 'actividadPropuesta', 'asignadoPor', 'origen', 'agendadoPor', 'agendadoPorEmail',
  'agendadoPorRol', 'fechaAgendamiento', 'movimientoAcademico', 'casoAtencion', 'hePuntualidad', 'heAsignacion',
  'daDominio', 'daDesafio', 'acPermanencia', 'acRespeto', 'acDisposicion', 'escusa', 'justificaescusa',
  'sobrecupoAutorizadoPor', 'sobrecupoAutorizadoEn', 'rubricaEvaluada', 'acMicrofono', 'canceladoPor',
  'canceladoEn', 'motivoCancelacion', 'trasladadoAEvento',
];
// [tabla, columna, 'evento'|'booking', únicaPorColumna, filtro extra]
const REFS = [
  ['INASISTENCIA_GESTION', 'bookingId', 'booking', true, ''],
  ['CASOS_REPORTES', 'bookingId', 'booking', false, ''],
  ['CASOS_REPORTES', 'eventoId', 'evento', false, ''],
  ['CASOS_ATENCION', 'eventoOrigenId', 'evento', false, ''],
  ['GESTION_AUTORIZACIONES', 'refId', 'evento', true, `AND t."tipo" = 'SESION'`],
  ['ZOOM_ACCESOS', 'bookingId', 'booking', false, ''],
  ['ZOOM_ACCESOS', 'eventoId', 'evento', false, ''],
  ['ACADEMICA_BOOKING_EVALUATIONS', 'bookingId', 'booking', true, ''],
  ['ACADEMICA_BOOKING_EVALUATIONS', 'eventoId', 'evento', false, ''],
  ['COMPLEMENTARIA_ATTEMPTS', 'bookingId', 'booking', false, ''],
  ['ADVISOR_NOTES_AUDIT', 'eventoId', 'evento', false, ''],
  ['ADVISOR_EVENT_LOG', 'eventoId', 'evento', false, ''],
  ['LINK_CONTINGENCIA_ENVIOS', 'eventoId', 'evento', false, ''],
];

(async () => {
  if (!process.env.RESCATE_URL) throw new Error('Falta RESCATE_URL (copia restaurada)');
  const A = new Client({ connectionString: strip(process.env.RESCATE_URL), ssl: { rejectUnauthorized: false } });
  const B = new Client({ connectionString: strip(process.env.DATABASE_URL), ssl: { rejectUnauthorized: false } });
  await A.connect(); await B.connect();
  await B.query(`SET statement_timeout = '600s'`);

  // Cursos regenerados = los que tienen eventos creados en la ventana.
  const cursos = (await B.query(
    `SELECT DISTINCT "cursoCampaignId" id FROM "CALENDARIO" WHERE "_createdDate" BETWEEN $1 AND $2 AND "cursoCampaignId" IS NOT NULL`,
    [INI, FIN])).rows.map(r => r.id);
  console.log({ modo: APPLY ? 'APLICAR' : 'ENSAYO', ventana: [INI, FIN], cursos: cursos.length });

  const evA = (await A.query(
    `SELECT "_id","cursoCampaignId","dia","sesionCerrada","fechaCierreSesion","motivoCierre","timeout","notasadvisor"
       FROM "CALENDARIO" WHERE "cursoCampaignId" = ANY($1)`, [cursos])).rows;
  const evB = (await B.query(
    `SELECT "_id","cursoCampaignId","dia","sesionCerrada","fechaCierreSesion","motivoCierre","timeout","notasadvisor"
       FROM "CALENDARIO" WHERE "cursoCampaignId" = ANY($1)`, [cursos])).rows;
  const kEv = e => `${e.cursoCampaignId}|${new Date(e.dia).toISOString()}`;
  const nuevoPorClave = new Map(evB.map(e => [kEv(e), e]));
  const mapEv = new Map();
  for (const e of evA) { const n = nuevoPorClave.get(kEv(e)); if (n && n._id !== e._id) mapEv.set(e._id, n); }

  // 1) Cierres de sesión
  const finRegen = new Date(FIN).getTime();
  const cierres = [];
  for (const e of evA) {
    const n = mapEv.get(e._id);
    if (!n) continue;
    if (!(e.sesionCerrada === true || e.timeout || (e.notasadvisor || '').trim())) continue;
    const pisable = n.sesionCerrada !== true
      || (n.motivoCierre === 'CIERRE_MASIVO' && n.fechaCierreSesion && new Date(n.fechaCierreSesion).getTime() >= new Date(INI).getTime());
    if (!pisable) continue;
    cierres.push({ antes: n, despues: e, id: n._id });
  }

  // 2) Agendamientos
  const colsSel = COLS_BOOKING.map(c => `b."${c}"`).join(',');
  const bkA = (await A.query(
    `SELECT b."_id", COALESCE(b."eventoId", b."idEvento") ev, b."idEstudiante", ${colsSel}
       FROM "ACADEMICA_BOOKINGS" b WHERE COALESCE(b."eventoId", b."idEvento") = ANY($1)`, [evA.map(e => e._id)])).rows;
  const bkB = (await B.query(
    `SELECT b."_id", COALESCE(b."eventoId", b."idEvento") ev, b."idEstudiante", b."_updatedDate"
       FROM "ACADEMICA_BOOKINGS" b WHERE COALESCE(b."eventoId", b."idEvento") = ANY($1)`, [evB.map(e => e._id)])).rows;
  const bkNuevo = new Map(bkB.map(b => [`${b.ev}|${b.idEstudiante}`, b]));
  const mapBk = new Map();
  const reponer = [];
  for (const b of bkA) {
    const ne = mapEv.get(b.ev); if (!ne) continue;
    const nb = bkNuevo.get(`${ne._id}|${b.idEstudiante}`); if (!nb) continue;
    mapBk.set(b._id, nb._id);
    if (new Date(nb._updatedDate).getTime() <= finRegen) reponer.push({ id: nb._id, ...Object.fromEntries(COLS_BOOKING.map(c => [c, b[c]])) });
  }

  // 3) Referencias a ids muertos
  const refs = [];
  for (const [t, col, tipo, unica, extra] of REFS) {
    const exists = (await B.query(`SELECT to_regclass($1) r`, [`"${t}"`])).rows[0].r;
    if (!exists) continue;
    const m = tipo === 'evento' ? new Map([...mapEv].map(([o, n]) => [o, n._id])) : mapBk;
    const viejos = [...m.keys()];
    const n = (await B.query(`SELECT COUNT(*)::int n FROM "${t}" t WHERE t."${col}" = ANY($1) ${extra}`, [viejos])).rows[0].n;
    refs.push({ t, col, tipo, unica, extra, m, n });
  }

  console.table([
    { que: 'eventos emparejados', n: mapEv.size, de: evA.length },
    { que: 'cierres de sesión a reponer', n: cierres.length },
    { que: '  … de ellos cerradas por guía/coordinación (no en bloque)', n: cierres.filter(c => c.despues.sesionCerrada && c.despues.motivoCierre !== 'CIERRE_MASIVO').length },
    { que: 'agendamientos emparejados', n: mapBk.size, de: bkA.length },
    { que: 'agendamientos a reponer (no tocados después)', n: reponer.length },
    ...refs.map(r => ({ que: `referencias ${r.t}.${r.col}`, n: r.n })),
  ]);
  const conDatos = k => reponer.filter(r => r[k] !== null && r[k] !== false && r[k] !== '').length;
  console.log('agendamientos con dato a reponer:', Object.fromEntries(
    ['advisorAnotaciones', 'anotaciones', 'rubricaEvaluada', 'escusa', 'casoAtencion', 'agendadoPor', 'canceladoPor'].map(k => [k, conDatos(k)])));

  if (!APPLY) { console.log('ENSAYO: no se escribió nada. Repetir con --apply.'); await A.end(); await B.end(); return; }

  await B.query('BEGIN');
  try {
    await B.query(
      `INSERT INTO "PURGE_LOG" ("_id","tipoPurga","snapshot","motivo","realizadoPor","realizadoPorNombre","filasBorradas","_createdDate")
       VALUES ($1,'RECUPERACION_REGENERACION',$2,$3,'admin@mosaico.com','Super Admin',$4,NOW())`,
      [crypto.randomUUID(), JSON.stringify({ cierresAntes: cierres.map(c => c.antes), agendamientos: reponer.map(r => r.id) }),
       `Recuperación desde copia restaurada de la regeneración ${INI}–${FIN}`,
       JSON.stringify({ cierres: cierres.length, agendamientos: reponer.length, refs: refs.map(r => [`${r.t}.${r.col}`, r.n]) })]);

    if (cierres.length) {
      const d = cierres.map(c => c.despues);
      await B.query(
        `UPDATE "CALENDARIO" c SET "sesionCerrada" = v.cerrada, "fechaCierreSesion" = v.fc, "motivoCierre" = v.mot,
                "timeout" = v.tout, "notasadvisor" = v.notas
           FROM (SELECT unnest($1::text[]) id, unnest($2::boolean[]) cerrada, unnest($3::timestamptz[]) fc,
                        unnest($4::text[]) mot, unnest($5::text[]) tout, unnest($6::text[]) notas) v
          WHERE c."_id" = v.id`,
        [cierres.map(c => c.id), d.map(x => x.sesionCerrada === true), d.map(x => x.fechaCierreSesion),
         d.map(x => x.motivoCierre), d.map(x => x.timeout), d.map(x => x.notasadvisor)]);
    }

    if (reponer.length) {
      const tipos = Object.fromEntries((await B.query(
        `SELECT column_name, data_type FROM information_schema.columns WHERE table_name='ACADEMICA_BOOKINGS'`)).rows
        .map(r => [r.column_name, r.data_type]));
      const set = COLS_BOOKING.map(c => `"${c}" = v."${c}"`).join(', ');
      const def = COLS_BOOKING.map(c => `"${c}" ${tipos[c]}`).join(', ');
      for (let i = 0; i < reponer.length; i += 5000) {
        await B.query(
          `UPDATE "ACADEMICA_BOOKINGS" b SET ${set}
             FROM jsonb_to_recordset($1::jsonb) AS v(id text, ${def})
            WHERE b."_id" = v.id`, [JSON.stringify(reponer.slice(i, i + 5000))]);
      }
    }

    for (const r of refs) {
      if (!r.n) continue;
      const viejos = [...r.m.keys()], nuevos = viejos.map(k => r.m.get(k));
      await B.query(
        `UPDATE "${r.t}" t SET "${r.col}" = m.nuevo
           FROM unnest($1::text[], $2::text[]) AS m(viejo, nuevo)
          WHERE t."${r.col}" = m.viejo ${r.extra}
            ${r.unica ? `AND NOT EXISTS (SELECT 1 FROM "${r.t}" t2 WHERE t2."${r.col}" = m.nuevo ${r.extra.replace(/t\./g, 't2.')})` : ''}`,
        [viejos, nuevos]);
    }
    await B.query('COMMIT');
    console.log('Aplicado.');
  } catch (e) {
    await B.query('ROLLBACK'); throw e;
  } finally { await A.end(); await B.end(); }
})().catch(e => { console.error(e); process.exit(1); });
