/**
 * Booking Repository
 *
 * All SQL for the ACADEMICA_BOOKINGS table (~8 route handlers).
 */

import 'server-only';
import { enlaceClaseSql } from '@/lib/zoom-link';
import { cupoOcupadoSql } from '@/lib/cupo';
import { query, queryOne, queryMany } from '@/lib/postgres';
import { BaseRepository } from './base.repository';
import { buildDynamicUpdate } from '@/lib/query-builder';
import { fichaDePersonaSql, ordenPersonaDeFichaSql } from '@/lib/ficha-academica';

/**
 * ¿Este agendamiento es de una sesión WELCOME?
 *
 * Los datos vienen de dos épocas: los migrados de Wix NO tienen enlace a
 * CALENDARIO y marcan el tipo en el propio agendamiento; los nuevos lo tienen en
 * el evento. Por eso la condición mira las dos fuentes.
 *
 * Vive en un solo sitio porque la usan la bandeja de Welcome y la de
 * reagendamientos: con una copia en cada una, la primera corrección las desalinea
 * y una lista acabaría mostrando sesiones que la otra no ve.
 */
function esWelcomeSql(ab: string, c: string): string {
  return `(
    COALESCE(${ab}."tipoEvento", ${ab}."tipo") = 'WELCOME'
    OR (${c}."tituloONivel" IS NOT NULL AND ${c}."tituloONivel" ILIKE '%WELCOME%')
    OR ${c}."tipo" = 'WELCOME'
    OR ${c}."nivel" = 'WELCOME'
    OR ${ab}."nivel" = 'WELCOME'
    OR (${ab}."tituloONivel" IS NOT NULL AND ${ab}."tituloONivel" ILIKE '%WELCOME%')
  )`;
}

/**
 * ¿El alumno de este agendamiento YA asistió a alguna bienvenida?
 *
 * La asistencia a Welcome se mide por ALUMNO: quien faltó a una sesión y asistió
 * a otra ya no es un inasistente. Se busca en TODAS sus bienvenidas, sin el
 * filtro de fechas de la pantalla — la sesión a la que asistió puede caer fuera
 * del rango consultado. La usan la bandeja de Welcome y la de reagendamientos.
 */
function asistioAlgunaWelcomeSql(ab: string): string {
  const alumno = `COALESCE(${ab}."studentId", ${ab}."idEstudiante")`;
  return `EXISTS (
    SELECT 1
      FROM "ACADEMICA_BOOKINGS" bw
      LEFT JOIN "CALENDARIO" cw ON (cw."_id" = bw."eventoId" OR cw."_id" = bw."idEvento")
     WHERE (bw."studentId" = ${alumno} OR bw."idEstudiante" = ${alumno})
       AND (bw."cancelo" IS NULL OR bw."cancelo" = false)
       AND (bw."asistio" IS TRUE OR bw."asistencia" IS TRUE)
       AND ${esWelcomeSql('bw', 'cw')}
  )`;
}

/**
 * Alumnos que ya van para "Video Welcome" (sus ACADEMICA._id): faltaron a DOS
 * bienvenidas o más sin asistir a ninguna, y no tienen otra agendada a futuro.
 * Con el tope de 2 ya no se les puede reagendar: se les envía el video.
 *
 * Se calcula en UNA pasada agrupando por alumno (y no con subconsultas por fila,
 * que dejaban la bandeja de reagendamientos colgada). La usan la pestaña Video
 * Welcome (para listar) y la de reagendamientos (para NO listarlos): con una
 * copia en cada una, un alumno podría quedar en las dos o en ninguna.
 */
function idsEnVideoWelcomeSql(): string {
  return `SELECT COALESCE(vb."studentId", vb."idEstudiante") AS id
      FROM "ACADEMICA_BOOKINGS" vb
      LEFT JOIN "CALENDARIO" vc ON (vc."_id" = vb."eventoId" OR vc."_id" = vb."idEvento")
     WHERE ${esWelcomeSql('vb', 'vc')}
       AND (vb."cancelo" IS NULL OR vb."cancelo" = false)
       AND COALESCE(vb."studentId", vb."idEstudiante") IS NOT NULL
     GROUP BY 1
    HAVING NOT bool_or(vb."asistio" IS TRUE OR vb."asistencia" IS TRUE)
       AND COUNT(*) FILTER (WHERE COALESCE(vc."dia", vb."fechaEvento") < NOW()) >= 2
       AND COUNT(*) FILTER (WHERE COALESCE(vc."dia", vb."fechaEvento") >= NOW()) = 0`;
}

class BookingRepositoryClass extends BaseRepository {
  constructor() {
    super('ACADEMICA_BOOKINGS');
  }

  /**
   * Cuántas bienvenidas tiene agendadas el alumno (ACADEMICA._id), SIN contar las
   * canceladas. Es lo que se compara contra el tope de 2. Acepta el cliente de una
   * transacción para contar dentro de la misma que va a insertar.
   */
  async contarWelcomeAgendados(studentId: string, client?: { query: (sql: string, p?: any[]) => Promise<any> }): Promise<number> {
    const sql = `SELECT COUNT(*)::int AS n
       FROM "ACADEMICA_BOOKINGS" ab
       LEFT JOIN "CALENDARIO" c ON (c."_id" = ab."eventoId" OR c."_id" = ab."idEvento")
      WHERE (ab."studentId" = $1 OR ab."idEstudiante" = $1)
        AND (ab."cancelo" IS NULL OR ab."cancelo" = false)
        AND ${esWelcomeSql('ab', 'c')}`;
    const r = client ? (await client.query(sql, [studentId])).rows[0] : await queryOne<{ n: number }>(sql, [studentId]);
    return Number(r?.n || 0);
  }

  /**
   * Alumnos de la pestaña "Video Welcome": faltaron a su segunda bienvenida sin
   * asistir a ninguna. Una fila por alumno, con su ÚLTIMA sesión perdida (la
   * pestaña agrupa por ella, como la de reagendamientos) y cuántas perdió.
   */
  async findWelcomeVideoCandidatos() {
    return queryMany(
      `WITH alumnos AS (${idsEnVideoWelcomeSql()})
       SELECT al.id AS "academicaId",
              COALESCE(a."primerNombre", p."primerNombre", '') AS "primerNombre",
              COALESCE(a."primerApellido", p."primerApellido", '') AS "primerApellido",
              COALESCE(p."numeroId", a."numeroId", '') AS "numeroId",
              COALESCE(p."contrato", a."contrato", '') AS "contrato",
              COALESCE(p."celular", a."celular", '') AS "celular",
              COALESCE(p."campaign", '') AS "campaign",
              COALESCE(p."tipoCurso", '') AS "tipoCurso",
              COALESCE(a."curso", '') AS "cursoAcademica",
              COALESCE(p."apoderado", '') AS "apoderado",
              COALESCE(p."apoderadoTelefono", '') AS "apoderadoTelefono",
              ult."fechaEvento", ult."eventoId", ult."modulo", ult."advisorNombre", ult.faltas
         FROM alumnos al
         JOIN "ACADEMICA" a ON a."_id" = al.id
         LEFT JOIN LATERAL (
           SELECT p2.* FROM "PEOPLE" p2
            WHERE p2."numeroId" = a."numeroId"
            ORDER BY ${ordenPersonaDeFichaSql('p2', 'a')}
            LIMIT 1
         ) p ON TRUE
         JOIN LATERAL (
           SELECT COALESCE(c."dia", b."fechaEvento") AS "fechaEvento",
                  COALESCE(c."_id", b."eventoId", b."idEvento") AS "eventoId",
                  COALESCE(c."nivel", b."nivel", '') AS "modulo",
                  COALESCE(g."nombreCompleto", c."advisor", b."advisor", '') AS "advisorNombre",
                  COUNT(*) OVER ()::int AS faltas
             FROM "ACADEMICA_BOOKINGS" b
             LEFT JOIN "CALENDARIO" c ON (c."_id" = b."eventoId" OR c."_id" = b."idEvento")
             LEFT JOIN "GUIAS" g ON g."_id" = c."advisor"
            WHERE (b."studentId" = al.id OR b."idEstudiante" = al.id)
              AND (b."cancelo" IS NULL OR b."cancelo" = false)
              AND COALESCE(c."dia", b."fechaEvento") < NOW()
              AND ${esWelcomeSql('b', 'c')}
            ORDER BY COALESCE(c."dia", b."fechaEvento") DESC
            LIMIT 1
         ) ult ON TRUE
        ORDER BY ult."fechaEvento" DESC, 3, 2`
    );
  }

  /**
   * Get bookings for an event with student details from PEOPLE
   */
  async findByEventIdWithStudents(eventId: string, limit: number = 200) {
    return queryMany(
      `SELECT ab."_id", ab."studentId", ab."eventoId", ab."tipo", ab."fecha", ab."hora",
              ab."advisor", ab."nivel", ab."step", ab."asistencia", ab."asistio",
              ab."participacion", ab."noAprobo", ab."cancelo", ab."calificacion",
              ab."hePuntualidad", ab."heAsignacion", ab."daDominio", ab."daDesafio",
              ab."acPermanencia", ab."acRespeto", ab."acDisposicion", ab."acMicrofono",
              ab."anotaciones", ab."comentarios", ab."advisorAnotaciones", ab."actividadPropuesta",
              ${enlaceClaseSql('ge', `COALESCE(ce."linkZoom", ab."linkZoom")`)} AS "linkZoom",
              ab."asignadoPor", ab."origen", ab."agendadoPor",
              ab."agendadoPorEmail", ab."agendadoPorRol", ab."fechaAgendamiento",
              ab."fechaEvento", ab."tipoEvento", ab."nombreEvento", ab."tituloONivel",
              ab."_createdDate", ab."_updatedDate",
              p."primerNombre", p."segundoNombre", p."primerApellido", p."segundoApellido",
              p."email", p."celular", p."numeroId", p."tipoUsuario"
       FROM "ACADEMICA_BOOKINGS" ab
       LEFT JOIN "PEOPLE" p ON ab."studentId" = p."_id"
       LEFT JOIN "CALENDARIO" ce ON ce."_id" = ab."eventoId"
       LEFT JOIN "GUIAS" ge ON ge."_id" = ce."advisor"
       WHERE ab."eventoId" = $1
       ORDER BY p."primerNombre" ASC, p."primerApellido" ASC
       LIMIT $2`,
      [eventId, limit]
    );
  }

  /**
   * Get bookings for a calendar event (simple, no JOIN)
   */
  async findByEventId(eventId: string) {
    return queryMany(
      `SELECT * FROM "ACADEMICA_BOOKINGS"
       WHERE ("eventoId" = $1 OR "idEvento" = $1)
         AND ("cancelo" IS NULL OR "cancelo" = false)
       ORDER BY "primerApellido", "primerNombre"`,
      [eventId]
    );
  }

  /**
   * Find a single booking by student ID and event ID
   */
  async findByStudentAndEvent(studentId: string, eventId: string) {
    return queryOne(
      `SELECT * FROM "ACADEMICA_BOOKINGS"
       WHERE ("idEstudiante" = $1 OR "studentId" = $1)
         AND ("eventoId" = $2 OR "idEvento" = $2)
         AND "cancelo" = false
       LIMIT 1`,
      [studentId, eventId]
    );
  }

  /**
   * Get bookings with extended student info
   */
  async findByEventIdWithStudentDetails(eventId: string) {
    return queryMany(
      // El orden alfabético va en una consulta EXTERIOR a propósito: `DISTINCT ON
      // (b."_id")` obliga a que `b."_id"` sea la PRIMERA clave del ORDER BY, y como
      // el id es único agota la comparación — el apellido y el nombre que venían
      // detrás nunca llegaban a aplicarse y la lista salía en el orden en que se
      // crearon los agendamientos, que tras regenerar un curso es arbitrario.
      // `UPPER` porque los nombres están cargados con mayúsculas y minúsculas
      // mezcladas ("Angelina Castillo" junto a "BENJAMIN GULDMAN").
      `SELECT * FROM (
       SELECT DISTINCT ON (b."_id") b.*,
              COALESCE(a."email", p."email") as "studentEmail",
              COALESCE(p."plataforma", a."plataforma") as "studentPlataforma",
              p."estadoInactivo" as "studentInactivo", p."vigencia" as "studentVigencia",
              p."finalContrato" as "studentFinalContrato",
              -- Cómo le fue en su clase ANTERIOR de este mismo curso: el Guía ve al
              -- abrir al alumno si viene de una falta, sin salir a buscarlo al
              -- historial. Sólo clases ya dictadas y no canceladas por el alumno.
              ant."dia" AS "prevFecha",
              ant."asistio" AS "prevAsistio",
              ant."step" AS "prevLeccion",
              -- Un caso cerrado como "Usuario NO continúa con el curso": el Guía
              -- ve el aviso "No reportar asistencia" en la lista de inscritos.
              EXISTS (SELECT 1 FROM "CASOS_ATENCION" cn
                       WHERE cn."academicaId" = COALESCE(b."idEstudiante", b."studentId")
                         AND cn."noContinua" IS TRUE) AS "noContinua"
       FROM "ACADEMICA_BOOKINGS" b
       LEFT JOIN "ACADEMICA" a ON b."idEstudiante" = a."_id"
       LEFT JOIN "PEOPLE" p ON ${fichaDePersonaSql('a', 'p')}
       LEFT JOIN "CALENDARIO" ev ON ev."_id" = $1
       LEFT JOIN LATERAL (
         SELECT c2."dia",
                (COALESCE(k."asistio",false) OR COALESCE(k."asistencia",false)) AS "asistio",
                COALESCE(c2."sesionLeccion", k."step") AS "step"
           FROM "ACADEMICA_BOOKINGS" k
           JOIN "CALENDARIO" c2 ON (c2."_id" = k."eventoId" OR c2."_id" = k."idEvento")
          WHERE (k."idEstudiante" = b."idEstudiante" OR k."studentId" = b."studentId")
            AND c2."_id" <> $1
            AND c2."dia" < COALESCE(ev."dia", NOW())
            AND COALESCE(k."cancelo", false) = false
            -- Del MISMO curso, para no mostrarle la falta de otro salón. Si el
            -- evento no cuelga de un curso, se mira su historial sin acotar.
            AND (ev."cursoCampaignId" IS NULL OR c2."cursoCampaignId" = ev."cursoCampaignId")
          ORDER BY c2."dia" DESC
          LIMIT 1
       ) ant ON TRUE
       WHERE (b."eventoId" = $1 OR b."idEvento" = $1)
         AND (b."cancelo" IS NULL OR b."cancelo" = false)
         -- El roster del Guía = los que OCUPAN cupo. Si el contrato se retractó
         -- (o el alumno está en OnHold / con el cupo liberado) ya no es del salón
         -- y no debe aparecer para tomarle asistencia.
         -- Se busca la ficha de BENEFICIARIO aparte, no por el LEFT JOIN de
         -- arriba: ese puede resolver al TITULAR cuando comparten numeroId, y se
         -- estaría evaluando el cupo sobre la persona equivocada. Si no hay ficha
         -- de beneficiario, el booking se conserva (comportamiento previo).
         -- GRADUACIÓN: se convoca a quienes TERMINARON el curso (ya sin cupo, a menudo
         -- inactivos), y el Guía tiene que ver exactamente a quién esperar.
         AND (UPPER(COALESCE(ev."tipo", ev."evento", '')) = 'GRADUACION' OR NOT EXISTS (
           SELECT 1 FROM "PEOPLE" pb
            WHERE ${fichaDePersonaSql('a', 'pb')}
              AND pb."tipoUsuario" IN ('BENEFICIARIO','BENEFICIARIA')
              AND NOT (${cupoOcupadoSql('pb')})
         ))
       ORDER BY b."_id"
       ) t
       ORDER BY UPPER(t."primerApellido") NULLS LAST, UPPER(t."primerNombre") NULLS LAST`,
      [eventId]
    );
  }

  /**
   * Get a student's class history
   */
  async findByStudentId(studentId: string, limit: number = 500) {
    // Pre-resolver TODOS los IDs candidatos del estudiante en 1 query rapida
    // (~5ms con indices). Esto elimina la subquery anidada de 2 niveles que
    // disparaba Seq Scan en la query principal.
    //
    // Razón: un estudiante puede tener bookings agendados con:
    //   - su ACADEMICA._id           (studentId param directamente)
    //   - su PEOPLE._id correspondiente (mismo numeroId que ACADEMICA)
    //   - duplicados en PEOPLE (BENEFICIARIO+TITULAR mismo numeroId)
    const idsRow = await queryMany<{ id: string }>(
      `SELECT a."_id" AS id FROM "ACADEMICA" a WHERE a."_id" = $1
       UNION
       SELECT p."_id" AS id FROM "PEOPLE" p
        WHERE p."numeroId" = (
          SELECT a."numeroId" FROM "ACADEMICA" a WHERE a."_id" = $1 LIMIT 1
        )`,
      [studentId]
    );
    const candidateIds = idsRow.map(r => r.id);
    if (candidateIds.length === 0) candidateIds.push(studentId);

    // Query principal con OR explicito (en vez de COALESCE) para que Postgres
    // use BitmapOr sobre los indices idx_bookings_evento + idx_bookings_idevento.
    return queryMany(
      `SELECT b."_id", b."studentId", b."eventoId", b."tipo", b."fecha", b."hora",
              b."advisor",
              COALESCE(adv."nombreCompleto", b."advisor") AS "advisorNombre",
              COALESCE(c."nivel", b."nivel") AS "nivel",
              CASE WHEN b."step" ~ '^[A-Z]+ - Step' THEN b."step"
                   ELSE COALESCE(c."step", b."step")
              END AS "step",
              -- En una NIVELACIÓN el módulo/lección vive en el AGENDAMIENTO, no en
              -- el evento: el evento comparte horario pero cada alumno refuerza su
              -- propio punto del curso, y el mapeo del calendario (sesionModulo)
              -- sólo lo llena el generador de cursos. Sin este respaldo la tabla
              -- de asistencia mostraba "—" en toda nivelación.
              CASE WHEN UPPER(COALESCE(c."tipo",'')) = 'NIVELACION'
                   THEN COALESCE(c."sesionModulo", b."nivel") ELSE c."sesionModulo" END AS "sesionModulo",
              CASE WHEN UPPER(COALESCE(c."tipo",'')) = 'NIVELACION'
                   THEN COALESCE(c."sesionLeccion", b."step") ELSE c."sesionLeccion" END AS "sesionLeccion",
              c."sesionModulo2", c."sesionLeccion2",
              b."asistencia", b."asistio", b."participacion", b."noAprobo",
              b."cancelo", b."calificacion", b."anotaciones", b."comentarios", b."advisorAnotaciones",
              b."actividadPropuesta", b."escusa", b."justificaescusa",
              ${enlaceClaseSql('ge', `COALESCE(c."linkZoom", b."linkZoom")`)} AS "linkZoom",
              b."asignadoPor", b."origen",
              b."agendadoPor", b."agendadoPorEmail", b."agendadoPorRol",
              b."fechaAgendamiento", b."fechaEvento", b."tipoEvento", b."nombreEvento", b."tituloONivel",
              b."_createdDate", b."_updatedDate"
       FROM "ACADEMICA_BOOKINGS" b
       LEFT JOIN "CALENDARIO" c ON (c."_id" = b."eventoId" OR c."_id" = b."idEvento")
       LEFT JOIN "GUIAS" adv ON adv."_id" = b."advisor"
       LEFT JOIN "GUIAS" ge ON ge."_id" = c."advisor"
       WHERE b."idEstudiante" = ANY($1::text[])
          OR b."studentId"    = ANY($1::text[])
       ORDER BY b."fechaEvento" DESC, b."hora" DESC
       LIMIT $2`,
      [candidateIds, limit]
    );
  }

  /**
   * Classes attended by nivel (for progress calculation)
   */
  async countClassesByStep(studentId: string, nivel: string) {
    return queryMany<{ step: string; totalClases: string }>(
      `SELECT DISTINCT "step", COUNT(*) as "totalClases"
       FROM "ACADEMICA_BOOKINGS"
       WHERE ("idEstudiante" = $1 OR "studentId" = $1)
         AND "nivel" = $2
         AND "asistio" = true
       GROUP BY "step"`,
      [studentId, nivel]
    );
  }

  /**
   * Mark single attendance
   */
  async markAttendance(bookingId: string, asistio: boolean, fecha?: string) {
    return queryOne(
      `UPDATE "ACADEMICA_BOOKINGS"
       SET "asistio" = $1,
           "asistencia" = $1,
           "fecha" = COALESCE($2::timestamp with time zone, NOW()),
           "_updatedDate" = NOW()
       WHERE "_id" = $3
       RETURNING *`,
      [asistio, fecha || null, bookingId]
    );
  }

  /**
   * Bulk attendance update
   */
  async markAttendanceBulk(bookings: { bookingId: string; asistio: boolean }[]) {
    const results = [];
    for (const b of bookings) {
      if (!b.bookingId || b.asistio === undefined) continue;
      const result = await query(
        `UPDATE "ACADEMICA_BOOKINGS"
         SET "asistio" = $1, "asistencia" = $1, "fecha" = NOW(), "_updatedDate" = NOW()
         WHERE "_id" = $2
         RETURNING "_id", "asistio", "primerNombre", "primerApellido"`,
        [b.asistio, b.bookingId]
      );
      if (result.rowCount && result.rowCount > 0) {
        results.push(result.rows[0]);
      }
    }
    return results;
  }

  /**
   * Update booking fields (evaluation, comments, etc.)
   */
  async updateFields(bookingId: string, body: Record<string, any>, allowedFields: string[]) {
    const built = buildDynamicUpdate('ACADEMICA_BOOKINGS', body, allowedFields);
    if (!built) return null;
    built.values.push(bookingId);
    return queryOne(built.query, built.values);
  }

  /**
   * Enroll a student in an event
   */
  async createEnrollment(data: Record<string, any>) {
    const columns = Object.keys(data);
    const values = Object.values(data);
    const placeholders = columns.map((_, i) => `$${i + 1}`).join(', ');
    const columnList = columns.map((c) => `"${c}"`).join(', ');

    return queryOne(
      `INSERT INTO "ACADEMICA_BOOKINGS" (${columnList}, "_createdDate", "_updatedDate")
       VALUES (${placeholders}, NOW(), NOW())
       RETURNING *`,
      values
    );
  }

  /**
   * Delete a single booking (unenroll)
   */
  async deleteEnrollment(bookingId: string) {
    const result = await query(
      `DELETE FROM "ACADEMICA_BOOKINGS" WHERE "_id" = $1`,
      [bookingId]
    );
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Delete all bookings for an event
   */
  async deleteByEventId(eventId: string) {
    const result = await query(
      `DELETE FROM "ACADEMICA_BOOKINGS"
       WHERE "eventoId" = $1 OR "idEvento" = $1
       RETURNING "_id"`,
      [eventId]
    );
    return result.rows;
  }

  /**
   * Update fields on all bookings for an event (e.g. when advisor changes)
   */
  async updateByEventId(eventId: string, fields: Record<string, any>) {
    const keys = Object.keys(fields).filter(k => fields[k] !== undefined);
    if (keys.length === 0) return [];
    const setClauses = keys.map((k, i) => `"${k}" = $${i + 2}`);
    const values = keys.map(k => fields[k]);
    const result = await query(
      `UPDATE "ACADEMICA_BOOKINGS" SET ${setClauses.join(', ')}, "_updatedDate" = NOW()
       WHERE "eventoId" = $1 OR "idEvento" = $1
       RETURNING "_id"`,
      [eventId, ...values]
    );
    return result.rows;
  }

  /**
   * Get booking counts for multiple events in a single query
   */
  async getBatchCounts(eventIds: string[]) {
    return queryMany(
      `SELECT
        COALESCE(b."eventoId", b."idEvento") as "eventId",
        COUNT(*) as "total",
        COUNT(CASE WHEN b."asistio" = true THEN 1 END) as "asistencias",
        COUNT(CASE WHEN b."asistio" = false THEN 1 END) as "ausencias",
        COUNT(CASE WHEN b."asistio" IS NULL THEN 1 END) as "pendientes"
      FROM "ACADEMICA_BOOKINGS" b
      WHERE (b."eventoId" = ANY($1::text[]) OR b."idEvento" = ANY($1::text[]))
        AND (b."cancelo" IS NULL OR b."cancelo" = false)
      GROUP BY COALESCE(b."eventoId", b."idEvento")`,
      [eventIds]
    );
  }

  // ── Dashboard helpers ──

  /**
   * Top students by attendance in a period
   */
  async topStudentsByAttendance(sinceDate: string, limit: number = 5) {
    return queryMany(
      `SELECT b."primerNombre", b."primerApellido", b."nivel", p."plataforma",
              COUNT(*) as asistencias
       FROM "ACADEMICA_BOOKINGS" b
       LEFT JOIN "PEOPLE" p ON b."idEstudiante" = p."_id"
       WHERE b."asistio" = true
         AND b."fechaEvento" >= $1::timestamp
       GROUP BY b."primerNombre", b."primerApellido", b."nivel", p."plataforma"
       ORDER BY asistencias DESC
       LIMIT $2`,
      [sinceDate, limit]
    );
  }

  /**
   * Count enrollments in a date range
   */
  async countEnrollmentsInRange(startDate: string, endDate: string): Promise<number> {
    const row = await queryOne<{ count: string }>(
      `SELECT COUNT(*) as count
       FROM "ACADEMICA_BOOKINGS"
       WHERE "fechaEvento" >= $1::timestamp AND "fechaEvento" <= $2::timestamp`,
      [startDate, endDate]
    );
    return parseInt(row?.count ?? '0', 10);
  }

  /**
   * Get WELCOME bookings with student details for the welcome-session page.
   * Returns one row per student booking (not per event).
   */
  async findWelcomeBookings(startDate?: string, endDate?: string) {
    // Partimos desde ACADEMICA_BOOKINGS para incluir todos los bookings WELCOME,
    // incluidos los históricos de Wix que no tienen enlace a CALENDARIO.
    // LEFT JOIN a CALENDARIO en lugar de INNER JOIN para no perder esos registros.
    const conditions = [
      esWelcomeSql('ab', 'c'),
      `(ab."cancelo" IS NULL OR ab."cancelo" = false)`,
      // Quien ya recibió el video de bienvenida queda resuelto en la pestaña Video
      // Welcome (Enviados): no tiene nada más que gestionarse aquí.
      `NOT EXISTS (SELECT 1 FROM "WELCOME_VIDEO_ENVIOS" ve
                    WHERE ve."academicaId" = COALESCE(ab."studentId", ab."idEstudiante"))`,
    ];
    const params: any[] = [];
    let paramIdx = 1;

    // Fecha se filtra por COALESCE(c."dia", ab."fechaEvento") para cubrir
    // tanto bookings con CALENDARIO enlazado como los sin enlace.
    if (startDate) {
      // ISO string con offset UTC enviado desde el cliente → inicio del día en hora local
      conditions.push(`COALESCE(c."dia", ab."fechaEvento") >= $${paramIdx}::timestamptz`);
      params.push(startDate);
      paramIdx++;
    }
    if (endDate) {
      // ISO string con offset UTC enviado desde el cliente → fin del día en hora local (23:59:59)
      conditions.push(`COALESCE(c."dia", ab."fechaEvento") <= $${paramIdx}::timestamptz`);
      params.push(endDate);
      paramIdx++;
    }

    return queryMany(
      `SELECT
         ab."_id",
         COALESCE(ab."primerNombre", a."primerNombre", p."primerNombre", '') as "primerNombre",
         COALESCE(ab."primerApellido", a."primerApellido", p."primerApellido", '') as "primerApellido",
         COALESCE(p."segundoNombre", a."segundoNombre", '') as "segundoNombre",
         COALESCE(p."segundoApellido", a."segundoApellido", '') as "segundoApellido",
         COALESCE(p."celular", a."celular", '') as "celular",
         COALESCE(c."dia", ab."fechaEvento") as "fechaEvento",
         (ab."asistio" IS TRUE OR ab."asistencia" IS TRUE) as "asistencia",
         ${asistioAlgunaWelcomeSql('ab')} as "asistioAlguna",
         COALESCE(p."numeroId", a."numeroId", '') as "numeroId",
         COALESCE(p."contrato", a."contrato", '') as "contrato",
         COALESCE(ab."studentId", ab."idEstudiante") as "idEstudiante",
         ab."nivel",
         ab."advisor",
         COALESCE(p."plataforma", a."plataforma", '') as "plataforma",
         COALESCE(p."campaign", '') as "campaign",
         COALESCE(c."_id", ab."eventoId", ab."idEvento") as "eventoId",
         COUNT(*) OVER (PARTITION BY COALESCE(ab."studentId", ab."idEstudiante")) as "totalSesionesWelcome"
       FROM "ACADEMICA_BOOKINGS" ab
       LEFT JOIN "CALENDARIO" c ON (c."_id" = ab."eventoId" OR c."_id" = ab."idEvento")
       LEFT JOIN "ACADEMICA" a ON (ab."studentId" = a."_id" OR ab."idEstudiante" = a."_id")
       LEFT JOIN "PEOPLE" p ON ${fichaDePersonaSql('a', 'p')}
         AND (p."tipoUsuario" = 'BENEFICIARIO' OR p."tipoUsuario" = 'BENEFICIARIA')
       WHERE ${conditions.join(' AND ')}
       ORDER BY COALESCE(c."dia", ab."fechaEvento") ASC, ab."primerApellido" ASC, ab."primerNombre" ASC`,
      params
    );
  }

  /**
   * Los que NO asistieron a su sesión WELCOME — la bandeja de reagendamientos.
   *
   * «No asistió» = la sesión YA se dictó, el agendamiento sigue vivo (no se
   * canceló) y nadie marcó asistencia. Un evento que aún no ocurre no es una
   * inasistencia, por eso el corte es `< NOW()`.
   *
   * ⚠ El agendamiento viejo NO se toca al reagendar: el alumno sí faltó y eso es
   * su historia. Lo que lo saca de la bandeja es **tener una sesión WELCOME
   * futura**, que se DERIVA aquí con un LATERAL en vez de guardarse en una
   * bandera — una bandera quedaría desfasada en cuanto se borrara ese evento o
   * se cancelara el agendamiento (mismo patrón que Nivelaciones).
   *
   * Quien faltó a una bienvenida pero ASISTIÓ a otra no entra: ya tuvo su
   * bienvenida, no hay nada que reagendarle.
   */
  async findWelcomeInasistentes(startDate?: string, endDate?: string) {
    const conditions = [
      esWelcomeSql('ab', 'c'),
      `(ab."cancelo" IS NULL OR ab."cancelo" = false)`,
      `COALESCE(c."dia", ab."fechaEvento") < NOW()`,
      `ab."asistio" IS NOT TRUE`,
      `ab."asistencia" IS NOT TRUE`,
      `NOT ${asistioAlgunaWelcomeSql('ab')}`,
      // Quien ya faltó a dos va a "Video Welcome": con el tope de 2 no se le puede
      // reagendar, así que aquí sólo haría ruido.
      `COALESCE(ab."studentId", ab."idEstudiante", '') NOT IN (${idsEnVideoWelcomeSql()})`,
    ];
    const params: any[] = [];
    let i = 1;
    if (startDate) { conditions.push(`COALESCE(c."dia", ab."fechaEvento") >= $${i}::timestamptz`); params.push(startDate); i++; }
    if (endDate) { conditions.push(`COALESCE(c."dia", ab."fechaEvento") <= $${i}::timestamptz`); params.push(endDate); i++; }

    return queryMany(
      `SELECT
         ab."_id",
         COALESCE(ab."studentId", ab."idEstudiante") AS "idEstudiante",
         COALESCE(ab."primerNombre", a."primerNombre", p."primerNombre", '') AS "primerNombre",
         COALESCE(ab."primerApellido", a."primerApellido", p."primerApellido", '') AS "primerApellido",
         COALESCE(p."celular", a."celular", '') AS "celular",
         COALESCE(p."numeroId", a."numeroId", '') AS "numeroId",
         COALESCE(p."contrato", a."contrato", '') AS "contrato",
         COALESCE(p."campaign", '') AS "campaign",
         COALESCE(p."tipoCurso", '') AS "tipoCurso",
         COALESCE(p."plataforma", a."plataforma", '') AS "plataforma",
         COALESCE(c."dia", ab."fechaEvento") AS "fechaEvento",
         COALESCE(c."_id", ab."eventoId", ab."idEvento") AS "eventoId",
         COALESCE(c."nivel", ab."nivel", '') AS "modulo",
         COALESCE(g."nombreCompleto", c."advisor", ab."advisor", '') AS "advisorNombre",
         rea."fechaEvento" AS "reagendadoA"
       FROM "ACADEMICA_BOOKINGS" ab
       LEFT JOIN "CALENDARIO" c ON (c."_id" = ab."eventoId" OR c."_id" = ab."idEvento")
       LEFT JOIN "GUIAS" g ON g."_id" = c."advisor"
       LEFT JOIN "ACADEMICA" a ON (ab."studentId" = a."_id" OR ab."idEstudiante" = a."_id")
       LEFT JOIN "PEOPLE" p ON ${fichaDePersonaSql('a', 'p')}
         AND (p."tipoUsuario" = 'BENEFICIARIO' OR p."tipoUsuario" = 'BENEFICIARIA')
       LEFT JOIN LATERAL (
         SELECT COALESCE(c2."dia", b2."fechaEvento") AS "fechaEvento"
           FROM "ACADEMICA_BOOKINGS" b2
           LEFT JOIN "CALENDARIO" c2 ON (c2."_id" = b2."eventoId" OR c2."_id" = b2."idEvento")
          WHERE (b2."studentId" = COALESCE(ab."studentId", ab."idEstudiante")
                 OR b2."idEstudiante" = COALESCE(ab."studentId", ab."idEstudiante"))
            AND (b2."cancelo" IS NULL OR b2."cancelo" = false)
            AND ${esWelcomeSql('b2', 'c2')}
            AND COALESCE(c2."dia", b2."fechaEvento") > NOW()
          ORDER BY COALESCE(c2."dia", b2."fechaEvento") ASC
          LIMIT 1
       ) rea ON TRUE
       WHERE ${conditions.join(' AND ')}
       ORDER BY COALESCE(c."dia", ab."fechaEvento") DESC, ab."primerApellido" ASC, ab."primerNombre" ASC`,
      params
    );
  }

  /**
   * Alumnos con la bienvenida PENDIENTE DE AGENDAR: siguen en el curso puente
   * WELCOME, ya crearon su perfil en /nuevo-usuario y no tienen NINGUNA bienvenida
   * agendada (no cancelada), ni pasada ni futura.
   *
   * La pertenencia se DERIVA, no se guarda: al agendarle una sesión sale solo de la
   * cola. Así entran los tres caminos que dejan el perfil sin bienvenida —la
   * casilla "prefiero que me contacten", el enlace de sólo perfil y que no hubiera
   * sesiones—. `welcomePendienteMotivo` es sólo la etiqueta de por qué.
   *
   * Quien faltó a una bienvenida tiene agendamiento, así que no entra aquí: está en
   * Reagendamientos (o en Video Welcome). Sólo alumnos que ocupan cupo (la misma
   * regla de los salones): un contrato anulado, en hold o de prueba no se agenda.
   */
  async findWelcomePendientesAgendar() {
    return queryMany(
      `SELECT a."_id" AS "academicaId",
              COALESCE(p."primerNombre", a."primerNombre", '') AS "primerNombre",
              COALESCE(p."primerApellido", a."primerApellido", '') AS "primerApellido",
              COALESCE(p."numeroId", a."numeroId", '') AS "numeroId",
              COALESCE(p."contrato", a."contrato", '') AS "contrato",
              COALESCE(p."celular", a."celular", '') AS "celular",
              COALESCE(p."campaign", '') AS "campaign",
              COALESCE(p."tipoCurso", '') AS "tipoCurso",
              COALESCE(p."apoderado", '') AS "apoderado",
              COALESCE(p."apoderadoTelefono", '') AS "apoderadoTelefono",
              a."welcomePendienteMotivo" AS "motivo",
              COALESCE(a."welcomePendienteDesde", ur."perfilActualizado") AS "pendienteDesde"
         FROM "ACADEMICA" a
         JOIN LATERAL (
           SELECT * FROM "PEOPLE" pp
            WHERE pp."numeroId" = a."numeroId"
              AND pp."tipoUsuario" IN ('BENEFICIARIO', 'BENEFICIARIA')
            ORDER BY ${ordenPersonaDeFichaSql('pp', 'a')}, pp."_updatedDate" DESC NULLS LAST
            LIMIT 1
         ) p ON TRUE
         LEFT JOIN LATERAL (
           SELECT u."perfilActualizado" FROM "USUARIOS_ROLES" u
            WHERE a."userLogin" IS NOT NULL AND LOWER(TRIM(u."userLogin")) = LOWER(TRIM(a."userLogin"))
            LIMIT 1
         ) ur ON TRUE
        WHERE UPPER(COALESCE(a."curso", '')) = 'WELCOME'
          AND NULLIF(TRIM(COALESCE(a."detallesPersonales", '')), '') IS NOT NULL
          AND ${cupoOcupadoSql('p')}
          AND NOT EXISTS (
            SELECT 1
              FROM "ACADEMICA_BOOKINGS" bw
              LEFT JOIN "CALENDARIO" cw ON (cw."_id" = bw."eventoId" OR cw."_id" = bw."idEvento")
             WHERE (bw."studentId" = a."_id" OR bw."idEstudiante" = a."_id")
               AND (bw."cancelo" IS NULL OR bw."cancelo" = false)
               AND ${esWelcomeSql('bw', 'cw')}
          )
        ORDER BY COALESCE(a."welcomePendienteDesde", ur."perfilActualizado") ASC NULLS FIRST,
                 COALESCE(p."primerApellido", a."primerApellido") ASC`,
      []
    );
  }

  /**
   * Sesiones WELCOME FUTURAS de un módulo, con su ocupación — las opciones que se
   * le pueden ofrecer a un alumno al reagendarlo.
   *
   * ⚠ Se filtra por MÓDULO (IMPULSA / MOSKIDS / MOSADULTOS) porque cada grupo de
   * cursos tiene su propio Welcome: sin ese filtro a un alumno de IMPULSA se le
   * ofrecería la bienvenida de otro programa.
   */
  async findWelcomeEventosFuturos(modulo: string) {
    return queryMany(
      `SELECT c."_id", c."dia" AS "fechaEvento", c."hora",
              COALESCE(c."nivel", '') AS "modulo",
              COALESCE(g."nombreCompleto", c."advisor", '') AS "advisorNombre",
              COALESCE(c."limiteUsuarios", 0)::int AS "limiteUsuarios",
              (SELECT COUNT(*)::int FROM "ACADEMICA_BOOKINGS" b
                WHERE (b."eventoId" = c."_id" OR b."idEvento" = c."_id")
                  AND (b."cancelo" IS NULL OR b."cancelo" = false)) AS "inscritos"
         FROM "CALENDARIO" c
         LEFT JOIN "GUIAS" g ON g."_id" = c."advisor"
        WHERE (c."tipo" = 'WELCOME' OR c."evento" = 'WELCOME' OR c."nivel" = 'WELCOME'
               OR (c."tituloONivel" IS NOT NULL AND c."tituloONivel" ILIKE '%WELCOME%'))
          AND UPPER(COALESCE(c."nivel", '')) = UPPER($1)
          AND c."dia" > NOW()
        ORDER BY c."dia" ASC
        LIMIT 100`,
      [modulo]
    );
  }

  /**
   * Get SESSION bookings with student names resolved from ACADEMICA/PEOPLE
   */
  async findSessionBookings(startDate?: string, endDate?: string) {
    const conditions = [
      `(c."tituloONivel" IS NULL OR c."tituloONivel" NOT LIKE '%WELCOME%')`,
      `(ab."cancelo" IS NULL OR ab."cancelo" = false)`
    ];
    const params: any[] = [];
    let paramIdx = 1;

    if (startDate) {
      conditions.push(`c."dia" >= $${paramIdx}::timestamp`);
      params.push(startDate);
      paramIdx++;
    }
    if (endDate) {
      conditions.push(`c."dia" < $${paramIdx}::timestamp`);
      params.push(endDate);
      paramIdx++;
    }

    return queryMany(
      `SELECT
         ab."_id",
         COALESCE(ab."primerNombre", a."primerNombre", p."primerNombre", '') as "primerNombre",
         COALESCE(ab."primerApellido", a."primerApellido", p."primerApellido", '') as "primerApellido",
         COALESCE(p."segundoNombre", a."segundoNombre", '') as "segundoNombre",
         COALESCE(p."segundoApellido", a."segundoApellido", '') as "segundoApellido",
         COALESCE(p."celular", a."celular", '') as "celular",
         c."dia" as "fechaEvento",
         ab."asistio" as "asistencia",
         COALESCE(p."numeroId", a."numeroId", '') as "numeroId",
         COALESCE(ab."studentId", ab."idEstudiante") as "idEstudiante",
         COALESCE(c."nivel", ab."nivel") as "nivel",
         COALESCE(c."step", ab."step") as "step",
         COALESCE(adv."nombreCompleto", adv."primerNombre" || ' ' || adv."primerApellido", c."advisor") as "advisor",
         COALESCE(p."plataforma", a."plataforma", '') as "plataforma"
       FROM "CALENDARIO" c
       INNER JOIN "ACADEMICA_BOOKINGS" ab ON (c."_id" = ab."eventoId" OR c."_id" = ab."idEvento")
       LEFT JOIN "ACADEMICA" a ON (ab."studentId" = a."_id" OR ab."idEstudiante" = a."_id")
       LEFT JOIN "PEOPLE" p ON ${fichaDePersonaSql('a', 'p')} AND p."tipoUsuario" = 'BENEFICIARIO'
       LEFT JOIN "GUIAS" adv ON c."advisor" = adv."_id"
       WHERE ${conditions.join(' AND ')}
       ORDER BY c."dia" DESC, ab."primerApellido" ASC, ab."primerNombre" ASC`,
      params
    );
  }

  // ── Panel Estudiante helpers ──

  /**
   * Próximas clases del alumno.
   *
   * `desdeMin` es cuánto se mira HACIA ATRÁS. Por defecto 15 min —lo justo para
   * que la clase en curso no desaparezca del panel apenas empieza—, pero el panel
   * pide más: quien generó su acceso a Zoom conserva el ícono hasta 10 min antes
   * del final, y con la ventana de 15 la clase se le caía de la lista y el ícono
   * desaparecía con ella. Un bloque de IMPULSA dura 2h30, así que el panel pide 3 h.
   *
   * Devuelve además `zoomAccesoEn`: el primer acceso del alumno a ESA clase, que
   * es lo que abre su ventana de reconexión. Se busca por evento o por el INSTANTE
   * de la clase —un alumno no puede tener dos a la misma hora—, así que el registro
   * sobrevive a una regeneración del curso, que cambia los ids de los eventos.
   */
  async findUpcomingByStudentId(studentId: string, limit: number = 10, desdeMin: number = 15) {
    return queryMany(
      `SELECT ab.*,
              COALESCE(c."step", ab."step") AS "step",
              COALESCE(c."nombreEvento", ab."nombreEvento") AS "nombreEvento",
              c."tipo" AS "eventoTipo",
              a."nombreCompleto" as "advisorNombre",
              za."primero" AS "zoomAccesoEn",
              -- El enlace sale de la ficha del guía DEL EVENTO; la copia del
              -- evento y la del agendamiento quedan de respaldo.
              ${enlaceClaseSql('ge', `COALESCE(c."linkZoom", ab."linkZoom")`)} as "eventLinkZoom"
       FROM "ACADEMICA_BOOKINGS" ab
       LEFT JOIN "GUIAS" a ON ab."advisor" = a."_id"
       LEFT JOIN "CALENDARIO" c ON (ab."eventoId" = c."_id" OR ab."idEvento" = c."_id")
       LEFT JOIN "GUIAS" ge ON ge."_id" = c."advisor"
       LEFT JOIN LATERAL (
         SELECT MIN(z."_createdDate") AS primero
           FROM "ZOOM_ACCESOS" z
          WHERE z."academicaId" = $1
            AND (z."eventoId" = c."_id" OR z."fechaEvento" = ab."fechaEvento")
       ) za ON TRUE
       WHERE (ab."idEstudiante" = $1 OR ab."studentId" = $1)
         AND ab."cancelo" = false
         AND ab."fechaEvento" >= NOW() - ($3 || ' minutes')::interval
       ORDER BY ab."fechaEvento" ASC
       LIMIT $2`,
      [studentId, limit, String(Math.max(0, Math.round(desdeMin)))]
    );
  }

  async getStudentAttendanceStats(studentId: string) {
    return queryOne(
      `SELECT
        COUNT(CASE WHEN "fechaEvento" < NOW() THEN 1 END)::int as total,
        COUNT(CASE WHEN
          "asistio" = true OR "asistencia" = true
          OR (
            (NULLIF(REGEXP_REPLACE(COALESCE("step", "nombreEvento", ''), '[^0-9]', '', 'g'), '')::int % 5 = 0)
            AND "participacion" = true
          )
        THEN 1 END)::int as asistencias,
        COUNT(CASE WHEN
          ("asistio" IS NULL OR "asistio" = false)
          AND ("asistencia" IS NULL OR "asistencia" = false)
          AND NOT (
            (NULLIF(REGEXP_REPLACE(COALESCE("step", "nombreEvento", ''), '[^0-9]', '', 'g'), '')::int % 5 = 0)
            AND "participacion" = true
          )
          AND ("cancelo" IS NULL OR "cancelo" = false)
          AND "fechaEvento" < NOW()
        THEN 1 END)::int as ausencias,
        COUNT(CASE WHEN "cancelo" = true THEN 1 END)::int as canceladas,
        -- Faltas con excusa aceptada. NO se descuentan de "ausencias": la falta
        -- sigue siendo falta y este número es información aparte.
        COUNT(CASE WHEN "escusa" = true AND "fechaEvento" < NOW() THEN 1 END)::int as justificadas
       FROM "ACADEMICA_BOOKINGS"
       WHERE ("idEstudiante" = $1 OR "studentId" = $1)`,
      [studentId]
    );
  }

  async findCommentsForStudent(studentId: string, limit: number = 50) {
    return queryMany(
      `SELECT ab."_id", ab."fechaEvento", ab."nivel", ab."step", ab."advisor",
              ab."advisorAnotaciones", ab."comentarios", ab."calificacion",
              a."nombreCompleto" as "advisorNombre"
       FROM "ACADEMICA_BOOKINGS" ab
       LEFT JOIN "GUIAS" a ON ab."advisor" = a."_id"
       WHERE (ab."idEstudiante" = $1 OR ab."studentId" = $1)
         AND (ab."advisorAnotaciones" IS NOT NULL AND ab."advisorAnotaciones" != ''
              OR ab."comentarios" IS NOT NULL AND ab."comentarios" != '')
       ORDER BY ab."fechaEvento" DESC
       LIMIT $2`,
      [studentId, limit]
    );
  }

  // NOTA MOSAICO: aquí vivían countWeeklyBookingsByType, countWeeklyTrainingBookings,
  // existsSameDaySession y hasPendingSession — soportaban los límites semanales y
  // reglas de sesión del motor LGS, retirados de student-booking.service (2026-07-23).

  async existsByStudentAndEvent(studentId: string, eventId: string): Promise<boolean> {
    const row = await queryOne(
      `SELECT 1 FROM "ACADEMICA_BOOKINGS"
       WHERE ("idEstudiante" = $1 OR "studentId" = $1)
         AND ("eventoId" = $2 OR "idEvento" = $2)
         AND "cancelo" = false
       LIMIT 1`,
      [studentId, eventId]
    );
    return !!row;
  }

  async findBookingById(bookingId: string) {
    return queryOne(
      `SELECT b.*,
              COALESCE(c."step", b."step") AS "step",
              COALESCE(c."nivel", b."nivel") AS "nivel",
              COALESCE(c."tipo", b."tipoEvento") AS "tipo"
       FROM "ACADEMICA_BOOKINGS" b
       LEFT JOIN "CALENDARIO" c ON (c."_id" = b."eventoId" OR c."_id" = b."idEvento")
       WHERE b."_id" = $1`,
      [bookingId]
    );
  }

  /**
   * REGLA MOSAICO (2026-07-23): un alumno NO puede estar en dos eventos que se
   * CRUCEN en el tiempo. Devuelve el primer booking activo cuyo intervalo
   * [fechaEvento, fechaEvento + duración) se solapa con [startISO, endISO).
   * La duración se deriva del tipo (NIVELACION=30 min, resto=60), igual que el
   * chequeo de solape de guías (admin-events). Cubre también solapes parciales
   * (p.ej. sesión 17:00-18:00 vs nivelación 17:30), no solo el mismo instante.
   */
  async findScheduleConflict(
    studentId: string,
    startISO: string,
    endISO: string,
    /** Sólo cuenta los cruces con agendamientos de este tipo (p.ej. un taller sólo choca con otro taller). */
    soloTipo?: string
  ): Promise<{ _id: string; nombreEvento: string | null; ts: string; tipo: string | null } | null> {
    const params: any[] = [studentId, startISO, endISO];
    let filtroTipo = '';
    if (soloTipo) {
      params.push(soloTipo.toUpperCase());
      filtroTipo = `AND UPPER(COALESCE(b."tipo", b."tipoEvento", '')) = $4`;
    }
    const row = await queryOne<{ _id: string; nombreEvento: string | null; ts: string; tipo: string | null }>(
      `SELECT b."_id", b."nombreEvento", b."fechaEvento"::text AS ts,
              COALESCE(b."tipo", b."tipoEvento") AS tipo
       FROM "ACADEMICA_BOOKINGS" b
       WHERE (b."idEstudiante" = $1 OR b."studentId" = $1)
         AND b."cancelo" = false
         AND b."fechaEvento" < $3::timestamptz
         AND b."fechaEvento" + (INTERVAL '1 minute' * COALESCE(
               (SELECT ce."duracionMin" FROM "CALENDARIO" ce WHERE ce."_id" = COALESCE(b."eventoId", b."idEvento")),
               CASE WHEN UPPER(COALESCE(b."tipo", b."tipoEvento", '')) IN ('NIVELACION','GRADUACION') THEN 30 ELSE 60 END)) > $2::timestamptz
         ${filtroTipo}
       ORDER BY b."fechaEvento"
       LIMIT 1`,
      params
    );
    return row ?? null;
  }

  /**
   * Get timestamps (ISO UTC) of bookings whose event falls within the given
   * UTC range. Used by the booking flow to prevent the student from booking
   * two events at the SAME moment in time.
   *
   * Why a range and not just a date: a previous version returned only the
   * time-of-day, which made past bookings at 00:00 block future events at
   * 00:00 (different day). Comparing full timestamps eliminates that
   * ambiguity.
   *
   * Each row carries the event it belongs to: the student's own booking of an
   * event has, by definition, the same timestamp as that event, so the caller
   * needs the id to tell "already enrolled here" apart from "busy with
   * something else at that time". `tipo` and `nombreEvento` let the caller
   * measure the overlap and say what the event clashes with.
   */
  async findBookedInRange(
    studentId: string,
    startISO: string,
    endISO: string
  ): Promise<{ ts: string; eventoId: string | null; tipo: string | null; nombreEvento: string | null }[]> {
    const rows = await queryMany<{ ts: string; eventoId: string | null; tipo: string | null; nombreEvento: string | null }>(
      `SELECT "fechaEvento"::text AS ts, COALESCE("eventoId", "idEvento") AS "eventoId",
              COALESCE("tipo", "tipoEvento") AS tipo, "nombreEvento"
       FROM "ACADEMICA_BOOKINGS"
       WHERE ("idEstudiante" = $1 OR "studentId" = $1)
         AND "fechaEvento" >= $2::timestamptz
         AND "fechaEvento" <= $3::timestamptz
         AND "cancelo" = false`,
      [studentId, startISO, endISO]
    );
    // Normalize via Date so we can compare with `.toISOString()` of the
    // candidate event in JS.
    return rows.map((r) => ({ ...r, ts: new Date(r.ts).toISOString() }));
  }

  async cancelBooking(bookingId: string) {
    return queryOne(
      `UPDATE "ACADEMICA_BOOKINGS"
       SET "cancelo" = true, "_updatedDate" = NOW()
       WHERE "_id" = $1
       RETURNING *`,
      [bookingId]
    );
  }

}

export const BookingRepository = new BookingRepositoryClass();
