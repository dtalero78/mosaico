/**
 * CALENDARIO."incluirCerrados" — la graduación también convoca a los alumnos de los
 * cursos CERRADOS del guía (los que salieron por el cierre de Ajuste Cursos y los
 * que aún conservan su curso terminado). Idempotente.
 *
 *   node scripts/add-calendario-incluir-cerrados.js            (ensayo)
 *   node scripts/add-calendario-incluir-cerrados.js --apply
 */
require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
const apply = process.argv.includes('--apply');
(async () => {
  const pool = new Pool({ connectionString: (process.env.DATABASE_URL || '').replace(/[?&]sslmode=[^&]*/, ''), ssl: { rejectUnauthorized: false } });
  const { rows } = await pool.query(
    `SELECT 1 FROM information_schema.columns WHERE table_name='CALENDARIO' AND column_name='incluirCerrados'`);
  console.log(rows.length ? 'La columna ya existe.' : 'Falta la columna incluirCerrados.');
  if (apply && !rows.length) {
    await pool.query(`SET lock_timeout = '5s'`);
    await pool.query(`ALTER TABLE "CALENDARIO" ADD COLUMN IF NOT EXISTS "incluirCerrados" BOOLEAN NOT NULL DEFAULT false`);
    console.log('Columna creada.');
  } else if (!apply) console.log('Ensayo: use --apply para crearla.');
  await pool.end();
})().catch(e => { console.error(e.message); process.exit(1); });
