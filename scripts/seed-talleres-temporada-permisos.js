/**
 * Siembra los permisos de Receso y de Talleres de temporada:
 *  - ACADEMICO.SUSPENDER_SESIONES.RECESO  → a quien ya tiene ...SUSPENDER_SESIONES.GESTION
 *  - SERVICIO.TALLERES_TEMPORADA.{VER,CREAR,GESTIONAR} → a quien ya tiene
 *    SERVICIO.TALLERES.GESTION_USUARIO (los roles de Servicio que ya gestionan talleres)
 * SUPER_ADMIN y ADMIN pasan por bypass. Idempotente: no duplica.
 *
 * Uso: node scripts/seed-talleres-temporada-permisos.js [--apply]
 */
const { Pool } = require('pg');
require('dotenv').config({ path: '.env.local' });
const APPLY = process.argv.includes('--apply');
const pool = new Pool({ connectionString: (process.env.DATABASE_URL || '').replace(/\?.*$/, ''), ssl: { rejectUnauthorized: false } });

const REGLAS = [
  { si: 'ACADEMICO.SUSPENDER_SESIONES.GESTION', dar: ['ACADEMICO.SUSPENDER_SESIONES.RECESO'] },
  { si: 'SERVICIO.TALLERES.GESTION_USUARIO', dar: ['SERVICIO.TALLERES_TEMPORADA.VER', 'SERVICIO.TALLERES_TEMPORADA.CREAR', 'SERVICIO.TALLERES_TEMPORADA.GESTIONAR'] },
];

(async () => {
  const { rows } = await pool.query(`SELECT "rol","permisos" FROM "ROL_PERMISOS"`);
  const plan = [];
  for (const r of rows) {
    const permisos = Array.isArray(r.permisos) ? r.permisos : [];
    const faltan = [];
    for (const regla of REGLAS) if (permisos.includes(regla.si)) faltan.push(...regla.dar.filter((p) => !permisos.includes(p)));
    if (faltan.length) plan.push({ rol: r.rol, faltan, permisos });
  }
  if (!plan.length) { console.log('✓ Nada que hacer.'); await pool.end(); return; }
  for (const p of plan) console.log(`${p.rol}: + ${p.faltan.join(', ')}`);
  if (!APPLY) { console.log('\n(ensayo) Reejecuta con --apply.'); await pool.end(); return; }
  for (const p of plan) {
    await pool.query(`UPDATE "ROL_PERMISOS" SET "permisos" = $2::jsonb, "_updatedDate" = NOW() WHERE "rol" = $1`, [p.rol, JSON.stringify([...p.permisos, ...p.faltan])]);
  }
  console.log(`\n✅ ${plan.length} rol(es) actualizados.`);
  await pool.end();
})().catch(async (e) => { console.error('❌', e.message); await pool.end(); process.exit(1); });
