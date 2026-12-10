/**
 * create-pagos-bitacora.js
 *
 * Crea PAGOS_BITACORA: rastro inmutable (sólo INSERT) de los pagos ELIMINADOS y
 * de los cambios hechos a un pago ANTES de verificarlo. Los ajustes a pagos ya
 * verificados siguen en PAGOS_AJUSTES.
 *
 * Idempotente. Dry-run por defecto:  node scripts/create-pagos-bitacora.js [--apply]
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const { Client } = require('pg');

const SQL = `
CREATE TABLE IF NOT EXISTS "PAGOS_BITACORA" (
  "_id"            VARCHAR(64) PRIMARY KEY,
  "pagoId"         VARCHAR(255) NOT NULL,
  "idPeople"       VARCHAR(255),
  "contrato"       VARCHAR(50),
  "accion"         VARCHAR(20) NOT NULL,
  "origen"         VARCHAR(40),
  "antes"          JSONB NOT NULL,
  "despues"        JSONB,
  "motivo"         TEXT,
  "usuarioEmail"   VARCHAR(255),
  "usuarioNombre"  VARCHAR(255),
  "usuarioRol"     VARCHAR(50),
  "_createdDate"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_pagos_bitacora_pago"     ON "PAGOS_BITACORA" ("pagoId");
CREATE INDEX IF NOT EXISTS "idx_pagos_bitacora_idpeople" ON "PAGOS_BITACORA" ("idPeople");
CREATE INDEX IF NOT EXISTS "idx_pagos_bitacora_created"  ON "PAGOS_BITACORA" ("accion", "_createdDate" DESC);
`;

(async () => {
  if (!process.argv.includes('--apply')) { console.log(SQL); console.log('(dry-run — usa --apply)'); return; }
  const u = new URL(process.env.DATABASE_URL); u.searchParams.delete('sslmode');
  const c = new Client({ connectionString: u.toString(), ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    await c.query(`SET lock_timeout = '5s'`);
    await c.query(SQL);
    const n = await c.query(`SELECT COUNT(*)::int AS n FROM "PAGOS_BITACORA"`);
    console.log(`PAGOS_BITACORA lista (${n.rows[0].n} registros).`);
  } finally { await c.end(); }
})().catch(e => { console.error('ERROR', e.message); process.exit(1); });
