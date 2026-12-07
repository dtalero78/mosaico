/**
 * Siembra SERVICIO.NIVELACIONES.DEPURACION (pestaña Depuración de Nivelaciones,
 * dic-2026) a los roles del Área de Nivelación. Nunca al rol GUIA.
 * SUPER_ADMIN/ADMIN no lo necesitan (bypass). Idempotente.
 *
 * Uso: node scripts/seed-nivelaciones-depuracion-permiso.js [--apply]
 */
const { Pool } = require('pg');
require('dotenv').config({ path: '.env.local' });

const APPLY = process.argv.includes('--apply');
const PERMISO = 'SERVICIO.NIVELACIONES.DEPURACION';
const ROLES = ['RECAUDOS_JEFE', 'SERVICIO_NIVELACIONES', 'DIRECCION_ADMIN', 'ADMIN_JEFE', 'ASISTENTE_ACADEMICO'];

const pool = new Pool({
  connectionString: (process.env.DATABASE_URL || '').replace(/[?&]sslmode=[^&]*/g, ''),
  ssl: { rejectUnauthorized: false },
});

(async () => {
  const { rows } = await pool.query(
    `SELECT "_id","rol","permisos" FROM "ROL_PERMISOS" WHERE "rol" = ANY($1::text[])`, [ROLES]
  );
  const faltan = rows.filter(r => !(Array.isArray(r.permisos) ? r.permisos : []).includes(PERMISO));
  console.log('Roles encontrados:', rows.map(r => r.rol).join(', ') || '(ninguno)');
  console.log('A sembrar:', faltan.map(r => r.rol).join(', ') || '(nada)');
  if (!APPLY || !faltan.length) {
    if (!APPLY) console.log('\n(dry-run — reejecuta con --apply)');
    await pool.end();
    return;
  }
  for (const r of faltan) {
    await pool.query(
      `UPDATE "ROL_PERMISOS" SET "permisos" = $2::jsonb, "_updatedDate" = NOW(), "fechaActualizacion" = NOW() WHERE "_id" = $1`,
      [r._id, JSON.stringify([...(r.permisos || []), PERMISO])]
    );
  }
  console.log(`✅ Sembrado en ${faltan.length} rol(es).`);
  await pool.end();
})().catch(async e => { console.error(e); await pool.end(); process.exit(1); });
