/**
 * Quita de ROL_PERMISOS los permisos de los informes retirados del grupo
 * "Informes" (dic-2026). Hace falta porque /admin/permissions rechaza al guardar
 * un rol que conserve códigos que ya no existen.
 *
 * Uso: node scripts/limpiar-permisos-informes-eliminados.js [--apply]
 */
require('dotenv').config({ path: '.env.local' })
const { Client } = require('pg')

const RETIRADOS = [
  'ASISTENCIA.SESIONES', 'ASISTENCIA.COMPLEMENTARIAS', 'ASISTENCIA.WELCOME', 'ASISTENCIA.XPAIS',
  'ADVISORS.JUMPS', 'ADVISORS.TRAINING', 'ADVISORS.ESSENTIAL',
  'ACADEMICA.CONCILIACION_STEPS', 'ACADEMICA.INFOACADEMIC', 'ESTADISTICAS.HORARIOS',
  'PLANTA.ADVISORS', 'PLANTA.ADMINISTRATIVOS',
].flatMap(c => [`INFORMES.${c}`, `INFORMES.${c}.EXPORTAR`])
  .concat('INFORMES.ACADEMICA.INFOACADEMIC.IMPRIMIR', 'INFORMES.PLANTA', 'INFORMES.PLANTA.EXPORTAR')

;(async () => {
  const apply = process.argv.includes('--apply')
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/\?.*$/, ''), ssl: { rejectUnauthorized: false } })
  await c.connect()
  const { rows } = await c.query(
    `SELECT "rol", ARRAY(SELECT p FROM jsonb_array_elements_text("permisos") p WHERE p = ANY($1)) AS quitar
       FROM "ROL_PERMISOS" ORDER BY "rol"`, [RETIRADOS])
  for (const r of rows.filter(r => r.quitar.length)) {
    console.log(`${r.rol}: ${r.quitar.length} permisos`)
    if (!apply) continue
    await c.query(
      `UPDATE "ROL_PERMISOS" SET "permisos" = "permisos" - $2::text[], "_updatedDate" = NOW() WHERE "rol" = $1`,
      [r.rol, r.quitar])
  }
  console.log(apply ? 'Aplicado.' : 'Ensayo: nada cambió. Repetir con --apply.')
  await c.end()
})().catch(e => { console.error(e.message); process.exit(1) })
