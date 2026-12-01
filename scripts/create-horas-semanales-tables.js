/**
 * Tablas de la asignación semanal automática de horas administrativas y de las
 * vacaciones de los guías. Idempotente. Ensayo por defecto; `--apply` escribe.
 *
 *  - ASIGNACION_SEMANAL_LOG: una fila por (guía, semana) con el resultado del
 *    proceso del lunes. UNIQUE → el proceso no asigna dos veces la misma semana.
 *  - VACACIONES_HORAS: una fila por (guía, semana de vacaciones) con su bloque.
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const { Client } = require('pg');
const apply = process.argv.includes('--apply');

const SQL = [
  `CREATE TABLE IF NOT EXISTS "ASIGNACION_SEMANAL_LOG" (
    "_id"           VARCHAR(80) PRIMARY KEY,
    "advisorId"     VARCHAR(80) NOT NULL,
    "semanaInicio"  DATE NOT NULL,
    "cursos"        INTEGER NOT NULL DEFAULT 0,
    "horas"         INTEGER NOT NULL DEFAULT 0,
    "resultado"     VARCHAR(20) NOT NULL,
    "motivo"        TEXT,
    "detalle"       JSONB NOT NULL DEFAULT '[]'::jsonb,
    "adminEventId"  VARCHAR(80),
    "_createdDate"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT "asignacion_semanal_log_unico" UNIQUE ("advisorId", "semanaInicio")
  )`,
  `CREATE INDEX IF NOT EXISTS "idx_asig_semanal_semana" ON "ASIGNACION_SEMANAL_LOG" ("semanaInicio")`,
  `CREATE TABLE IF NOT EXISTS "VACACIONES_HORAS" (
    "_id"           VARCHAR(80) PRIMARY KEY,
    "grupoId"       VARCHAR(80) NOT NULL,
    "advisorId"     VARCHAR(80) NOT NULL,
    "fechaInicio"   DATE NOT NULL,
    "fechaFin"      DATE NOT NULL,
    "semanaInicio"  DATE NOT NULL,
    "cursos"        INTEGER NOT NULL,
    "horas"         INTEGER NOT NULL,
    "adminEventId"  VARCHAR(80),
    "createdBy"     VARCHAR(255),
    "_createdDate"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT "vacaciones_horas_unico" UNIQUE ("advisorId", "semanaInicio")
  )`,
  `CREATE INDEX IF NOT EXISTS "idx_vacaciones_grupo" ON "VACACIONES_HORAS" ("grupoId")`,
];

(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/, ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  if (!apply) { console.log('ENSAYO — sentencias que se aplicarían:\n'); SQL.forEach(s => console.log(s + ';\n')); await c.end(); return; }
  await c.query("SET lock_timeout = '5s'");
  for (const s of SQL) await c.query(s);
  console.log('Tablas creadas / verificadas.');
  await c.end();
})().catch(e => { console.error(e); process.exit(1); });
