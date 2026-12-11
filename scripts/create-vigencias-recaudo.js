/**
 * Recaudos › Vigencias: período de cobro de cada mes.
 *  - VIGENCIAS_RECAUDO: una por año+mes (el mes en que TERMINA). primerDia/ultimoDia
 *    son fechas de Chile: empieza a las 00:00 del primer día y termina a las 24:00 del
 *    último. opcionalDesde = primer día en que un contrato nuevo pasa a ser opcional.
 *  - VIGENCIAS_RECAUDO_EXTENSIONES: ultimoDia ampliado para UN gestor en una vigencia.
 *
 * Idempotente. Dry-run por defecto; --apply escribe.
 * Uso: node scripts/create-vigencias-recaudo.js [--apply]
 */
require('dotenv').config({ path: '.env.local' });
const { Client } = require('pg');
const APPLY = process.argv.includes('--apply');

const SQL = [
  `CREATE TABLE IF NOT EXISTS "VIGENCIAS_RECAUDO" (
     "_id"           VARCHAR(64) PRIMARY KEY,
     "anio"          INTEGER NOT NULL,
     "mes"           INTEGER NOT NULL CHECK ("mes" BETWEEN 1 AND 12),
     "primerDia"     DATE NOT NULL,
     "ultimoDia"     DATE NOT NULL,
     "opcionalDesde" DATE NOT NULL,
     "creadoPor"     VARCHAR(150),
     "_createdDate"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     "_updatedDate"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CONSTRAINT "vigencias_recaudo_anio_mes_uq" UNIQUE ("anio", "mes"),
     CONSTRAINT "vigencias_recaudo_rango_ck" CHECK ("ultimoDia" >= "primerDia"),
     CONSTRAINT "vigencias_recaudo_opcional_ck" CHECK ("opcionalDesde" BETWEEN "primerDia" AND "ultimoDia")
   )`,
  `CREATE TABLE IF NOT EXISTS "VIGENCIAS_RECAUDO_EXTENSIONES" (
     "_id"          VARCHAR(64) PRIMARY KEY,
     "vigenciaId"   VARCHAR(64) NOT NULL REFERENCES "VIGENCIAS_RECAUDO"("_id") ON DELETE CASCADE,
     "gestorId"     VARCHAR(255) NOT NULL,
     "ultimoDia"    DATE NOT NULL,
     "motivo"       TEXT,
     "creadoPor"    VARCHAR(150),
     "_createdDate" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CONSTRAINT "vigencias_ext_uq" UNIQUE ("vigenciaId", "gestorId")
   )`,
];

(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL.replace(/\?.*$/, ''), ssl: { rejectUnauthorized: false } });
  await db.connect();
  try {
    await db.query("SET lock_timeout = '5s'");
    for (const s of SQL) { console.log(s.split('\n')[0]); if (APPLY) await db.query(s); }
    console.log(APPLY ? 'Aplicado.' : 'Ensayo: nada escrito (usa --apply).');
  } finally { await db.end(); }
})().catch(e => { console.error(e.message); process.exit(1); });
