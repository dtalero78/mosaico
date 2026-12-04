/**
 * Traslado de vigencia del Libro de Producción (portado de LGS, dic-2026).
 *
 * PEOPLE (sólo se usa en el TITULAR):
 *   - "vigenciaLocal"    TIMESTAMP sin zona: fecha-hora LOCAL (del país) que ubica el contrato en
 *                        vigencia y semana cuando fue trasladado. NULL = manda la fecha de creación.
 *   - "vigenciaTraslado" JSONB: { desde:{anio,mes,semana,etiqueta}, hacia:{...}, motivo, por, en }
 * + índice parcial para traer los trasladados de un rango.
 *
 *   node scripts/add-traslado-vigencia.js           # ensayo: muestra el SQL
 *   node scripts/add-traslado-vigencia.js --apply   # lo ejecuta (idempotente)
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const { Client } = require('pg');

const SQL = [
  `SET lock_timeout = '5s'`,
  `ALTER TABLE "PEOPLE" ADD COLUMN IF NOT EXISTS "vigenciaLocal" TIMESTAMP`,
  `ALTER TABLE "PEOPLE" ADD COLUMN IF NOT EXISTS "vigenciaTraslado" JSONB`,
  `CREATE INDEX IF NOT EXISTS idx_people_vigencia_local ON "PEOPLE" ("vigenciaLocal") WHERE "vigenciaLocal" IS NOT NULL`,
];

(async () => {
  if (!process.argv.includes('--apply')) {
    console.log('Ensayo. SQL a ejecutar:\n' + SQL.join(';\n') + ';\n\nUse --apply.');
    return;
  }
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  try { for (const s of SQL) { await c.query(s); console.log('OK', s); } } finally { await c.end(); }
})();
