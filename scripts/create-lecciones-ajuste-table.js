/**
 * LECCIONES_AJUSTE — lecciones (y evaluaciones) que un ajuste de lecciones dio por
 * vistas SIN que exista una sesión donde marcarlas.
 *
 * Caso: el salón va en la lección 24 (aún no dictada) y se adelanta a la 27. El
 * calendario salta a la 27, así que la 24, 25 y 26 nunca tendrán una sesión ni un
 * agendamiento (ACADEMICA_BOOKINGS exige un evento real). La regla del usuario es
 * que esas lecciones queden con asistencia: se registran aquí, una fila por
 * (alumno, lección), y «¿Cómo voy?» las cuenta como aprobadas por movimiento.
 * Al retroceder, se borran las que queden desde el destino en adelante.
 *
 * Idempotente. Ensayo por defecto; `--apply` escribe.
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const { Client } = require('pg');
const apply = process.argv.includes('--apply');

const SQL = [
  `CREATE TABLE IF NOT EXISTS "LECCIONES_AJUSTE" (
    "_id"           VARCHAR(80) PRIMARY KEY,
    "academicaId"   VARCHAR(80) NOT NULL,
    "modulo"        VARCHAR(120) NOT NULL,
    "leccion"       VARCHAR(120) NOT NULL,
    "orden"         INTEGER,
    "origen"        VARCHAR(40),
    "motivo"        TEXT,
    "realizadoPor"  VARCHAR(255),
    "_createdDate"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT "lecciones_ajuste_unico" UNIQUE ("academicaId", "modulo", "leccion")
  )`,
  `CREATE INDEX IF NOT EXISTS "idx_lecciones_ajuste_alumno" ON "LECCIONES_AJUSTE" ("academicaId")`,
];

(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/, ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  if (!apply) { console.log('ENSAYO — sentencias que se aplicarían:\n'); SQL.forEach(s => console.log(s + ';\n')); await c.end(); return; }
  await c.query("SET lock_timeout = '5s'");
  for (const s of SQL) await c.query(s);
  console.log('Tabla LECCIONES_AJUSTE creada / verificada.');
  await c.end();
})().catch(e => { console.error(e); process.exit(1); });
