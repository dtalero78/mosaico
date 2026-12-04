/**
 * Corrige fechaContrato / inicioContrato guardadas con el día UTC en vez del de Chile.
 *
 * Hasta dic-2026 Crear Contrato guardaba "fechaContrato" = NOW()::date y la firma
 * "inicioContrato" = NOW()::date. Con el servidor en UTC, todo contrato creado
 * (o firmado) después de las 21:00 de Chile (20:00 en invierno) quedó fechado el
 * día SIGUIENTE. Este script los devuelve al día de Chile.
 *
 * Sólo toca filas donde la fecha guardada coincide EXACTO con el día UTC del
 * evento y difiere del día de Chile (así no pisa fechas puestas a mano ni las
 * de contratos migrados, que traen la fecha real del papel).
 *   - fechaContrato: evento = _createdDate, sólo origen POSTGRES y no migrados.
 *   - inicioContrato: evento = consentimientoDeclarativo.timestampAcceptacion.
 * NO toca finalContrato (moverlo le quitaría un día de vigencia al alumno).
 *
 * Uso: node scripts/corregir-fecha-contrato-utc.js [--apply]
 * Respaldo: .mosaico-tmp/backup-fecha-contrato-utc-<ts>.json
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const fs = require('fs');
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const TZ = 'America/Santiago';

const SQL_FECHA = `
  FROM "PEOPLE" WHERE "fechaContrato" IS NOT NULL AND "origen" = 'POSTGRES'
   AND COALESCE("altaMigracion", false) = false
   AND "fechaContrato" = ("_createdDate" AT TIME ZONE 'UTC')::date
   AND "fechaContrato" <> ("_createdDate" AT TIME ZONE '${TZ}')::date`;

const TS = `("consentimientoDeclarativo"->>'timestampAcceptacion')::timestamptz`;
const SQL_INICIO = `
  FROM "PEOPLE" WHERE "inicioContrato" IS NOT NULL
   AND "consentimientoDeclarativo" ? 'timestampAcceptacion'
   AND "inicioContrato" = (${TS} AT TIME ZONE 'UTC')::date
   AND "inicioContrato" <> (${TS} AT TIME ZONE '${TZ}')::date`;

(async () => {
  const c = new Client({
    connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/, ''),
    ssl: { rejectUnauthorized: false },
  });
  await c.connect();
  try {
    const f = await c.query(`SELECT "_id","contrato","tipoUsuario","fechaContrato"::text AS antes,
        ("_createdDate" AT TIME ZONE '${TZ}')::date::text AS despues ${SQL_FECHA} ORDER BY "contrato"`);
    const i = await c.query(`SELECT "_id","contrato","tipoUsuario","inicioContrato"::text AS antes,
        (${TS} AT TIME ZONE '${TZ}')::date::text AS despues ${SQL_INICIO} ORDER BY "contrato"`);
    console.log(`fechaContrato a corregir: ${f.rows.length} fila(s)`);
    console.log(`inicioContrato a corregir: ${i.rows.length} fila(s)`);
    for (const r of f.rows.slice(0, 10)) console.log('  fechaContrato', r.contrato, r.tipoUsuario, r.antes, '→', r.despues);
    for (const r of i.rows.slice(0, 10)) console.log('  inicioContrato', r.contrato, r.tipoUsuario, r.antes, '→', r.despues);

    if (!APPLY) { console.log('\nEnsayo: no se escribió nada. Use --apply para aplicar.'); return; }

    fs.mkdirSync('.mosaico-tmp', { recursive: true });
    const file = `.mosaico-tmp/backup-fecha-contrato-utc-${Date.now()}.json`;
    fs.writeFileSync(file, JSON.stringify({ fechaContrato: f.rows, inicioContrato: i.rows }, null, 1));

    await c.query('BEGIN');
    const uf = await c.query(`UPDATE "PEOPLE" SET "fechaContrato" = ("_createdDate" AT TIME ZONE '${TZ}')::date,
        "_updatedDate" = NOW() WHERE "_id" IN (SELECT "_id" ${SQL_FECHA})`);
    const ui = await c.query(`UPDATE "PEOPLE" SET "inicioContrato" = (${TS} AT TIME ZONE '${TZ}')::date,
        "_updatedDate" = NOW() WHERE "_id" IN (SELECT "_id" ${SQL_INICIO})`);
    await c.query('COMMIT');
    console.log(`\nAplicado: fechaContrato ${uf.rowCount}, inicioContrato ${ui.rowCount}. Respaldo: ${file}`);
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await c.end();
  }
})();
