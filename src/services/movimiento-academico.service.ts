import 'server-only';
import { query, queryOne, queryMany } from '@/lib/postgres';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { ids } from '@/lib/id-generator';
import { EVALUACION_STEP } from './repetir-clase.service';
import { esModuloEvaluacion } from '@/lib/evaluacion';

/**
 * Movimiento Académico (MOSAICO) — cambia el Módulo/Lección del alumno DENTRO de su curso.
 *
 * Opera sobre los bookings del alumno, que ya están mapeados a su lección vía
 * `sesionModulo`/`sesionLeccion`/`leccionOrden` (secuencia del salón, con evaluaciones
 * y refuerzos incluidos):
 *   - HACIA ADELANTE (destino > actual): las lecciones y evaluaciones ANTERIORES al
 *     destino que no estén aprobadas se APRUEBAN (asistio/asistencia=true, noAprobo=false)
 *     y se marcan `movimientoAcademico=true` (nota "Movimiento Académico"). La asistencia
 *     ya marcada de verdad NO se toca.
 *   - HACIA ATRÁS (destino < actual): las lecciones/evaluaciones DESDE el destino en
 *     adelante que estén aprobadas se DES-APRUEBAN (se pierden). Se guarda un snapshot
 *     del estado anterior en la auditoría (cambioStepHistory) para poder revertir.
 *   - La lección destino queda como la nueva posición (pendiente).
 *
 * Alumnos en el puente WELCOME (sin curso real) quedan BLOQUEADOS.
 */

const stripAccents = (s: any) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');
const norm = (s: any) => stripAccents(s).toLowerCase().replace(/\s+/g, ' ').trim();
const isAprobada = (b: any) => (b.asistio === true || b.asistencia === true) && b.noAprobo !== true && b.cancelo !== true;
const EVAL_NORM = norm(EVALUACION_STEP);

interface Aca { _id: string; numeroId: string | null; curso: string | null; nivel: string | null; step: string | null; }
interface Bk {
  bid: string; sm: string | null; sl: string | null; lo: number | null;
  sm2: string | null; sl2: string | null;
  asistio: boolean | null; asistencia: boolean | null; noAprobo: boolean | null; cancelo: boolean | null;
  movimientoAcademico: boolean | null;
  dia: string | null;
}

/** Lección dada por vista en un ajuste sin sesión donde marcarla (LECCIONES_AJUSTE). */
interface LecAjuste { _id: string; modulo: string; leccion: string; orden: number | null }

async function cargar(academicaId: string): Promise<{ aca: Aca; bookings: Bk[]; ajustes: LecAjuste[] }> {
  const aca = await queryOne<Aca>(
    `SELECT "_id","numeroId","curso","nivel","step" FROM "ACADEMICA" WHERE "_id"=$1`, [academicaId]
  );
  if (!aca) throw new NotFoundError('Student', academicaId);
  const bookings = await queryMany<Bk>(
    `SELECT b."_id" AS "bid", c."sesionModulo" AS "sm", c."sesionLeccion" AS "sl", c."leccionOrden" AS "lo",
            c."sesionModulo2" AS "sm2", c."sesionLeccion2" AS "sl2",
            b."asistio", b."asistencia", b."noAprobo", b."cancelo", b."movimientoAcademico", c."dia"::text AS "dia"
     FROM "ACADEMICA_BOOKINGS" b
     JOIN "CALENDARIO" c ON (c."_id" = b."eventoId" OR c."_id" = b."idEvento")
     WHERE (b."idEstudiante"=$1 OR b."studentId"=$1) AND c."sesionLeccion" IS NOT NULL`,
    [academicaId]
  );
  const ajustes = await queryMany<LecAjuste>(
    `SELECT "_id","modulo","leccion","orden" FROM "LECCIONES_AJUSTE" WHERE "academicaId"=$1`, [academicaId]
  );
  return { aca, bookings, ajustes };
}

/** Calcula el plan (sin escribir). */
function planificar(aca: Aca, bookings: Bk[], targetModulo: string, targetLeccion: string, ajustes: LecAjuste[] = []) {
  const bloqueadoWelcome = !aca.curso || aca.curso === 'WELCOME';

  const conOrden = bookings.filter(b => b.lo != null);

  // Una clase de dos horas cubre DOS lecciones y no se puede partir por la mitad:
  // hasta dónde llegó el alumno con ella es la posición de la SEGUNDA. Por eso todo
  // se compara contra `ultimo` y no contra `lo` — si no, mover al alumno a la 2.ª
  // lección de una clase la daría por vista sin haberse dictado.
  const ultimo = (b: Bk) => (b.lo as number) + (b.sl2 ? 1 : 0);
  const ordenDe = (mod: string | null, lec: string | null): number | null => {
    const pos: number[] = [];
    for (const b of conOrden) {
      if (norm(b.sm) === norm(mod) && norm(b.sl) === norm(lec)) pos.push(b.lo as number);
      if (b.sl2 && norm(b.sm2) === norm(mod) && norm(b.sl2) === norm(lec)) pos.push((b.lo as number) + 1);
    }
    return pos.length ? Math.min(...pos) : null;
  };

  const targetOrder = ordenDe(targetModulo, targetLeccion);
  let currentOrder = ordenDe(aca.nivel, aca.step);
  if (currentOrder == null) {
    // Fallback: la posición actual = 1 + el mayor orden aprobado (o 1 si no hay).
    const aprobadosOrd = conOrden.filter(isAprobada).map(ultimo);
    currentOrder = aprobadosOrd.length ? Math.max(...aprobadosOrd) + 1 : 1;
  }

  const direction: 'adelante' | 'atras' | 'igual' =
    targetOrder == null ? 'igual'
    : targetOrder > currentOrder ? 'adelante'
    : targetOrder < currentOrder ? 'atras' : 'igual';

  // Regla del usuario (dic-2026):
  //  - ADELANTE 24→27 (aunque la 24 aún no se dicte): la 24, 25 y 26 quedan con
  //    asistencia; la 27, el destino, no. Las anteriores a la 24 no se tocan.
  //    Donde hay una sesión YA dictada se marca su agendamiento. Donde la sesión
  //    aún no ocurre no se toca el agendamiento —al saltar el calendario esa
  //    sesión pasa a ser la 27, 28…— y la lección se registra en LECCIONES_AJUSTE.
  //  - ATRÁS 28→25: de la 25 a la 28 quedan sin asistencia (agendamientos
  //    des-aprobados y lecciones de ajuste borradas).
  //  - Las evaluaciones del tramo siguen la misma regla que las lecciones.
  let aAprobar: Bk[] = [], aDesaprobar: Bk[] = [];
  const aRegistrar: Array<{ modulo: string; leccion: string; orden: number }> = [];
  let aBorrarAjuste: LecAjuste[] = [];
  if (targetOrder != null) {
    const ahora = Date.now();
    const pasada = (b: Bk) => !b.dia || new Date(b.dia).getTime() <= ahora;
    if (direction === 'adelante') {
      const desde = currentOrder as number;
      aAprobar = conOrden.filter(b => pasada(b) && ultimo(b) >= desde && ultimo(b) < targetOrder && !isAprobada(b));
      // Posiciones del tramo cubiertas por una sesión ya dictada (marcada aquí o antes).
      const cubiertas = new Set<number>();
      for (const b of conOrden) {
        if (!pasada(b) || ultimo(b) >= targetOrder) continue;
        for (let k = b.lo as number; k <= ultimo(b); k++) cubiertas.add(k);
      }
      // Nombre de cada posición: lo dice cualquier agendamiento del alumno (las
      // sesiones futuras todavía llevan su lección antes del salto).
      const nombre = new Map<number, { modulo: string; leccion: string }>();
      for (const b of conOrden) {
        if (b.sm && b.sl && !nombre.has(b.lo as number)) nombre.set(b.lo as number, { modulo: b.sm, leccion: b.sl });
        if (b.sm2 && b.sl2 && !nombre.has((b.lo as number) + 1)) nombre.set((b.lo as number) + 1, { modulo: b.sm2, leccion: b.sl2 });
      }
      const yaRegistradas = new Set(ajustes.map(a => `${norm(a.modulo)}||${norm(a.leccion)}`));
      for (let k = desde; k < targetOrder; k++) {
        if (cubiertas.has(k)) continue;
        const n = nombre.get(k);
        if (!n || yaRegistradas.has(`${norm(n.modulo)}||${norm(n.leccion)}`)) continue;
        aRegistrar.push({ ...n, orden: k });
      }
    } else if (direction === 'atras') {
      aDesaprobar = conOrden.filter(b => ultimo(b) >= targetOrder && isAprobada(b));
      aBorrarAjuste = ajustes.filter(a => a.orden != null && a.orden >= targetOrder);
    }
  }
  // Evaluación = la declarada en NIVELES (su módulo lo es) o la sintética legacy.
  const esEval = (b: Bk) =>
    esModuloEvaluacion(b.sm) || norm(b.sl) === EVAL_NORM ||
    (!!b.sl2 && (esModuloEvaluacion(b.sm2) || norm(b.sl2) === EVAL_NORM));

  const esEvalNombre = (m: string, l: string) => esModuloEvaluacion(m) || norm(l) === EVAL_NORM;
  return {
    bloqueadoWelcome, targetOrder, currentOrder, direction,
    aprobar: aAprobar.length + aRegistrar.length,
    aprobarEval: aAprobar.filter(esEval).length + aRegistrar.filter(r => esEvalNombre(r.modulo, r.leccion)).length,
    perder: aDesaprobar.length + aBorrarAjuste.length,
    perderEval: aDesaprobar.filter(esEval).length + aBorrarAjuste.filter(r => esEvalNombre(r.modulo, r.leccion)).length,
    _aAprobar: aAprobar, _aDesaprobar: aDesaprobar, _aRegistrar: aRegistrar, _aBorrarAjuste: aBorrarAjuste,
  };
}

/** Vista previa del impacto (para la confirmación del modal). */
export async function previewMovimiento(academicaId: string, targetModulo: string, targetLeccion: string) {
  const { aca, bookings, ajustes } = await cargar(academicaId);
  const p = planificar(aca, bookings, targetModulo, targetLeccion, ajustes);
  return {
    bloqueadoWelcome: p.bloqueadoWelcome,
    actual: { campaign: null as string | null, curso: aca.curso, modulo: aca.nivel, leccion: aca.step, orden: p.currentOrder },
    destino: { modulo: targetModulo, leccion: targetLeccion, orden: p.targetOrder },
    direccion: p.direction,
    encontrado: p.targetOrder != null,
    aprobar: p.aprobar, aprobarEval: p.aprobarEval,
    perder: p.perder, perderEval: p.perderEval,
  };
}

/** Ejecuta el movimiento. */
export async function ejecutarMovimiento(
  academicaId: string, targetModulo: string, targetLeccion: string,
  actor: { email?: string | null; nombre?: string | null }, motivo?: string,
  // `soloAdelante`: el Ajuste masivo nunca retrocede a nadie. La dirección se
  // vuelve a calcular aquí, en el mismo momento de escribir, así que la vista
  // previa vieja no puede colar un retroceso.
  opts: { soloAdelante?: boolean; origen?: string } = {}
) {
  const { aca, bookings, ajustes } = await cargar(academicaId);
  if (!aca.curso || aca.curso === 'WELCOME') {
    throw new ValidationError('El alumno está en el puente WELCOME; promuévelo a su curso real antes de moverlo.');
  }
  const p = planificar(aca, bookings, targetModulo, targetLeccion, ajustes);
  if (p.targetOrder == null) {
    throw new ValidationError(`La lección "${targetModulo} · ${targetLeccion}" no está en la secuencia del alumno.`);
  }
  if (p.direction === 'igual') {
    throw new ValidationError('El destino es la misma posición actual; no hay cambio que aplicar.');
  }
  if (p.direction === 'atras' && !String(motivo || '').trim()) {
    throw new ValidationError('Para retroceder lecciones el motivo es obligatorio.');
  }
  if (opts.soloAdelante && p.direction !== 'adelante') {
    throw new ValidationError('El alumno ya va más adelante que la lección elegida; no se retrocede.');
  }
  const etiqueta = opts.origen || 'Movimiento Académico';

  // Snapshot del estado anterior de los bookings afectados (para revertir).
  const afectados = [...p._aAprobar, ...p._aDesaprobar];
  const snapshot = afectados.map(b => ({
    bid: b.bid, modulo: b.sm, leccion: b.sl, orden: b.lo,
    asistio: b.asistio, asistencia: b.asistencia, noAprobo: b.noAprobo, movimientoAcademico: b.movimientoAcademico,
  }));
  const leccionesAjuste = {
    registradas: p._aRegistrar.map(r => ({ modulo: r.modulo, leccion: r.leccion, orden: r.orden })),
    borradas: p._aBorrarAjuste.map(r => ({ modulo: r.modulo, leccion: r.leccion, orden: r.orden })),
  };

  // ADELANTE: aprobar (solo los que no estaban aprobados) con marca de movimiento.
  if (p._aAprobar.length) {
    const ids = p._aAprobar.map(b => b.bid);
    await query(
      `UPDATE "ACADEMICA_BOOKINGS"
          SET "asistio"=true, "asistencia"=true, "noAprobo"=false, "movimientoAcademico"=true, "_updatedDate"=NOW()
        WHERE "_id" = ANY($1)`, [ids]
    );
  }
  // ATRÁS: des-aprobar (se pierden).
  if (p._aDesaprobar.length) {
    const ids = p._aDesaprobar.map(b => b.bid);
    await query(
      `UPDATE "ACADEMICA_BOOKINGS"
          SET "asistio"=false, "asistencia"=false, "noAprobo"=false, "movimientoAcademico"=false, "_updatedDate"=NOW()
        WHERE "_id" = ANY($1)`, [ids]
    );
  }

  // Lecciones saltadas sin sesión donde marcarlas → LECCIONES_AJUSTE.
  for (const r of p._aRegistrar) {
    await query(
      `INSERT INTO "LECCIONES_AJUSTE" ("_id","academicaId","modulo","leccion","orden","origen","motivo","realizadoPor")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT ("academicaId","modulo","leccion") DO NOTHING`,
      [ids.comment(), academicaId, r.modulo, r.leccion, r.orden, etiqueta, motivo || null, actor?.email || null]
    );
  }
  // ATRÁS: las lecciones de ajuste desde el destino en adelante se pierden.
  if (p._aBorrarAjuste.length) {
    await query(`DELETE FROM "LECCIONES_AJUSTE" WHERE "_id" = ANY($1)`, [p._aBorrarAjuste.map(a => a._id)]);
  }

  // Nueva posición del alumno.
  const histEntry = JSON.stringify([{
    fecha: new Date().toISOString(),
    tipo: 'MOVIMIENTO_ACADEMICO',
    ...(opts.origen ? { origen: opts.origen } : {}),
    de: `${aca.nivel} · ${aca.step}`,
    a: `${targetModulo} · ${targetLeccion}`,
    direccion: p.direction,
    aprobadas: p.aprobar, evaluacionesAprobadas: p.aprobarEval,
    perdidas: p.perder, evaluacionesPerdidas: p.perderEval,
    motivo: motivo || '',
    realizadoPor: actor?.email || 'system',
    realizadoPorNombre: actor?.nombre || null,
    snapshot,
    leccionesAjuste,
  }]);
  await query(
    `UPDATE "ACADEMICA"
        SET "nivel"=$2, "step"=$3,
            "cambioStepHistory" = COALESCE("cambioStepHistory",'[]'::jsonb) || $4::jsonb,
            "_updatedDate"=NOW()
      WHERE "_id"=$1`,
    [academicaId, targetModulo, targetLeccion, histEntry]
  );
  if (aca.numeroId) {
    await query(
      `UPDATE "PEOPLE" SET "nivel"=$2, "step"=$3, "_updatedDate"=NOW() WHERE "numeroId"=$1 AND "tipoUsuario"='BENEFICIARIO'`,
      [aca.numeroId, targetModulo, targetLeccion]
    );
  }
  // Comentario en PEOPLE (traza).
  if (aca.numeroId) {
    const texto = `[${etiqueta}] ${aca.nivel} · ${aca.step} → ${targetModulo} · ${targetLeccion} (${p.direction}; +${p.aprobar} aprobadas / -${p.perder} des-aprobadas).${motivo ? ' ' + motivo : ''} Por: ${actor?.nombre || actor?.email || 'system'}`;
    // PEOPLE.comentarios es TEXT que guarda un text[] (mismo patrón de Cambio
    // Académico). Antes se escribía como jsonb: fallaba y el .catch lo tragaba, así
    // que el comentario nunca quedaba; dentro de una transacción además la abortaría.
    await query(
      `UPDATE "PEOPLE" SET "comentarios" = array_append(COALESCE("comentarios"::text[], ARRAY[]::text[]), $2)::text, "_updatedDate"=NOW()
        WHERE "numeroId"=$1 AND "tipoUsuario"='BENEFICIARIO'`,
      [aca.numeroId, JSON.stringify({ id: ids.comment(), texto, areaRemitente: 'Académico', areaDestinatario: 'General', usuario: actor?.nombre || actor?.email || 'Sistema', fecha: new Date().toISOString() })]
    );
  }

  return {
    ok: true, direccion: p.direction,
    de: `${aca.nivel} · ${aca.step}`, a: `${targetModulo} · ${targetLeccion}`,
    aprobadas: p.aprobar, evaluacionesAprobadas: p.aprobarEval,
    perdidas: p.perder, evaluacionesPerdidas: p.perderEval,
  };
}
