/**
 * AdminEventsRepository — SQL para ADMIN_EVENTS.
 *
 * Modelo: 1 fila por (eventGroupId + advisorId). Si un Meeting se crea para
 * 5 advisors, son 5 filas con el mismo eventGroupId.
 *
 * Queries clave:
 *   - listForAdvisorMonth(advisorId, year, month): para panel-advisor + ctrl-horas
 *   - findConflictsInCalendario(advisorIds, rangoHorario): bloqueo pre-creación
 *   - bulkInsert(rows): inserta el lote completo
 *   - aggregateHoursByAdvisor(advisorId, year, month): suma registradas/sin registrar
 */
import 'server-only';
import { query, queryOne, queryMany } from '@/lib/postgres';
import type { AdminEventTipo } from '@/lib/admin-event-window';

export interface AdminEventRow {
  _id: string;
  eventGroupId: string;
  advisorId: string;
  tipo: AdminEventTipo;
  titulo: string | null;
  descripcion: string | null;
  fechaInicio: string;
  horas: number;
  registrado: boolean;
  fechaRegistro: string | null;
  timeout: string | null;
  notas: string | null;
  /** `AUTORIZADO` = lo registró el guía fuera de plazo con autorización de Coordinación. */
  motivoCierre: 'NORMAL' | 'GESTION_COORDINADOR' | 'AUTORIZADO' | null;
  /** Guía que pone la sala; el enlace se resuelve de su ficha al leer. */
  anfitrionId?: string | null;
  createdBy: string | null;
  _createdDate: string;
  _updatedDate: string;
}

export interface AdminEventWithAdvisor extends AdminEventRow {
  advisorNombre: string | null;
  anfitrionNombre?: string | null;
  /** Sala del anfitrión, resuelta al leer desde `GUIAS.zoom`. */
  linkZoom?: string | null;
}

export const AdminEventsRepository = {

  /** Inserta múltiples filas en una sola operación (lote). */
  async bulkInsert(rows: Array<{
    _id: string;
    eventGroupId: string;
    advisorId: string;
    tipo: AdminEventTipo;
    titulo: string | null;
    descripcion: string | null;
    fechaInicio: string;
    horas: number;
    createdBy: string | null;
    /** Guía que pone la sala del evento (su `GUIAS.zoom`). */
    anfitrionId?: string | null;
    /** Horas asignadas por Académico: nacen ya registradas (cuentan solas). */
    registrado?: boolean;
    timeout?: string | null;
    notas?: string | null;
    motivoCierre?: string | null;
  }>): Promise<number> {
    if (rows.length === 0) return 0;
    const values: string[] = [];
    const params: any[] = [];
    let p = 1;
    for (const r of rows) {
      const reg = r.registrado === true;
      values.push(`($${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},${reg ? 'NOW()' : 'NULL'},$${p++},$${p++},$${p++})`);
      params.push(r._id, r.eventGroupId, r.advisorId, r.tipo, r.titulo, r.descripcion, r.fechaInicio, r.horas, r.createdBy, r.anfitrionId ?? null,
        reg, r.timeout ?? null, r.notas ?? null, r.motivoCierre ?? null);
    }
    const res = await query(
      `INSERT INTO "ADMIN_EVENTS"
         ("_id","eventGroupId","advisorId","tipo","titulo","descripcion","fechaInicio","horas","createdBy","anfitrionId",
          "registrado","fechaRegistro","timeout","notas","motivoCierre")
       VALUES ${values.join(', ')}`,
      params,
    );
    return res.rowCount ?? 0;
  },

  async findById(id: string): Promise<AdminEventRow | null> {
    return queryOne<AdminEventRow>(`SELECT * FROM "ADMIN_EVENTS" WHERE "_id" = $1`, [id]);
  },

  async findByGroupId(eventGroupId: string): Promise<AdminEventRow[]> {
    return queryMany<AdminEventRow>(
      `SELECT * FROM "ADMIN_EVENTS" WHERE "eventGroupId" = $1 ORDER BY "advisorId"`,
      [eventGroupId],
    );
  },

  /**
   * Lista para el ADMIN (con filtros). JOIN a ADVISORS para mostrar nombre.
   */
  async listForAdmin(opts: {
    startDate?: string | null;
    endDate?: string | null;
    advisorId?: string | null;
    tipo?: AdminEventTipo | null;
    registrado?: boolean | null;
    /** Todas las filas (guías) de un mismo evento, sin importar los demás filtros. */
    eventGroupId?: string | null;
  }): Promise<AdminEventWithAdvisor[]> {
    const conds: string[] = ['1=1'];
    const params: any[] = [];
    let p = 1;
    if (opts.startDate) { conds.push(`ae."fechaInicio" >= $${p++}::timestamptz`); params.push(opts.startDate); }
    if (opts.endDate)   { conds.push(`ae."fechaInicio" <= $${p++}::timestamptz`); params.push(opts.endDate); }
    if (opts.advisorId) { conds.push(`ae."advisorId" = $${p++}`); params.push(opts.advisorId); }
    if (opts.tipo)      { conds.push(`ae."tipo" = $${p++}`); params.push(opts.tipo); }
    if (opts.eventGroupId) { conds.push(`ae."eventGroupId" = $${p++}`); params.push(opts.eventGroupId); }
    if (opts.registrado !== undefined && opts.registrado !== null) {
      conds.push(`ae."registrado" = $${p++}`); params.push(opts.registrado);
    }
    return queryMany<AdminEventWithAdvisor>(
      `SELECT ae.*, adv."nombreCompleto" AS "advisorNombre",
              anf."nombreCompleto" AS "anfitrionNombre",
              NULLIF(TRIM(anf."zoom"), '') AS "linkZoom"
       FROM "ADMIN_EVENTS" ae
       LEFT JOIN "GUIAS" adv ON adv."_id" = ae."advisorId"
       LEFT JOIN "GUIAS" anf ON anf."_id" = ae."anfitrionId"
       WHERE ${conds.join(' AND ')}
       ORDER BY ae."fechaInicio" DESC, adv."nombreCompleto" ASC NULLS LAST
       LIMIT 2000`,
      params,
    );
  },

  /**
   * Lista mensual para un advisor específico (panel-advisor + ctrl-horas).
   */
  async listForAdvisorMonth(advisorId: string, year: number, month: number): Promise<AdminEventRow[]> {
    const from = new Date(Date.UTC(year, month - 1, 1)).toISOString();
    const to   = new Date(Date.UTC(year, month, 1)).toISOString();
    return queryMany<AdminEventRow>(
      `SELECT ae.*, anf."nombreCompleto" AS "anfitrionNombre",
              NULLIF(TRIM(anf."zoom"), '') AS "linkZoom"
         FROM "ADMIN_EVENTS" ae
         LEFT JOIN "GUIAS" anf ON anf."_id" = ae."anfitrionId"
       WHERE ae."advisorId" = $1
         AND ae."fechaInicio" >= $2::timestamptz
         AND ae."fechaInicio" <  $3::timestamptz
       ORDER BY ae."fechaInicio" ASC`,
      [advisorId, from, to],
    );
  },

  /**
   * Detecta conflictos con CALENDARIO académico del advisor en un rango horario.
   * Retorna eventos académicos que solapan con [fechaInicio, fechaInicio+horas).
   *
   * Solapamiento: la duración del evento del CALENDARIO se deriva del tipo
   * (NIVELACION = 30 min, resto = 60 min — igual que src/lib/event-duration.ts),
   * por lo que [c.dia, c.dia + dur) solapa con [a, b) si c.dia < b AND c.dia + dur > a.
   */
  async findConflictsInCalendario(
    advisorIds: string[],
    fechaInicioISO: string,
    horas: number,
  ): Promise<Array<{
    advisorId: string; advisorNombre: string | null;
    eventoId: string; dia: string; tipo: string | null;
    tituloONivel: string | null;
  }>> {
    if (advisorIds.length === 0) return [];
    return queryMany<any>(
      `SELECT c."advisor"        AS "advisorId",
              adv."nombreCompleto" AS "advisorNombre",
              c."_id"            AS "eventoId",
              c."dia",
              c."tipo",
              c."tituloONivel"
       FROM "CALENDARIO" c
       LEFT JOIN "GUIAS" adv ON adv."_id" = c."advisor"
       WHERE c."advisor" = ANY($1::text[])
         AND c."dia" <  ($2::timestamptz + ($3 || ' hours')::interval)
         AND c."dia" + (INTERVAL '1 minute' * COALESCE(c."duracionMin", CASE WHEN UPPER(c."tipo") IN ('NIVELACION','GRADUACION') THEN 30 ELSE 60 END)) > $2::timestamptz
       ORDER BY c."dia" ASC`,
      [advisorIds, fechaInicioISO, String(horas)],
    );
  },

  /**
   * Detecta conflictos con OTROS admin events del mismo advisor en el mismo rango
   * (no debería crear dos al mismo tiempo para el mismo advisor).
   * Excluye un eventGroupId opcional (para edición).
   */
  async findConflictsInAdminEvents(
    advisorIds: string[],
    fechaInicioISO: string,
    horas: number,
    excludeGroupId?: string | null,
  ): Promise<Array<{ advisorId: string; eventGroupId: string; tipo: string; fechaInicio: string; horas: number }>> {
    if (advisorIds.length === 0) return [];
    const params: any[] = [advisorIds, fechaInicioISO, String(horas)];
    let extraCond = '';
    if (excludeGroupId) {
      extraCond = ' AND "eventGroupId" <> $4';
      params.push(excludeGroupId);
    }
    return queryMany<any>(
      `SELECT "advisorId", "eventGroupId", "tipo", "fechaInicio", "horas"
       FROM "ADMIN_EVENTS"
       WHERE "advisorId" = ANY($1::text[])
         AND "fechaInicio" <  ($2::timestamptz + ($3 || ' hours')::interval)
         AND "fechaInicio" + ("horas" || ' hours')::interval > $2::timestamptz
         ${extraCond}
       ORDER BY "fechaInicio" ASC`,
      params,
    );
  },

  /**
   * Registra (cierra) un admin event. Solo si no está registrado ya.
   * Devuelve la fila actualizada, o null si no existía o ya estaba registrada.
   */
  async registrar(input: {
    id: string;
    timeout: string;
    notas: string;
    motivoCierre: 'NORMAL' | 'GESTION_COORDINADOR' | 'AUTORIZADO';
  }): Promise<AdminEventRow | null> {
    return queryOne<AdminEventRow>(
      `UPDATE "ADMIN_EVENTS"
         SET "registrado"    = true,
             "fechaRegistro" = NOW(),
             "timeout"       = $2,
             "notas"         = $3,
             "motivoCierre"  = $4,
             "_updatedDate"  = NOW()
       WHERE "_id" = $1
         AND "registrado" = false
       RETURNING *`,
      [input.id, input.timeout, input.notas, input.motivoCierre],
    );
  },

  /** Edita campos básicos (solo si NO está registrado). */
  async update(id: string, patch: Partial<{
    tipo: AdminEventTipo;
    titulo: string | null;
    descripcion: string | null;
    fechaInicio: string;
    horas: number;
  }>): Promise<AdminEventRow | null> {
    const updates: string[] = [];
    const params: any[] = [];
    let p = 1;
    if (patch.tipo !== undefined)        { updates.push(`"tipo" = $${p++}`);        params.push(patch.tipo); }
    if (patch.titulo !== undefined)      { updates.push(`"titulo" = $${p++}`);      params.push(patch.titulo); }
    if (patch.descripcion !== undefined) { updates.push(`"descripcion" = $${p++}`); params.push(patch.descripcion); }
    if (patch.fechaInicio !== undefined) { updates.push(`"fechaInicio" = $${p++}::timestamptz`); params.push(patch.fechaInicio); }
    if (patch.horas !== undefined)       { updates.push(`"horas" = $${p++}`);       params.push(patch.horas); }
    if (updates.length === 0) return this.findById(id);
    updates.push(`"_updatedDate" = NOW()`);
    params.push(id);
    return queryOne<AdminEventRow>(
      `UPDATE "ADMIN_EVENTS" SET ${updates.join(', ')}
       WHERE "_id" = $${p} AND "registrado" = false
       RETURNING *`,
      params,
    );
  },

  /** Filas del evento bloqueadas: nadie registra mientras se está editando. */
  async lockGroup(eventGroupId: string): Promise<AdminEventRow[]> {
    return queryMany<AdminEventRow>(
      `SELECT * FROM "ADMIN_EVENTS" WHERE "eventGroupId" = $1 ORDER BY "_createdDate" FOR UPDATE`,
      [eventGroupId],
    );
  },

  /** Escribe los datos comunes en todas las filas del evento (cada guía conserva su registro). */
  async updateGroup(eventGroupId: string, data: {
    tipo: AdminEventTipo;
    titulo: string | null;
    descripcion: string | null;
    fechaInicio: string;
    horas: number;
    anfitrionId: string | null;
  }): Promise<number> {
    const r = await query(
      `UPDATE "ADMIN_EVENTS"
          SET "tipo" = $2, "titulo" = $3, "descripcion" = $4, "fechaInicio" = $5::timestamptz,
              "horas" = $6, "anfitrionId" = $7, "_updatedDate" = NOW()
        WHERE "eventGroupId" = $1`,
      [eventGroupId, data.tipo, data.titulo, data.descripcion, data.fechaInicio, data.horas, data.anfitrionId],
    );
    return r.rowCount ?? 0;
  },

  async deleteById(id: string): Promise<number> {
    const r = await query(`DELETE FROM "ADMIN_EVENTS" WHERE "_id" = $1`, [id]);
    return r.rowCount ?? 0;
  },

  async deleteByGroupId(eventGroupId: string): Promise<number> {
    const r = await query(`DELETE FROM "ADMIN_EVENTS" WHERE "eventGroupId" = $1`, [eventGroupId]);
    return r.rowCount ?? 0;
  },

  /**
   * Agregado mensual de horas registradas vs sin registrar para un advisor.
   * Usado por el Dashboard advisor y Control de Horas.
   *
   * IMPORTANTE: solo cuenta eventos PASADOS (fechaInicio <= NOW()). Los eventos
   * futuros del mes no se incluyen — los KPIs reflejan actividad realmente
   * ocurrida, no agenda futura.
   */
  async aggregateHoursByAdvisorMonth(advisorId: string, year: number, month: number): Promise<{
    registradas: number;
    sinRegistrar: number;
    /** Horas ASIGNADAS por Académico (tipo ASIGNACION): no son administrativas,
     *  van en su propia caja, pero sí suman en Effective. */
    asignadas: number;
  }> {
    const from = new Date(Date.UTC(year, month - 1, 1)).toISOString();
    const to   = new Date(Date.UTC(year, month, 1)).toISOString();
    const row = await queryOne<{ registradas: string | number | null; sin_registrar: string | number | null; asignadas: string | number | null }>(
      `SELECT
         COALESCE(SUM("horas") FILTER (WHERE "registrado" = true  AND "tipo" <> 'ASIGNACION'), 0) AS "registradas",
         COALESCE(SUM("horas") FILTER (WHERE "registrado" = false AND "tipo" <> 'ASIGNACION'), 0) AS "sin_registrar",
         COALESCE(SUM("horas") FILTER (WHERE "tipo" = 'ASIGNACION'), 0) AS "asignadas"
       FROM "ADMIN_EVENTS"
       WHERE "advisorId" = $1
         AND "fechaInicio" >= $2::timestamptz
         AND "fechaInicio" <  $3::timestamptz
         AND "fechaInicio" <= NOW()`,
      [advisorId, from, to],
    );
    return {
      registradas:   Number(row?.registradas ?? 0),
      sinRegistrar:  Number(row?.sin_registrar ?? 0),
      asignadas:     Number(row?.asignadas ?? 0),
    };
  },
};
