import 'server-only';
import { query, transaction } from '@/lib/postgres';
import { ValidationError } from '@/lib/errors';
import { resolverCurso } from '@/services/curso-resolver.service';
import type { PoolClient } from 'pg';
import { ids } from '@/lib/id-generator';
import { parseHorario } from '@/lib/cursos-campaign';
import { esFestivoChile } from '@/lib/festivos-chile';
import { fechasFestivasDeCurso } from './festivos-personalizados.service';
import { eventoCompartidoIdDeGrupo } from '@/lib/grupo-horario-server';
import { bookingConRegistroSql } from '@/lib/booking-registro';
import { mapearLeccionesSalon } from './repetir-clase.service';
import { esAprobadoSql } from '@/lib/estados';
import { TZ_OPERACION } from '@/lib/cursos-campaign';
import { calcularFechasCurso } from '@/lib/calendario-curso';

/**
 * Generación de eventos de CALENDARIO a partir de un curso de campaña.
 *
 * Cada curso (campaña + tipo + salón + guía + horario + inicio/final + cupos) se
 * expande a N sesiones reales: por cada día de la semana del horario, una sesión
 * en cada fecha del intervalo [inicioCurso, finalCurso].
 *
 * Zona horaria: el `dia` se ancla a la hora de Chile (`America/Santiago`, donde
 * opera la academia) — el front lo renderiza en la hora LOCAL de cada cliente, así
 * un usuario en Chile/Colombia/España ve la hora que le corresponde, sin desfases.
 *
 * Tipo de evento: SESSION. (En la UI, el tipo CLUB se muestra como "TALLER".)
 */

const PLATAFORMA_TZ = TZ_OPERACION;
const MAX_EVENTOS_POR_CURSO = 2000;

export interface CursoParaEventos {
  _id: string;
  campaign: string;
  tipoCurso: string;
  salon?: string | null;
  guia?: string | null;
  horarioCurso: string;
  inicioCurso?: string | null;
  finalCurso?: string | null;
  numeroUsuarios?: number | null;
  linkZoom?: string | null;
  /**
   * Grupo de salón (hasta 3 cursos con el mismo guía y horario). Si viene, cada
   * evento recibe un `eventoCompartidoId` DERIVADO de (grupo + fecha/hora), así
   * que los eventos de los cursos hermanos quedan enlazados solos — y el enlace
   * se reconstruye en cada regeneración sin que haya nada que mantener.
   */
  grupoHorarioId?: string | null;
}

/** Elimina todos los eventos de CALENDARIO generados por un curso de campaña. */
export async function eliminarEventosCurso(cursoId: string): Promise<number> {
  const r = await query(`DELETE FROM "CALENDARIO" WHERE "cursoCampaignId" = $1`, [cursoId]);
  return r.rowCount ?? 0;
}

/**
 * (Re)genera los eventos de un curso: borra los previos del curso e inserta los
 * nuevos según horario + intervalo de fechas. Idempotente (enlazado por
 * cursoCampaignId). Devuelve la cantidad de eventos creados.
 */
export async function generarEventosCurso(curso: CursoParaEventos): Promise<number> {
  const inicio = curso.inicioCurso ? String(curso.inicioCurso).slice(0, 10) : '';
  const fin = curso.finalCurso ? String(curso.finalCurso).slice(0, 10) : '';
  const parsed = parseHorario(curso.horarioCurso);

  // Siempre limpiamos los previos (regeneración en edición / upsert).
  await eliminarEventosCurso(curso._id);

  if (!parsed || !inicio || !fin) return 0;
  // Feriados de Chile, festivos declarados y suspensiones: NO se agenda clase ese
  // día; esa sesión se corre al FINAL del curso (se mantiene el nº total de
  // sesiones = nº de clases del horario en el intervalo). Si el curso se CERRÓ en
  // Ajuste Cursos, nunca se agenda después de su fecha de cierre.
  const fechas = calcularFechasCurso({
    inicio, fin, dias: parsed.dias,
    noHayClase: await diasSinClaseCurso(curso._id),
    max: MAX_EVENTOS_POR_CURSO,
    hasta: await cierreDelCurso(curso._id),
  });
  if (fechas.length === 0) return 0;
  return insertarEventosCurso(curso, fechas);
}

/**
 * Días en que un curso NO tiene clase: feriado de Chile, festivo declarado por
 * Académico (Sesiones › Festivos, global) o suspensión de ESE curso (Suspende
 * Sesión). Las suspensiones viven en tabla porque regenerar un curso borra y
 * recrea sus eventos: sin persistirlas, la fecha suspendida reaparecería.
 */
export async function diasSinClaseCurso(cursoId: string): Promise<(fecha: string) => boolean> {
  const susp = await query<{ fecha: string }>(
    `SELECT "fecha"::text AS "fecha" FROM "CURSOS_SUSPENSIONES" WHERE "cursoCampaignId" = $1`,
    [cursoId]
  ).catch(() => ({ rows: [] as { fecha: string }[] })); // tabla aún no creada → sin suspensiones
  const suspendidas = new Set(susp.rows.map((r) => String(r.fecha).slice(0, 10)));
  const tc = await query<{ tipoCurso: string }>(`SELECT "tipoCurso" FROM "CURSOS_CAMPAIGN" WHERE "_id" = $1`, [cursoId])
    .catch(() => ({ rows: [] as { tipoCurso: string }[] }));
  // Sólo los festivos cuyo alcance incluye a ESTE curso (todos/MOSAICO, o los que lo nombran).
  const personalizados = await fechasFestivasDeCurso(cursoId, tc.rows[0]?.tipoCurso || '');
  return (d: string) => esFestivoChile(d) || personalizados.has(d) || suspendidas.has(d);
}

/** Fecha de cierre fijada en Ajuste Cursos (YYYY-MM-DD), o null si no se cerró. */
export async function cierreDelCurso(cursoId: string): Promise<string | null> {
  const r = await query<{ c: string | null }>(
    `SELECT "cierreCurso"::text AS c FROM "CURSOS_CAMPAIGN" WHERE "_id" = $1`, [cursoId]
  ).catch(() => ({ rows: [] as { c: string | null }[] })); // columna aún no creada → sin cierre
  const c = r.rows[0]?.c;
  return c ? String(c).slice(0, 10) : null;
}

/**
 * Inserta los eventos de un curso en las fechas dadas, SIN borrar los que ya
 * tiene, y les asigna su lección. Es el único INSERT de eventos de curso: lo usan
 * la generación completa y la ampliación de Ajuste Cursos, así que una clase
 * agregada nace con el mismo guía, Zoom, título y enlace de grupo que las demás.
 */
export async function insertarEventosCurso(
  curso: CursoParaEventos,
  fechas: string[],
  /**
   * Dentro de una transacción: el INSERT va por ese cliente y las lecciones NO se
   * asignan aquí (el que llama lo hace tras el COMMIT, con `mapearLeccionesSalon`),
   * porque el mapeo lee con otra conexión y no vería las clases aún sin confirmar.
   */
  client?: PoolClient,
): Promise<number> {
  const parsed = parseHorario(curso.horarioCurso);
  if (!parsed || fechas.length === 0) return 0;

  const hora = parsed.hora.length === 4 ? `0${parsed.hora}` : parsed.hora; // "9:00"→"09:00"
  const salon = (curso.salon || '').trim();
  const titulo = [curso.campaign, curso.tipoCurso, salon].filter(Boolean).join(' - ');
  const advisor = (curso.guia || '').trim();
  const nivel = curso.tipoCurso;
  const limite = Number(curso.numeroUsuarios) || 0;
  // El link de la sesión es la sala Zoom de la GUÍA asignada (ella dicta la clase
  // en su sala). Si el curso trae un linkZoom explícito, ese manda; si no, se
  // resuelve el zoom de la guía. Sin guía / sin zoom → null (queda sin link).
  let linkZoom = curso.linkZoom || null;
  if (!linkZoom && advisor) {
    const gz = await query<{ zoom: string | null }>(
      `SELECT "zoom" FROM "GUIAS" WHERE "_id" = $1 LIMIT 1`, [advisor]
    ).catch(() => ({ rows: [] as { zoom: string | null }[] }));
    linkZoom = (gz.rows[0]?.zoom || '').trim() || null;
  }

  // INSERT multi-fila. Columnas parametrizadas por evento (15); el resto literales.
  const grupo = (curso.grupoHorarioId || '').trim() || null;
  const cols = '"_id","tipo","evento","fecha","hora","dia","advisor","nivel","titulo","tituloONivel","nombreEvento","linkZoom","limiteUsuarios","cursoCampaignId","eventoCompartidoId","inscritos","origen","sesionCerrada","_createdDate","_updatedDate"';
  const params: any[] = [];
  const rows: string[] = [];
  fechas.forEach((fecha, r) => {
    const b = r * 15;
    rows.push(
      `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},` +
      `($${b + 6}::timestamp AT TIME ZONE '${PLATAFORMA_TZ}'),` +
      `$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 13},$${b + 14},$${b + 15},` +
      `0,'POSTGRES',false,NOW(),NOW())`
    );
    params.push(
      ids.event(),      // _id
      'SESSION',        // tipo
      'SESSION',        // evento
      fecha,            // fecha
      hora,             // hora
      `${fecha} ${hora}:00`, // dia (timestamp local → AT TIME ZONE Chile)
      advisor,          // advisor (guía _id)
      nivel,            // nivel (tipoCurso)
      titulo,           // titulo (NOT NULL)
      titulo,           // tituloONivel = "Campaña - Curso - Salón"
      curso.horarioCurso, // nombreEvento = horario
      linkZoom,         // linkZoom
      limite,           // limiteUsuarios
      curso._id,        // cursoCampaignId
      // Enlace con los cursos hermanos del grupo: se DERIVA de (grupo + fecha/hora
      // local), no se guarda en ningún lado, así que sobrevive a las regeneraciones.
      grupo ? eventoCompartidoIdDeGrupo(grupo, `${fecha} ${hora}`) : null,
    );
  });

  const sql = `INSERT INTO "CALENDARIO" (${cols}) VALUES ${rows.join(', ')}`;
  if (client) {
    await client.query(sql, params);
    return fechas.length;
  }
  await query(sql, params);
  // Camino B: asigna a cada sesión su lección (secuencia del curso por fecha).
  try { await mapearLeccionesSalon(curso._id); } catch { /* best-effort */ }
  return fechas.length;
}

/** Campos de estado del booking que NO deben perderse al regenerar. */
const STATE_COLS = ['asistio', 'asistencia', 'participacion', 'noAprobo', 'cancelo', 'calificacion', 'comentarios'] as const;

export interface RegenResult {
  eventos: number;
  bookings: number;
  alumnos: number;
  estadoReaplicado: number;
  /** Estado cuya fecha ya no existe como evento (p.ej. la fecha quedó suspendida). */
  estadoSinMatch: number;
}

/**
 * Regenera los eventos de UN curso preservando la asistencia ya tomada.
 *
 * Regenerar = borrar y recrear desde (inicio, final, horario), descontando
 * festivos y suspensiones. Como eso destruiría la asistencia marcada, aquí se
 * snapshotea el estado por (estudiante, fecha) y se re-aplica al booking nuevo de
 * la misma fecha. Las fechas pasadas no cambian, así que el estado vuelve a su
 * sitio; si una fecha con estado quedó suspendida, se reporta en `estadoSinMatch`.
 *
 * Los alumnos se derivan de PEOPLE (beneficiarios aprobados del curso), no de los
 * bookings — así es robusto aunque los bookings se hayan borrado.
 */
export async function regenerarCursoPreservandoEstado(
  cursoId: string,
  /**
   * Cómo se rehacen los eventos. Por defecto el motor de MOSAICO (horario semanal).
   * IMPULSA pasa el suyo: su calendario son sesiones L-M-V más entrenamientos y
   * evaluaciones en fechas fijas, y rehacerlo con el de MOSAICO se los borraría.
   */
  regenerarEventos: (curso: any) => Promise<number> = generarEventosCurso,
): Promise<RegenResult> {
  const cursoRow = await query<any>(
    `SELECT "_id","campaign","tipoCurso","salon","guia","horarioCurso",
            "inicioCurso"::text AS "inicioCurso", "finalCurso"::text AS "finalCurso", "numeroUsuarios",
            "grupoHorarioId"
     FROM "CURSOS_CAMPAIGN" WHERE "_id" = $1`,
    [cursoId]
  );
  const curso = cursoRow.rows[0];
  if (!curso) return { eventos: 0, bookings: 0, alumnos: 0, estadoReaplicado: 0, estadoSinMatch: 0 };

  const est = (await query<any>(
    `SELECT DISTINCT a."_id" AS acaid, a."numeroId", a."primerNombre", a."primerApellido", a."celular", a."plataforma"
     FROM "PEOPLE" p
     JOIN "ACADEMICA" a ON a."peopleId" = p."_id"
     WHERE p."tipoUsuario" = 'BENEFICIARIO'
       AND p."campaign" = $1 AND p."tipoCurso" = $2 AND p."horarioCurso" = $3 AND p."salon" IS NOT DISTINCT FROM $4
       AND ${esAprobadoSql('p."aprobacion"')}
       AND COALESCE(p."contrato",'') NOT LIKE 'PRB-%'`,
    [curso.campaign, curso.tipoCurso, curso.horarioCurso, curso.salon]
  )).rows;

  const snap = (await query<any>(
    `SELECT b."idEstudiante" AS acaid, (b."fechaEvento")::date AS fecha,
            b."asistio", b."asistencia", b."participacion", b."noAprobo", b."cancelo", b."calificacion", b."comentarios"
     FROM "ACADEMICA_BOOKINGS" b
     JOIN "CALENDARIO" c ON (c."_id" = b."eventoId" OR c."_id" = b."idEvento")
     WHERE c."cursoCampaignId" = $1
       AND ${bookingConRegistroSql('b')}`,
    [cursoId]
  )).rows;

  // El cierre de la sesión (lo que hace el guía con «Registrar Sesión», o un cierre
  // de Coordinación) vive en el EVENTO. Se guarda por instante del evento y se
  // repone abajo: sin esto, regenerar devolvía a «Procesos sin gestión» sesiones ya
  // cerradas (pasó el 4-dic-2026 con 1.838 sesiones de 76 cursos).
  const cierres = (await query<any>(
    `SELECT c."dia", c."sesionCerrada", c."fechaCierreSesion", c."motivoCierre", c."timeout", c."notasadvisor"
       FROM "CALENDARIO" c
      WHERE c."cursoCampaignId" = $1
        AND (c."sesionCerrada" IS TRUE OR c."timeout" IS NOT NULL OR COALESCE(c."notasadvisor",'') <> '')`,
    [cursoId]
  )).rows;

  // 1) Borrar bookings del curso
  await query(
    `DELETE FROM "ACADEMICA_BOOKINGS" b USING "CALENDARIO" c
     WHERE (c."_id" = b."eventoId" OR c."_id" = b."idEvento") AND c."cursoCampaignId" = $1`,
    [cursoId]
  );

  // 2) Regenerar eventos (el motor por defecto descuenta festivos + suspensiones)
  const eventos = await regenerarEventos(curso);

  // 2b) Reponer el cierre de las sesiones que siguen en la misma fecha y hora.
  if (cierres.length) {
    await query(
      `UPDATE "CALENDARIO" c
          SET "sesionCerrada" = v.cerrada, "fechaCierreSesion" = v.fcierre, "motivoCierre" = v.motivo,
              "timeout" = v.tout, "notasadvisor" = v.notas
         FROM (SELECT unnest($2::timestamptz[]) AS dia, unnest($3::boolean[]) AS cerrada,
                      unnest($4::timestamptz[]) AS fcierre, unnest($5::text[]) AS motivo,
                      unnest($6::text[]) AS tout, unnest($7::text[]) AS notas) v
        WHERE c."cursoCampaignId" = $1 AND c."dia" = v.dia`,
      [cursoId, cierres.map((x: any) => x.dia), cierres.map((x: any) => x.sesionCerrada === true),
       cierres.map((x: any) => x.fechaCierreSesion), cierres.map((x: any) => x.motivoCierre),
       cierres.map((x: any) => x.timeout), cierres.map((x: any) => x.notasadvisor)]
    );
  }

  // 3) Regenerar bookings por alumno
  let bookings = 0;
  for (const s of est) {
    bookings += await generarBookingsBeneficiario(s.acaid, {
      campaign: curso.campaign, tipoCurso: curso.tipoCurso, horarioCurso: curso.horarioCurso, salon: curso.salon,
      numeroId: s.numeroId, primerNombre: s.primerNombre, primerApellido: s.primerApellido,
      celular: s.celular, plataforma: s.plataforma,
    });
  }

  // 4) Re-aplicar el estado preservado (por estudiante + fecha), en un solo UPDATE
  //    con arrays paralelos: antes era una consulta por registro guardado.
  let estadoReaplicado = 0, estadoSinMatch = 0;
  if (snap.length) {
    const set = STATE_COLS.map((c, i) => `"${c}" = v.c${i}`).join(', ');
    const cols = STATE_COLS.map((c, i) =>
      `unnest($${i + 4}::${c === 'calificacion' ? 'int' : c === 'comentarios' ? 'text' : 'boolean'}[]) AS c${i}`);
    const r = await query(
      `UPDATE "ACADEMICA_BOOKINGS" b SET ${set}, "_updatedDate" = NOW()
       FROM "CALENDARIO" c,
            (SELECT unnest($2::text[]) AS acaid, unnest($3::date[]) AS fecha, ${cols.join(', ')}) v
       WHERE (c."_id" = b."eventoId" OR c."_id" = b."idEvento") AND c."cursoCampaignId" = $1
         AND b."idEstudiante" = v.acaid AND (b."fechaEvento")::date = v.fecha`,
      [cursoId, snap.map((s: any) => s.acaid), snap.map((s: any) => s.fecha),
       ...STATE_COLS.map((c) => snap.map((s: any) => s[c]))]
    );
    estadoReaplicado = r.rowCount ?? 0;
    estadoSinMatch = Math.max(0, snap.length - estadoReaplicado);
  }

  return { eventos, bookings, alumnos: est.length, estadoReaplicado, estadoSinMatch };
}

export interface RecolocarResult {
  borradas: number;      // clases futuras que ahora caen en un día sin clase
  creadas: number;       // clases nuevas (al final del curso) para conservar el total
  conRegistro: number;   // clases que debían borrarse pero ya tienen registro: se dejan
  bookings: number;
  alumnos: number;
}

/**
 * Recoloca el calendario de UN curso SÓLO DE HOY EN ADELANTE, por diferencia.
 *
 * Calcula las fechas que el curso debería tener (con festivos, feriados y
 * suspensiones) y las compara con los eventos que ya tiene:
 *   - un evento cuya fecha sigue siendo válida NO se toca (mismo id, mismos
 *     agendamientos, mismo cierre);
 *   - un evento futuro cuya fecha ya no es válida se borra con sus agendamientos;
 *   - una fecha válida futura sin evento se crea (y se agenda a los alumnos).
 * Nada anterior a hoy cambia. A diferencia de `regenerarCursoPreservandoEstado`, que
 * borra y recrea el curso entero: el 4-dic-2026, declarar el receso de fin de año
 * con esa función reabrió los cierres y perdió datos de meses ya dictados.
 *
 * La validez es por fecha Y hora: si el horario cambia de hora el mismo día
 * (19:00 → 19:15), la clase se recrea a la hora nueva. Y a las clases futuras que
 * se quedan se les actualizan los datos que vienen del curso (título con el salón,
 * horario, curso, cupos, enlace de grupo), también en sus agendamientos. El guía y
 * su Zoom sólo cambian donde la clase tenía al guía ANTERIOR (`guiaAnterior`): una
 * sesión a la que se le puso un reemplazo a mano lo conserva.
 */
export async function recolocarCursoDesdeHoy(
  cursoId: string,
  opts: { guiaAnterior?: string | null } = {},
): Promise<RecolocarResult> {
  const vacio = { borradas: 0, creadas: 0, conRegistro: 0, bookings: 0, alumnos: 0 };
  const curso = (await query<any>(
    `SELECT "_id","campaign","tipoCurso","salon","guia","horarioCurso",
            "inicioCurso"::text AS "inicioCurso", "finalCurso"::text AS "finalCurso", "numeroUsuarios",
            "grupoHorarioId"
       FROM "CURSOS_CAMPAIGN" WHERE "_id" = $1`, [cursoId])).rows[0];
  if (!curso) return vacio;
  // IMPULSA tiene su propio calendario (sesiones L-M-V + entrenamientos y
  // evaluaciones en fechas fijas): recolocarlo con el horario semanal los borraría.
  if (String(curso.tipoCurso || '').toUpperCase() === 'IMPULSA') {
    throw new ValidationError('IMPULSA no se recoloca desde aquí: su calendario se materializa en Académico › Crear IMPULSA.');
  }
  const parsed = parseHorario(curso.horarioCurso);
  const inicio = String(curso.inicioCurso || '').slice(0, 10);
  const fin = String(curso.finalCurso || '').slice(0, 10);
  if (!parsed || !inicio || !fin) return vacio;

  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: PLATAFORMA_TZ }).format(new Date());
  const validas = new Set(calcularFechasCurso({
    inicio, fin, dias: parsed.dias,
    noHayClase: await diasSinClaseCurso(cursoId),
    max: MAX_EVENTOS_POR_CURSO,
    hasta: await cierreDelCurso(cursoId),
  }));

  const horaCurso = parsed.hora.length === 4 ? `0${parsed.hora}` : parsed.hora; // "9:00"→"09:00"
  const existentes = (await query<{ _id: string; fecha: string; hora: string; registro: boolean }>(
    `SELECT c."_id", ((c."dia" AT TIME ZONE '${PLATAFORMA_TZ}')::date)::text AS fecha,
            to_char(c."dia" AT TIME ZONE '${PLATAFORMA_TZ}', 'HH24:MI') AS hora,
            EXISTS (SELECT 1 FROM "ACADEMICA_BOOKINGS" b
                     WHERE (b."eventoId" = c."_id" OR b."idEvento" = c."_id") AND ${bookingConRegistroSql('b')}) AS registro
       FROM "CALENDARIO" c
      -- Sólo las sesiones regulares que crea el generador: una Recuperación, un taller
      -- o una nivelación enganchada al curso no son del horario y no se tocan.
      WHERE c."cursoCampaignId" = $1 AND c."dia" >= NOW() AND UPPER(COALESCE(c."tipo",'SESSION')) = 'SESSION'`, [cursoId])).rows;

  const fuera = existentes.filter(e => e.fecha >= hoy && (!validas.has(e.fecha) || e.hora !== horaCurso));
  const aBorrar = fuera.filter(e => !e.registro).map(e => e._id);
  const borrar = new Set(aBorrar);
  // Una clase con registro que quedó fuera se conserva, y su fecha cuenta como
  // ocupada para no dejar dos clases el mismo día.
  const fechasExistentes = new Set(existentes.filter(e => !borrar.has(e._id)).map(e => e.fecha));
  const aCrear = Array.from(validas).filter(f => f >= hoy && !fechasExistentes.has(f)).sort();
  // Una fecha de hoy que ya pasó a otra hora no está en `existentes` (dia < NOW()):
  // no se recrea, porque ya existe en el calendario.
  const hoyYaExiste = (await query<{ n: number }>(
    `SELECT COUNT(*)::int n FROM "CALENDARIO" WHERE "cursoCampaignId" = $1
        AND ((("dia" AT TIME ZONE '${PLATAFORMA_TZ}')::date)::text) = $2 AND "dia" < NOW()
        AND UPPER(COALESCE("tipo",'SESSION')) = 'SESSION'`, [cursoId, hoy])).rows[0].n > 0;
  const crear = hoyYaExiste ? aCrear.filter(f => f !== hoy) : aCrear;

  if (aBorrar.length) {
    await query(`DELETE FROM "ACADEMICA_BOOKINGS" WHERE "eventoId" = ANY($1) OR "idEvento" = ANY($1)`, [aBorrar]);
    await query(`DELETE FROM "CALENDARIO" WHERE "_id" = ANY($1)`, [aBorrar]);
  }

  // Las clases futuras que se quedan toman los datos actuales del curso.
  const quedan = existentes.filter(e => !borrar.has(e._id) && e.fecha >= hoy);
  if (quedan.length) {
    const salon = (curso.salon || '').trim();
    const titulo = [curso.campaign, curso.tipoCurso, salon].filter(Boolean).join(' - ');
    const grupo = (curso.grupoHorarioId || '').trim() || null;
    await query(
      `UPDATE "CALENDARIO" c
          SET "titulo" = $2, "tituloONivel" = $2, "nombreEvento" = $3, "nivel" = $4,
              "limiteUsuarios" = $5, "eventoCompartidoId" = v.grupo::uuid, "_updatedDate" = NOW()
         FROM unnest($1::text[], $6::text[]) AS v(id, grupo)
        WHERE c."_id" = v.id`,
      [quedan.map(e => e._id), titulo, curso.horarioCurso, curso.tipoCurso, Number(curso.numeroUsuarios) || 0,
       quedan.map(e => (grupo ? eventoCompartidoIdDeGrupo(grupo, `${e.fecha} ${e.hora}`) : null))]);

    const guiaNueva = (curso.guia || '').trim();
    if (opts.guiaAnterior !== undefined && (opts.guiaAnterior || '').trim() !== guiaNueva) {
      const zoom = guiaNueva
        ? ((await query<{ zoom: string | null }>(`SELECT "zoom" FROM "GUIAS" WHERE "_id" = $1`, [guiaNueva])).rows[0]?.zoom || '').trim() || null
        : null;
      await query(
        `UPDATE "CALENDARIO" SET "advisor" = $2, "linkZoom" = $3, "_updatedDate" = NOW()
          WHERE "_id" = ANY($1) AND COALESCE("advisor",'') = $4`,
        [quedan.map(e => e._id), guiaNueva, zoom, (opts.guiaAnterior || '').trim()]);
    }
    // Los agendamientos copian del evento (respeta el guía de reemplazo puesto a mano).
    await query(
      `UPDATE "ACADEMICA_BOOKINGS" b
          SET "advisor" = COALESCE(c."advisor", ''), "linkZoom" = c."linkZoom",
              "tituloONivel" = c."tituloONivel", "nombreEvento" = c."nombreEvento"
         FROM "CALENDARIO" c
        WHERE c."_id" = ANY($1) AND (b."eventoId" = c."_id" OR b."idEvento" = c."_id")`,
      [quedan.map(e => e._id)]);
  }

  if (crear.length) await insertarEventosCurso(curso, crear);           // también re-mapea las lecciones
  else if (aBorrar.length) { try { await mapearLeccionesSalon(cursoId); } catch { /* best-effort */ } }

  // Agendar a los alumnos en las clases futuras que les falten (el pasado no se
  // toca). Idempotente: sólo crea lo que falta — también cubre a alumnos que
  // llegaron con el curso al cambiarle horario o salón.
  let bookings = 0, alumnos = 0;
  {
    const est = (await query<any>(
      `SELECT DISTINCT a."_id" AS acaid, a."numeroId", a."primerNombre", a."primerApellido", a."celular", a."plataforma"
         FROM "PEOPLE" p JOIN "ACADEMICA" a ON a."peopleId" = p."_id"
        WHERE p."tipoUsuario" = 'BENEFICIARIO'
          AND p."campaign" = $1 AND p."tipoCurso" = $2 AND p."horarioCurso" = $3 AND p."salon" IS NOT DISTINCT FROM $4
          AND ${esAprobadoSql('p."aprobacion"')}
          AND COALESCE(p."contrato",'') NOT LIKE 'PRB-%'`,
      [curso.campaign, curso.tipoCurso, curso.horarioCurso, curso.salon])).rows;
    alumnos = est.length;
    for (const s of est) {
      bookings += await generarBookingsBeneficiario(s.acaid, {
        campaign: curso.campaign, tipoCurso: curso.tipoCurso, horarioCurso: curso.horarioCurso, salon: curso.salon,
        numeroId: s.numeroId, primerNombre: s.primerNombre, primerApellido: s.primerApellido,
        celular: s.celular, plataforma: s.plataforma,
      }, { soloFuturos: true });
    }
  }
  return { borradas: aBorrar.length, creadas: crear.length, conRegistro: fuera.length - aBorrar.length, bookings, alumnos };
}

export interface BeneficiarioParaBookings {
  campaign?: string | null;
  tipoCurso?: string | null;
  horarioCurso?: string | null;
  /** Salón del alumno: obligatorio de hecho cuando el horario lo comparten varios salones. */
  salon?: string | null;
  numeroId?: string | null;
  primerNombre?: string | null;
  primerApellido?: string | null;
  celular?: string | null;
  plataforma?: string | null;
}

/**
 * Genera los bookings de un beneficiario en TODOS los eventos de su curso.
 *
 * Se invoca en la APROBACIÓN del contrato. Resuelve el curso (campaign + tipoCurso
 * + horarioCurso → cursoCampaignId), trae todos los eventos de CALENDARIO de ese
 * curso e inserta un ACADEMICA_BOOKINGS por evento usando el `academicId`
 * (ACADEMICA._id) como idEstudiante/studentId, subiendo `CALENDARIO.inscritos`.
 *
 * Idempotente: no inserta si el beneficiario ya tiene booking en ese evento.
 * Best-effort desde el caller (no debe romper la aprobación).
 *
 * @returns cantidad de bookings creados.
 */
export interface OpcionesBookings {
  /** Sólo sesiones que aún no han ocurrido. Crear las pasadas dejaría al alumno
   *  marcado AUSENTE en clases donde nunca estuvo inscrito. */
  soloFuturos?: boolean;
  /** Quién lo generó, para el registro del agendamiento. */
  agendadoPor?: string;
}

export async function generarBookingsBeneficiario(
  academicId: string,
  persona: BeneficiarioParaBookings,
  opts: OpcionesBookings = {}
): Promise<number> {
  if (!academicId) return 0;
  if (!persona.campaign || !persona.tipoCurso || !persona.horarioCurso) return 0;

  // Resolver el curso (cursoCampaignId)
  const cr = await resolverCurso<{ _id: string }>({ query }, {
    campaign: persona.campaign, tipoCurso: persona.tipoCurso, horarioCurso: persona.horarioCurso, salon: persona.salon,
  }, { columnas: '"_id"' });
  const cursoId = cr?._id;
  if (!cursoId) return 0;

  // Eventos del curso
  const ev = await query(
    `SELECT "_id","advisor","dia","hora","tipo","evento","nivel","step",
            "tituloONivel","nombreEvento","titulo","linkZoom"
     FROM "CALENDARIO" WHERE "cursoCampaignId"=$1
       ${opts.soloFuturos ? 'AND "dia" >= NOW()' : ''}`,
    [cursoId]
  );
  if (ev.rows.length === 0) return 0;

  // Dedupe: eventos donde el beneficiario YA tiene booking
  const existing = await query(
    `SELECT "eventoId","idEvento" FROM "ACADEMICA_BOOKINGS"
     WHERE ("idEstudiante"=$1 OR "studentId"=$1)`,
    [academicId]
  );
  const yaTiene = new Set<string>();
  for (const r of existing.rows) {
    if (r.eventoId) yaTiene.add(r.eventoId);
    if (r.idEvento) yaTiene.add(r.idEvento);
  }

  // Un INSERT multi-fila para TODAS las clases que le faltan, y un solo UPDATE
  // para sus contadores. Antes iba de a una: dos viajes a la BD por clase y por
  // alumno — un curso de 88 clases con 10 alumnos hacía 1.760 idas y vueltas, y
  // regenerarlo tardaba más de un minuto. Con esto son dos.
  const pendientes = ev.rows.filter((e: any) => !yaTiene.has(e._id));
  if (pendientes.length === 0) return 0;

  let creados = 0;
  await transaction(async (client) => {
    const filas: any[][] = [];
    let columnas: string[] = [];
    for (const e of pendientes) {
      const bookingData: Record<string, any> = {
        _id: ids.booking(),
        eventoId: e._id,
        idEvento: e._id,
        studentId: academicId,
        idEstudiante: academicId,
        primerNombre: persona.primerNombre || null,
        primerApellido: persona.primerApellido || null,
        numeroId: persona.numeroId || null,
        celular: persona.celular || null,
        plataforma: persona.plataforma || null,
        nivel: e.nivel || e.tituloONivel || null,
        step: e.step || e.nombreEvento || null,
        advisor: e.advisor || '', // ACADEMICA_BOOKINGS.advisor es NOT NULL ('' = sin guía)
        fecha: e.dia,
        fechaEvento: e.dia,
        hora: e.hora || null,
        tipo: e.tipo || e.evento || null,
        tipoEvento: e.tipo || e.evento || null,
        linkZoom: e.linkZoom || null,
        nombreEvento: e.nombreEvento || e.titulo || null,
        tituloONivel: e.tituloONivel || null,
        asistio: false,
        asistencia: false,
        participacion: false,
        noAprobo: false,
        cancelo: false,
        agendadoPor: opts.agendadoPor || 'Sistema (aprobación contrato)',
        fechaAgendamiento: new Date().toISOString(),
        origen: 'POSTGRES',
      };
      if (!columnas.length) columnas = Object.keys(bookingData);
      filas.push(columnas.map((c) => bookingData[c]));
    }

    const params: any[] = [];
    const values = filas.map((f) => {
      const base = params.length;
      params.push(...f);
      return `(${f.map((_, i) => `$${base + i + 1}`).join(', ')}, NOW(), NOW())`;
    });
    await client.query(
      `INSERT INTO "ACADEMICA_BOOKINGS" (${columnas.map((c) => `"${c}"`).join(', ')}, "_createdDate", "_updatedDate")
       VALUES ${values.join(', ')}`,
      params
    );
    // +1 por clase: el alumno entra una sola vez en cada una, así que basta un
    // UPDATE sobre el conjunto.
    await client.query(
      `UPDATE "CALENDARIO" SET "inscritos" = COALESCE("inscritos",0) + 1, "_updatedDate" = NOW()
        WHERE "_id" = ANY($1::text[])`,
      [pendientes.map((e: any) => e._id)]
    );
    creados = filas.length;
  });
  return creados;
}

/** Identidad de curso de un alumno: lo que lo ata a una fila de CURSOS_CAMPAIGN. */
export interface IdentidadCurso {
  campaign: string;
  tipoCurso: string;
  horarioCurso: string;
  salon?: string | null;
}

/**
 * Mueve a los alumnos de un curso cuando al CURSO le cambian el horario, el salón
 * o el tipo.
 *
 * El curso es el grupo: si el salón de las 19:00 pasa a las 19:15, sus alumnos van
 * con él — no se quedan apuntando a una hora que ya no existe. Sin esto, tras editar
 * el curso los alumnos conservaban la terna vieja en su ficha, la regeneración no
 * encontraba a nadie (busca campaña+curso+horario contra PEOPLE) y el salón quedaba
 * con sus eventos y CERO agendamientos. Pasó con DANSHI · Salón 01 el 18-ago.
 *
 * Qué NO toca, a propósito:
 *   · módulo y lección — es el mismo curso, el alumno conserva su avance;
 *   · las marcas de cupo — el asiento sigue siendo de esta misma fila de curso, así
 *     que el conteo (que va por campaña+curso+horario) lo sigue solo;
 *   · a nadie que no fuera de este curso: sólo mueve a quien tenga EXACTAMENTE la
 *     terna vieja.
 *
 * Deja constancia en `ACADEMICA.cambioAcademicoHistory`, para que la ficha del alumno
 * explique por qué cambió sin que nadie la tocara.
 *
 * Devuelve cuántos alumnos se movieron.
 */
export async function arrastrarAlumnosDelCurso(
  antes: IdentidadCurso,
  despues: IdentidadCurso,
  actor?: { email?: string | null; nombre?: string | null },
): Promise<number> {
  const igual = antes.campaign === despues.campaign
    && antes.tipoCurso === despues.tipoCurso
    && antes.horarioCurso === despues.horarioCurso
    && (antes.salon || '') === (despues.salon || '');
  if (igual) return 0;
  if (!antes.campaign || !antes.tipoCurso || !antes.horarioCurso) return 0;

  const alumnos = (await query<{ _id: string; numeroId: string | null }>(
    `SELECT "_id","numeroId" FROM "PEOPLE"
      WHERE "tipoUsuario"='BENEFICIARIO'
        AND "campaign"=$1 AND "tipoCurso"=$2 AND "horarioCurso"=$3 AND "salon" IS NOT DISTINCT FROM $4`,
    [antes.campaign, antes.tipoCurso, antes.horarioCurso, antes.salon || null]
  )).rows;
  if (!alumnos.length) return 0;

  const ids = alumnos.map(a => a._id);
  const numeros = alumnos.map(a => a.numeroId).filter(Boolean) as string[];

  await transaction(async (client) => {
    await client.query(
      `UPDATE "PEOPLE" SET "campaign"=$2, "tipoCurso"=$3, "horarioCurso"=$4, "salon"=$5, "_updatedDate"=NOW()
        WHERE "_id" = ANY($1::text[])`,
      [ids, despues.campaign, despues.tipoCurso, despues.horarioCurso, despues.salon || null]);

    if (numeros.length) {
      await client.query(
        `UPDATE "ACADEMICA" SET "campaign"=$2, "salon"=$3, "_updatedDate"=NOW()
          WHERE "numeroId" = ANY($1::text[])`,
        [numeros, despues.campaign, despues.salon || null]);

      const entrada = {
        fecha: new Date().toISOString(),
        motivo: 'El curso cambió de horario/salón y sus alumnos se movieron con él',
        origen: { campaign: antes.campaign, tipoCurso: antes.tipoCurso, horarioCurso: antes.horarioCurso, salon: antes.salon || null },
        destino: { campaign: despues.campaign, tipoCurso: despues.tipoCurso, horarioCurso: despues.horarioCurso, salon: despues.salon || null },
        realizadoPor: actor?.email || 'sistema',
        realizadoPorNombre: actor?.nombre || null,
        automatico: true,
      };
      await client.query(
        `UPDATE "ACADEMICA"
            SET "cambioAcademicoHistory" =
                  COALESCE("cambioAcademicoHistory", '[]'::jsonb) || $2::jsonb,
                "_updatedDate" = NOW()
          WHERE "numeroId" = ANY($1::text[])`,
        [numeros, JSON.stringify([entrada])]).catch(() => null); // columna opcional
    }
  });

  return alumnos.length;
}

/**
 * Cambia el guía de un curso SIN regenerarlo — para los cursos ya ajustados
 * (cierre/ampliación), que no se pueden editar en Gestión. Sólo toca lo que no
 * ha ocurrido: las clases FUTURAS que tenían al guía anterior pasan al nuevo y a
 * su sala de Zoom (un reemplazo puesto a mano en una clase se respeta) y los
 * agendamientos de esas clases copian el cambio. No recalcula fechas, final ni
 * lecciones, así que el ajuste queda intacto.
 */
export async function cambiarGuiaDelCurso(
  cursoId: string, guiaNueva: string | null,
): Promise<{ eventos: number }> {
  const curso = (await query<{ guia: string | null }>(`SELECT "guia" FROM "CURSOS_CAMPAIGN" WHERE "_id" = $1`, [cursoId])).rows[0];
  if (!curso) return { eventos: 0 };
  const anterior = (curso.guia || '').trim();
  const nueva = (guiaNueva || '').trim();
  await query(`UPDATE "CURSOS_CAMPAIGN" SET "guia" = $2, "_updatedDate" = NOW() WHERE "_id" = $1`, [cursoId, nueva || null]);
  const zoom = nueva
    ? ((await query<{ zoom: string | null }>(`SELECT "zoom" FROM "GUIAS" WHERE "_id" = $1`, [nueva])).rows[0]?.zoom || '').trim() || null
    : null;
  const ev = await query<{ _id: string }>(
    `UPDATE "CALENDARIO" SET "advisor" = $2, "linkZoom" = $3, "_updatedDate" = NOW()
      WHERE "cursoCampaignId" = $1 AND "dia" >= NOW()
        AND UPPER(COALESCE("tipo",'SESSION')) = 'SESSION' AND COALESCE("advisor",'') = $4
      RETURNING "_id"`,
    [cursoId, nueva, zoom, anterior]);
  const ids = ev.rows.map(r => r._id);
  if (ids.length) {
    await query(
      `UPDATE "ACADEMICA_BOOKINGS" b SET "advisor" = COALESCE(c."advisor", ''), "linkZoom" = c."linkZoom"
         FROM "CALENDARIO" c
        WHERE c."_id" = ANY($1) AND (b."eventoId" = c."_id" OR b."idEvento" = c."_id")`, [ids]);
  }
  return { eventos: ids.length };
}
