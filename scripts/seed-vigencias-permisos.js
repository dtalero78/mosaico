/**
 * Recaudos › Vigencias: da los permisos nuevos a los roles que mandan en Recaudos.
 *  - VER, GESTIONAR y EXTENDER: RECAUDOS_JEFE y ADMIN_JEFE.
 *  - VER: RECAUDOS_ASESOR (sus informes leen las vigencias).
 * Idempotente. Dry-run por defecto; --apply escribe.
 * Uso: node scripts/seed-vigencias-permisos.js [--apply]
 */
require('dotenv').config({ path: '.env.local' });
const { Client } = require('pg');
const APPLY = process.argv.includes('--apply');
const V = 'RECAUDOS.VIGENCIAS.VER', G = 'RECAUDOS.VIGENCIAS.GESTIONAR', E = 'RECAUDOS.VIGENCIAS.EXTENDER';
const PLAN = { RECAUDOS_JEFE: [V, G, E], ADMIN_JEFE: [V, G, E], RECAUDOS_ASESOR: [V] };

(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL.replace(/\?.*$/, ''), ssl: { rejectUnauthorized: false } });
  await db.connect();
  try {
    for (const [rol, nuevos] of Object.entries(PLAN)) {
      const r = await db.query(`SELECT "permisos" FROM "ROL_PERMISOS" WHERE "rol" = $1`, [rol]);
      if (!r.rows.length) { console.log(rol, '→ no existe'); continue; }
      const actual = typeof r.rows[0].permisos === 'string' ? JSON.parse(r.rows[0].permisos) : r.rows[0].permisos;
      const faltan = nuevos.filter(p => !actual.includes(p));
      console.log(rol, faltan.length ? `→ agrega ${faltan.join(', ')}` : '→ ya los tiene');
      if (APPLY && faltan.length) {
        await db.query(`UPDATE "ROL_PERMISOS" SET "permisos" = $2::jsonb, "_updatedDate" = NOW() WHERE "rol" = $1`,
          [rol, JSON.stringify([...actual, ...faltan])]);
      }
    }
    console.log(APPLY ? 'Aplicado.' : 'Ensayo: nada escrito (usa --apply).');
  } finally { await db.end(); }
})().catch(e => { console.error(e.message); process.exit(1); });
