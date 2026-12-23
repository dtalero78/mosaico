/**
 * Receso + Talleres de temporada (verano/invierno). Migración ADITIVA e idempotente.
 *
 *  - RECESOS: período sin clases regulares para un alcance (campañas, cursos, salones).
 *    CURSOS_SUSPENSIONES.recesoId agrupa las fechas de un receso para poder deshacerlo.
 *  - TALLERES_TEMPORADA / _HORARIOS / _SALAS / _INSCRIPCIONES / _LOG: el taller, sus
 *    horarios fijos, las salas (grupos paralelos de un horario) y la inscripción del
 *    estudiante AL HORARIO (índice único parcial: no se puede inscribir dos veces).
 *  - CALENDARIO: tallerTemporadaId / tallerHorarioId / tallerSalaId / temporada / tematica
 *    marcan los eventos de un taller de temporada (siguen siendo tipo CLUB).
 *
 * Uso: node scripts/create-talleres-temporada.js [--apply]   (sin --apply = ensayo)
 */
const { Pool } = require('pg');
require('dotenv').config({ path: '.env.local' });

const APPLY = process.argv.includes('--apply');
const pool = new Pool({
  connectionString: (process.env.DATABASE_URL || '').replace(/\?.*$/, ''),
  ssl: { rejectUnauthorized: false },
});

const SQL = [
  `CREATE TABLE IF NOT EXISTS "RECESOS" (
     "_id" VARCHAR(64) PRIMARY KEY,
     "motivo" TEXT NOT NULL,
     "desde" DATE NOT NULL,
     "hasta" DATE NOT NULL,
     "alcance" JSONB NOT NULL DEFAULT '{}'::jsonb,
     "cursos" INTEGER NOT NULL DEFAULT 0,
     "activo" BOOLEAN NOT NULL DEFAULT true,
     "realizadoPor" VARCHAR(255),
     "realizadoPorNombre" VARCHAR(255),
     "deshechoPor" VARCHAR(255),
     "deshechoEn" TIMESTAMPTZ,
     "_createdDate" TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `ALTER TABLE "CURSOS_SUSPENSIONES" ADD COLUMN IF NOT EXISTS "recesoId" VARCHAR(64)`,
  `CREATE INDEX IF NOT EXISTS "idx_cursos_susp_receso" ON "CURSOS_SUSPENSIONES" ("recesoId") WHERE "recesoId" IS NOT NULL`,

  `CREATE TABLE IF NOT EXISTS "TALLERES_TEMPORADA" (
     "_id" VARCHAR(64) PRIMARY KEY,
     "temporada" VARCHAR(10) NOT NULL CHECK ("temporada" IN ('VERANO','INVIERNO')),
     "grupo" VARCHAR(10) NOT NULL,
     "campaign" TEXT NOT NULL,
     "curso" TEXT NOT NULL,
     "salon" TEXT NOT NULL,
     "inicio" DATE NOT NULL,
     "activo" BOOLEAN NOT NULL DEFAULT true,
     "creadoPor" VARCHAR(255),
     "creadoPorNombre" VARCHAR(255),
     "_createdDate" TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS "TALLERES_TEMPORADA_HORARIOS" (
     "_id" VARCHAR(64) PRIMARY KEY,
     "tallerId" VARCHAR(64) NOT NULL REFERENCES "TALLERES_TEMPORADA"("_id") ON DELETE CASCADE,
     "diaSemana" INTEGER NOT NULL CHECK ("diaSemana" BETWEEN 0 AND 6),
     "hora" VARCHAR(5) NOT NULL,
     "tipo" VARCHAR(30) NOT NULL,
     "tematica" TEXT NOT NULL,
     "cupo" INTEGER NOT NULL CHECK ("cupo" > 0),
     "_createdDate" TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS "idx_tt_horarios_taller" ON "TALLERES_TEMPORADA_HORARIOS" ("tallerId")`,
  `CREATE TABLE IF NOT EXISTS "TALLERES_TEMPORADA_SALAS" (
     "_id" VARCHAR(64) PRIMARY KEY,
     "horarioId" VARCHAR(64) NOT NULL REFERENCES "TALLERES_TEMPORADA_HORARIOS"("_id") ON DELETE CASCADE,
     "numero" INTEGER NOT NULL,
     "guiaId" VARCHAR(255) NOT NULL,
     "cupo" INTEGER NOT NULL CHECK ("cupo" > 0),
     "activa" BOOLEAN NOT NULL DEFAULT true,
     "cerradaDesde" DATE,
     "abiertaDesde" DATE,
     "_createdDate" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     UNIQUE ("horarioId", "numero")
   )`,
  `CREATE TABLE IF NOT EXISTS "TALLERES_TEMPORADA_INSCRIPCIONES" (
     "_id" VARCHAR(64) PRIMARY KEY,
     "horarioId" VARCHAR(64) NOT NULL REFERENCES "TALLERES_TEMPORADA_HORARIOS"("_id") ON DELETE CASCADE,
     "salaId" VARCHAR(64) NOT NULL REFERENCES "TALLERES_TEMPORADA_SALAS"("_id"),
     "academicaId" VARCHAR(255) NOT NULL,
     "activa" BOOLEAN NOT NULL DEFAULT true,
     "sobrecupoAutorizadoPor" VARCHAR(255),
     "retiradoEn" TIMESTAMPTZ,
     "_createdDate" TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // Una persona, un horario (aunque tenga varias salas). Parcial: quien se retiró puede volver.
  `CREATE UNIQUE INDEX IF NOT EXISTS "uq_tt_inscripcion_horario"
     ON "TALLERES_TEMPORADA_INSCRIPCIONES" ("horarioId","academicaId") WHERE "activa" = true`,
  `CREATE INDEX IF NOT EXISTS "idx_tt_insc_sala" ON "TALLERES_TEMPORADA_INSCRIPCIONES" ("salaId") WHERE "activa" = true`,
  `CREATE TABLE IF NOT EXISTS "TALLERES_TEMPORADA_LOG" (
     "_id" VARCHAR(64) PRIMARY KEY,
     "tallerId" VARCHAR(64),
     "accion" VARCHAR(40) NOT NULL,
     "detalle" JSONB NOT NULL DEFAULT '{}'::jsonb,
     "vigenteDesde" DATE,
     "realizadoPor" VARCHAR(255),
     "realizadoPorNombre" VARCHAR(255),
     "_createdDate" TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,

  `ALTER TABLE "CALENDARIO" ADD COLUMN IF NOT EXISTS "tallerTemporadaId" VARCHAR(64)`,
  `ALTER TABLE "CALENDARIO" ADD COLUMN IF NOT EXISTS "tallerHorarioId" VARCHAR(64)`,
  `ALTER TABLE "CALENDARIO" ADD COLUMN IF NOT EXISTS "tallerSalaId" VARCHAR(64)`,
  `ALTER TABLE "CALENDARIO" ADD COLUMN IF NOT EXISTS "temporada" VARCHAR(10)`,
  `ALTER TABLE "CALENDARIO" ADD COLUMN IF NOT EXISTS "tematica" TEXT`,
  `CREATE INDEX IF NOT EXISTS "idx_calendario_taller_sala" ON "CALENDARIO" ("tallerSalaId") WHERE "tallerSalaId" IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS "idx_calendario_taller_horario" ON "CALENDARIO" ("tallerHorarioId") WHERE "tallerHorarioId" IS NOT NULL`,
  // Para saber a qué horario pertenece un agendamiento sin pasar por el evento.
  `ALTER TABLE "ACADEMICA_BOOKINGS" ADD COLUMN IF NOT EXISTS "tallerInscripcionId" VARCHAR(64)`,
];

(async () => {
  console.log(APPLY ? '== APLICANDO ==' : '== ENSAYO (usa --apply para escribir) ==');
  if (!APPLY) { SQL.forEach((q) => console.log(q.replace(/\s+/g, ' ').slice(0, 110) + '…')); await pool.end(); return; }
  const c = await pool.connect();
  try {
    await c.query(`SET lock_timeout = '5s'`);
    for (const q of SQL) await c.query(q);
    console.log(`✅ ${SQL.length} sentencias aplicadas.`);
  } finally { c.release(); await pool.end(); }
})().catch(async (e) => { console.error('❌', e.message); await pool.end(); process.exit(1); });
