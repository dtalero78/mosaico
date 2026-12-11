/**
 * PagosTitulares Service
 *
 * Business rules for PAGOS_TITULARES:
 * - Saldo is computed server-side and clamped to 0. El descuento es una
 *   REBAJA SOBRE LA CUOTA (se le perdona parte de lo que debía pagar, pero la
 *   cuota queda saldada igual), así que lo que se aplica contra el saldo es
 *   `valorPagado + descuento` — la misma suma que usa syncFinancieroSaldo.
 * - On create, idPeople MUST exist in PEOPLE; numeroId, plataforma and
 *   gestorRecaudo are auto-inherited from the titular when not provided.
 * - Validation flips `validado` to true and stamps fechaValidacion + validadoPor.
 *   Validated payments cannot be deleted.
 */

import 'server-only';
import { PagosTitularesRepository, type PagoTitular } from '@/repositories/pagos-titulares.repository';
import { PeopleRepository } from '@/repositories/people.repository';
import { ids } from '@/lib/id-generator';
import { query, queryOne, queryMany, enTransaccion } from '@/lib/postgres';
import { registrarEdicion, registrarEliminacion, type ActorPago } from '@/services/pagos-bitacora.service';
import { MOTIVO_ELIMINACION_MIN } from '@/lib/pagos-bitacora';
import { asignarPagos, simularPago } from '@/lib/cuotas-pagos';
import { fechaBaseContrato, resolveRealizadoPor } from '@/lib/cambio-contado';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { FACTURA_ADMIN, esFacturaAdmin } from '@/lib/factura-admin';
import { spacesClient, SPACES_BUCKET, SPACES_CDN } from '@/lib/spaces';
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { computePlataformaScope, getSessionPlataforma, buildPlataformaWhereSql, type PlataformaScope } from '@/lib/recaudos-scope';

const API2PDF_KEY = process.env.API2PDF_KEY || '9450b12a-4c5f-4e8e-a605-2b61fe4807f2';

const UPDATABLE_FIELDS = [
  'gestorRecaudo',
  'plataforma',
  'pagoTercero',
  'idTercero',
  'fechaPago',
  'fechaVencimiento',
  'fechaReporte',
  'plan',
  'vlrTotalProg',
  'numCuota',
  'cuotasTotal',
  'valorCuota',
  'valorPagado',
  'saldo',
  'descuento',
  'inscripcion',
  'medioPago',
  'numeroReferencia',
  'banco',
  'cambioContado',
  'nota',
  // 'realizadopor' NO es editable a mano: es derivado (se recalcula en update()).
  'realizadopor',
  'numeroFactura',
  'documentosAdjuntos',
  'tipoCartera',
  'valorAplicado',
  'vlrpenalidad',
  'penalidad',
];

// Valores canónicos del tipo de cartera (mayo 2026).
// Nota: registros previos pueden tener 'juridico' o 'castigada' (whitelist legacy);
// se aceptan en lectura para no romper datos históricos, pero las escrituras nuevas
// deben usar uno de los 4 valores canónicos vigentes.
const TIPO_CARTERA_VALIDOS = ['normal', 'prejuridico', 'ultimopago', 'penalidad'] as const;
const TIPO_CARTERA_LEGACY  = ['juridico', 'castigada'] as const;
const TIPO_CARTERA_VALIDOS_READ = [...TIPO_CARTERA_VALIDOS, ...TIPO_CARTERA_LEGACY] as const;

function toNum(v: any): number {
  if (v === null || v === undefined || v === '') return 0;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function escapeHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Lo que este pago aplica contra el saldo del contrato.
 *
 * El descuento SUMA: es una rebaja sobre la cuota, no menos abono. Si la cuota
 * es 115.000 y se descuentan 25.000, el titular paga 90.000 y el saldo baja los
 * 115.000 completos. Es la misma fórmula de syncFinancieroSaldo, y por eso el
 * `saldo` guardado en la fila coincide con el Saldo a la Fecha del contrato.
 */
function computeValorAplicar(valorPagado: any, descuento: any): number {
  const v = toNum(valorPagado) + toNum(descuento);
  return v < 0 ? 0 : Number(v.toFixed(2));
}

/**
 * ¿El pago nuevo es un abono? (regla de src/lib/cuotas-pagos.ts): no completa
 * solo su cuota, o la cuota ya tenía abonos. Se calcula con TODOS los pagos
 * registrados (validados o no). Best-effort: sin plan en FINANCIEROS no se puede
 * saber y queda en false.
 */
async function esPagoAbono(
  idPeople: string, contrato: string | undefined, numCuota: number, valorPagado: number, descuento: number,
): Promise<boolean> {
  if (!contrato || numCuota <= 0) return false;
  const fin = await queryOne<any>(
    `SELECT "valorCuota","numeroCuotas","pagoInscripcion" FROM "FINANCIEROS" WHERE "contrato" = $1 LIMIT 1`, [contrato]);
  const valorCuota = toNum(fin?.valorCuota);
  if (!fin || valorCuota <= 0) return false;
  const pagos = await queryMany<any>(
    `SELECT "_id","numCuota","fechaPago","_createdDate","valorPagado","descuento","inscripcion"
       FROM "PAGOS_TITULARES" WHERE "idPeople" = $1 AND "penalidadPlanId" IS NULL`, [idPeople]);
  const asig = asignarPagos({
    inscripcion: toNum(fin.pagoInscripcion), valorCuota,
    numeroCuotas: parseInt(String(fin.numeroCuotas ?? 0), 10) || 0, pagos,
  });
  return simularPago(asig, numCuota, valorPagado, descuento).esAbono;
}

/**
 * Sincroniza FINANCIEROS.saldo con la suma de pagos VALIDADOS del titular.
 * Opción 2: sólo los pagos con validado=true cuentan.
 *
 * Best-effort: cualquier error se loggea pero NO se propaga al caller.
 * FINANCIEROS.saldo se guarda como texto (VARCHAR(100) legacy Wix).
 */
export async function syncFinancieroSaldo(idPeople: string): Promise<void> {
  try {
    // 1) Resolver contrato del titular
    const person = await PeopleRepository.findById(idPeople);
    if (!person || !(person as any).contrato) return;
    const contrato = (person as any).contrato as string;

    // 2) Sumar pagos VALIDADOS del titular y contar cuotas pagadas (>0).
    //    - Sum: sólo valorPagado + descuento. La columna `inscripcion` ya está
    //      en valorPagado para cuota #0 (mismo valor) — sumarla doblaría.
    //    - Count cuotasPagadas: validados con numCuota > 0
    //      (la cuota #0 = inscripción NO cuenta como cuota pagada).
    const sumRow = await queryOne<{ total: string; cuotas_pagadas: string }>(
      `SELECT
         COALESCE(SUM(COALESCE("valorPagado", 0) + COALESCE("descuento", 0)), 0)::text AS total,
         COALESCE(SUM(CASE WHEN COALESCE("numCuota", 0) > 0 THEN 1 ELSE 0 END), 0)::text AS cuotas_pagadas
       FROM "PAGOS_TITULARES"
       WHERE "idPeople" = $1 AND "validado" = true AND "penalidadPlanId" IS NULL`,
      [idPeople]
    );
    const totalValidado = parseFloat(sumRow?.total ?? '0') || 0;
    const cuotasPagadas = parseInt(sumRow?.cuotas_pagadas ?? '0', 10) || 0;

    // 3) Leer totalPlan del FINANCIEROS (texto legacy, hay que parsear)
    const finRow = await queryOne<any>(
      `SELECT "totalPlan","valorCuota","numeroCuotas","pagoInscripcion" FROM "FINANCIEROS" WHERE "contrato" = $1 LIMIT 1`,
      [contrato]
    );
    if (!finRow) return;
    const totalPlan = toNum(finRow.totalPlan);

    // Cuotas COMPLETAS con los pagos validados (src/lib/cuotas-pagos.ts): dos
    // abonos a la misma cuota cuentan una vez y una cuota a medias no cuenta.
    const validados = await queryMany<any>(
      `SELECT "_id","numCuota","fechaPago","_createdDate","valorPagado","descuento","inscripcion","validado"
         FROM "PAGOS_TITULARES" WHERE "idPeople" = $1 AND "validado" = true AND "penalidadPlanId" IS NULL`, [idPeople]);
    const cuotasCompletas = asignarPagos({
      inscripcion: toNum(finRow.pagoInscripcion),
      valorCuota: toNum(finRow.valorCuota),
      numeroCuotas: parseInt(String(finRow.numeroCuotas ?? 0), 10) || 0,
      pagos: validados,
    }).cuotasCompletas;

    // 4) Calcular nuevo saldo (sin negativos)
    // Penalidad COMPLETADA: el 70% restante se condonó, el contrato queda en 0.
    const cerrada = await queryOne<any>(
      `SELECT 1 FROM "PENALIDADES" WHERE "idPeople" = $1 AND "estado" = 'COMPLETADA' LIMIT 1`, [idPeople]);
    const nuevoSaldo = cerrada ? 0 : Math.max(0, totalPlan - totalValidado);

    // 5) Update saldo (entero, sin decimales — el frontend parsea con
    //    parseCurrency() que asume punto = separador de miles; ".00" daría
    //    valores 100x más grandes en la tarjeta del resumen). Y cuotasPagadas.
    await query(
      `UPDATE "FINANCIEROS"
       SET "saldo" = $1,
           "cuotasPagadas" = $2,
           "_updatedDate" = NOW()
       WHERE "contrato" = $3`,
      [String(Math.round(nuevoSaldo)), toNum(finRow.valorCuota) > 0 ? cuotasCompletas : cuotasPagadas, contrato]
    );
  } catch (err: any) {
    console.warn(`[pagos-titulares] syncFinancieroSaldo falló para ${idPeople}:`, err?.message || err);
  }
}

export const pagosTitularesService = {
  async listByPerson(idPeople: string): Promise<PagoTitular[]> {
    if (!idPeople) throw new ValidationError('idPeople requerido');
    return PagosTitularesRepository.findByIdPeople(idPeople);
  },

  /**
   * Lista de titulares ASIGNADOS para la pantalla
   * `/dashboard/recaudos/asignacion` ("Usuarios Asignados").
   *
   * Filtro role-based (server-side, no se puede burlar desde el cliente):
   *  - SUPER_ADMIN / ADMIN  → todos los titulares (gestorRecaudo opcional).
   *  - RECAUDOS_JEFE        → titulares con gestor asignado a CUALQUIER
   *                            user con rol RECAUDOS_JEFE o RECAUDOS_ASESOR.
   *  - RECAUDOS_ASESOR        → SÓLO los titulares con gestor = su _id.
   *                            Ignora cualquier `gestorRecaudo` enviado.
   *  - Otros roles          → lanza ForbiddenError.
   *
   * `gestorRecaudo` opcional (sólo se honra para JEFE/admin para
   * limitar a un gestor específico dentro del set permitido).
   */
  async listAsignaciones(
    session: { role: string; id?: string | null; email?: string | null },
    opts: {
      search?: string | null;
      estadoCartera?: typeof TIPO_CARTERA_VALIDOS_READ[number] | null;
      gestorRecaudo?: string | null;
      fechaDesde?: string | null;
      fechaHasta?: string | null;
      page?: number;
      pageSize?: number;
    },
  ) {
    const role = (session.role || '').toString();
    const isAdmin = role === 'SUPER_ADMIN' || role === 'ADMIN' || role === 'admin';
    // ADMIN_JEFE trae todos los permisos de Recaudos: opera como jefe, con el mismo
    // alcance por plataforma (no es admin total).
    const isJefe  = role === 'RECAUDOS_JEFE' || role === 'ADMIN_JEFE' || role === 'ADMIN_DIRECTOR';
    const isAsist = role === 'RECAUDOS_ASESOR';

    if (!isAdmin && !isJefe && !isAsist) {
      throw new ValidationError('Rol no autorizado para ver asignaciones');
    }

    let gestorIn: string[] = [];

    if (isAsist) {
      // Resolver _id del asistente desde su email (siempre filtra a sí mismo)
      if (!session.email) throw new ValidationError('Sesión sin email');
      const found = await queryOne<{ _id: string }>(
        `SELECT "_id" FROM "USUARIOS_ROLES" WHERE LOWER("email") = LOWER($1) LIMIT 1`,
        [session.email]
      );
      if (!found?._id) {
        // No tiene fila en USUARIOS_ROLES → no puede tener titulares asignados
        return { titulares: [], total: 0, page: 1, pageSize: opts.pageSize ?? 50 };
      }
      gestorIn = [found._id];
    } else if (isJefe) {
      // RECAUDOS_JEFE ve todos los gestores con rol RECAUDOS_JEFE o RECAUDOS_ASESOR
      // PERO restringidos al scope de plataforma del propio jefe.
      const jefePlataforma = await getSessionPlataforma(session.email);
      const jefeScope = computePlataformaScope(role, jefePlataforma);
      const scopeSql = buildPlataformaWhereSql(jefeScope, '"plataforma"', 1);
      const rows = await query(
        `SELECT "_id" FROM "USUARIOS_ROLES"
         WHERE "rol" IN ('RECAUDOS_JEFE', 'RECAUDOS_ASESOR') AND "activo" = true${scopeSql.sql}`,
        scopeSql.params,
      );
      gestorIn = rows.rows.map((r: any) => r._id);
      // Si filtra por un gestor específico, validar que esté dentro del set
      if (opts.gestorRecaudo) {
        if (!gestorIn.includes(opts.gestorRecaudo)) {
          throw new ValidationError('Gestor no autorizado');
        }
        gestorIn = [opts.gestorRecaudo];
      }
    } else {
      // SUPER_ADMIN / ADMIN: sin restricción, opcional filtrar por gestor
      if (opts.gestorRecaudo) gestorIn = [opts.gestorRecaudo];
      else gestorIn = []; // sin restricción
    }

    const pageSize = Math.min(Math.max(1, opts.pageSize ?? 50), 500);
    const page = Math.max(1, opts.page ?? 1);
    const offset = (page - 1) * pageSize;

    // Scope de plataforma para titulares: jefes ven solo titulares de su scope;
    // asistentes ya están limitados por gestorRecaudoIn; admin ve todo.
    let plataformaScope: PlataformaScope | null = null;
    if (isJefe) {
      const jefePlataforma = await getSessionPlataforma(session.email);
      plataformaScope = computePlataformaScope(role, jefePlataforma);
    }

    const { rows, total } = await PagosTitularesRepository.findTitularesAsignados({
      gestorRecaudoIn: gestorIn,
      search: opts.search ?? null,
      estadoCartera: opts.estadoCartera ?? null,
      fechaDesde: opts.fechaDesde ?? null,
      fechaHasta: opts.fechaHasta ?? null,
      plataformaScope,
      limit: pageSize,
      offset,
    });
    return { titulares: rows, total, page, pageSize };
  },

  /**
   * Lista paginada para el Centro de Validación de Pagos
   * (con JOIN PEOPLE, excluye cuota #0).
   *
   * Aplica scope de plataforma del usuario logueado (RECAUDOS_JEFE) sobre
   * `PEOPLE.plataforma` del titular. SUPER_ADMIN/ADMIN bypassean.
   */
  async listMediosPago(): Promise<string[]> {
    return PagosTitularesRepository.findDistinctMediosPago();
  },

  async listForGestion(
    session: { role: string; email?: string | null },
    opts: {
      estado?: 'validado' | 'pendiente';
      cuotaTipo?: 'regular' | 'inscripcion';
      vista?: 'verificacion' | 'facturacion';
      fechaDesde?: string | null;
      fechaHasta?: string | null;
      search?: string | null;
      gestorRecaudo?: string | null;
      medioPago?: string | null;
      plataforma?: string | null;
      filial?: string | null;
      page?: number;
      pageSize?: number;
    },
  ) {
    const pageSize = Math.min(Math.max(1, opts.pageSize ?? 50), 500);
    const page = Math.max(1, opts.page ?? 1);
    const offset = (page - 1) * pageSize;

    const role = (session.role || '').toString();
    const isAdmin = role === 'SUPER_ADMIN' || role === 'ADMIN' || role === 'admin';
    let plataformaScope: PlataformaScope | null = null;
    if (!isAdmin) {
      const callerPlataforma = await getSessionPlataforma(session.email);
      plataformaScope = computePlataformaScope(role, callerPlataforma);
    }

    const { rows, total } = await PagosTitularesRepository.findAllWithTitular({
      estado: opts.estado,
      cuotaTipo: opts.cuotaTipo ?? 'regular',
      vista: opts.vista ?? 'verificacion',
      fechaDesde: opts.fechaDesde ?? null,
      fechaHasta: opts.fechaHasta ?? null,
      search: opts.search ?? null,
      gestorRecaudo: opts.gestorRecaudo ?? null,
      medioPago: opts.medioPago ?? null,
      plataforma: opts.plataforma ?? null,
      filial: opts.filial ?? null,
      plataformaScope,
      limit: pageSize,
      offset,
    });
    return { pagos: rows, total, page, pageSize };
  },

  async getById(id: string): Promise<PagoTitular> {
    const row = await PagosTitularesRepository.findById(id);
    if (!row) throw new NotFoundError('PAGOS_TITULARES', id);
    return row;
  },

  async create(input: Partial<PagoTitular>, createdBy: string, opts: { viaPenalidad?: boolean } = {}): Promise<PagoTitular> {
    if (!input.idPeople) throw new ValidationError('idPeople es requerido');

    const titular = await PeopleRepository.findById(input.idPeople);
    if (!titular) throw new NotFoundError('PEOPLE', input.idPeople);

    // Con una penalidad ACTIVA el contrato está en "Cierre a cuotas": sólo se paga por
    // Pago Especial › Última Penalidad (que llama a este método con viaPenalidad).
    if (!opts.viaPenalidad) {
      const activa = await queryOne<any>(
        `SELECT 1 FROM "PENALIDADES" WHERE "idPeople" = $1 AND "estado" = 'ACTIVA' LIMIT 1`, [input.idPeople]);
      if (activa) {
        throw new ValidationError('Este contrato tiene una penalidad activa (Cierre a cuotas): los pagos se registran por Pago Especial › Última Penalidad');
      }
    }

    // Fuera de la penalidad (que no lleva cuota), todo pago dice a qué cuota se
    // aplica: sin número quedaba fuera de las cuotas pagadas y de la mora.
    if (!opts.viaPenalidad && (input.numCuota === undefined || input.numCuota === null || String(input.numCuota) === '')) {
      throw new ValidationError('Indica el número de cuota del pago');
    }
    if (input.numCuota !== undefined && input.numCuota !== null && Number(input.numCuota) < 0) {
      throw new ValidationError('numCuota debe ser >= 0');
    }

    // Validar plan (Tipo Plan): 'Contado' | 'Credito' | 'Colaborador' | null
    if (input.plan !== undefined && input.plan !== null && input.plan !== '') {
      const VALID_PLAN = ['Contado', 'Credito', 'Colaborador'];
      if (!VALID_PLAN.includes(String(input.plan).trim())) {
        throw new ValidationError(`plan debe ser uno de: ${VALID_PLAN.join(', ')}`);
      }
    }

    // Saldo del pago = "Saldo después de pago" en el wizard
    // (= Saldo a la Fecha actual − (Valor a Pagar + Descuento)).
    // Saldo a la Fecha lo obtenemos de FINANCIEROS.saldo (mantenido al día
    // por syncFinancieroSaldo). Para cuota#0 no aplica — esa fila se inserta
    // directamente en /api/postgres/contracts y /api/admin/migrar-contrato
    // con su propia lógica; este path es para cuotas posteriores.
    const valorAplicar = computeValorAplicar(input.valorPagado, input.descuento);

    let saldoAFecha = 0;
    const titularContrato = (titular as any).contrato as string | undefined;
    if (titularContrato) {
      const finRow = await queryOne<{ saldo: string | null }>(
        `SELECT "saldo" FROM "FINANCIEROS" WHERE "contrato" = $1 LIMIT 1`,
        [titularContrato]
      );
      saldoAFecha = toNum(finRow?.saldo);
    }
    const saldo = Math.max(0, saldoAFecha - valorAplicar);

    // Si el wizard no manda fechaReporte (clientes viejos), default hoy
    // local del server (la diferencia con la TZ del cliente es de ±1 día,
    // pero el cliente normalmente la manda explícita igual a su hoy local).
    const fechaReporteDefault = new Date().toISOString().slice(0, 10);

    // Cambio Contado: marca el pago como el cambio de plan a contado y registra
    // QUIÉN lo gestionó. La atribución la decide el SERVIDOR comparando la fecha del
    // pago con la de CREACIÓN del contrato (30 días → Comercial, después →
    // Recaudos); lo que mande el cliente en `realizadopor` se ignora.
    const esCambioContado = input.cambioContado === true;
    // La nota es OBLIGATORIA con Cambio Contado: se exige acá además del formulario,
    // para que ningún cliente pueda saltarse el motivo.
    const nota = typeof input.nota === 'string' ? input.nota.trim() : '';
    if (esCambioContado && !nota) {
      throw new ValidationError('La nota es obligatoria cuando el pago se marca como Cambio Contado');
    }
    const fechaPagoFinal = input.fechaPago ?? new Date().toISOString().slice(0, 10);
    const realizadopor = esCambioContado
      ? resolveRealizadoPor(fechaBaseContrato(titular as any), fechaPagoFinal)
      : null;

    // Dos recibos: el pago se respalda con DOS comprobantes (recibo 1 y 2 en
    // documentosAdjuntos) y el valor lo digita el operador. Se exige acá también,
    // no sólo en el formulario.
    const dosRecibos = input.dosRecibos === true;
    if (dosRecibos) {
      const docs = Array.isArray(input.documentosAdjuntos) ? input.documentosAdjuntos : [];
      const tiene = (n: number) => docs.some((d: any) => Number(d?.recibo) === n && d?.url);
      if (!tiene(1) || !tiene(2)) {
        throw new ValidationError('Marcaste "El pago tiene dos recibos": adjunta el recibo 1 y el recibo 2');
      }
      if (toNum(input.valorPagado) <= 0) {
        throw new ValidationError('Con dos recibos el valor del pago se digita a mano y debe ser mayor a 0');
      }
    }

    // Abono (automático): el pago no completa solo su cuota, o la cuota ya tenía
    // abonos. Se calcula con TODOS los pagos registrados (validados o no).
    const abono = await esPagoAbono(input.idPeople, (titular as any).contrato, Number(input.numCuota) || 0,
      toNum(input.valorPagado), toNum(input.descuento));

    const data: Partial<PagoTitular> = {
      _id: ids.payment(),
      idPeople: input.idPeople,
      numeroId: input.numeroId ?? (titular as any).numeroId ?? null,
      gestorRecaudo: input.gestorRecaudo ?? (titular as any).gestorRecaudo ?? null,
      plataforma: input.plataforma ?? (titular as any).plataforma ?? null,
      pagoTercero: input.pagoTercero ?? null,
      idTercero: input.idTercero ?? null,
      fechaPago: input.fechaPago ?? new Date().toISOString().slice(0, 10),
      fechaVencimiento: input.fechaVencimiento ?? null,
      fechaReporte: input.fechaReporte ?? fechaReporteDefault,
      plan: input.plan ?? null,
      vlrTotalProg: input.vlrTotalProg ?? null,
      numCuota: input.numCuota ?? null,
      valorCuota: input.valorCuota ?? null,
      valorPagado: input.valorPagado ?? null,
      saldo,
      descuento: input.descuento ?? 0,
      inscripcion: input.inscripcion ?? null,
      medioPago: input.medioPago ?? null,
      numeroReferencia: input.numeroReferencia ?? null,
      banco: input.banco ? String(input.banco).trim().slice(0, 80) : null,
      numeroFactura: input.numeroFactura ?? null,
      documentosAdjuntos: Array.isArray(input.documentosAdjuntos) ? input.documentosAdjuntos : [],
      // Lo que este pago descuenta del saldo. Se persiste para no tener que
      // recalcularlo en cada lectura y para que un ajuste manual quede fijo.
      valorAplicado: valorAplicar,
      abono,
      dosRecibos,
      cambioContado: esCambioContado,
      realizadopor,
      nota: nota || null,
      // Si el pago es una penalidad, su valor va aparte: mezclarlo con el pago
      // haría que una multa se leyera como abono a la deuda.
      penalidad: input.penalidad ?? false,
      vlrpenalidad: input.penalidad ? (input.vlrpenalidad ?? input.valorPagado ?? null) : (input.vlrpenalidad ?? null),
      validado: false,
      createdBy,
    };

    return PagosTitularesRepository.create(data);
  },

  async update(id: string, body: Record<string, any>, actor: ActorPago): Promise<PagoTitular> {
    const existing = await PagosTitularesRepository.findById(id);
    if (!existing) throw new NotFoundError('PAGOS_TITULARES', id);

    if (existing.validado) {
      throw new ValidationError('No se puede modificar un pago ya validado');
    }

    if (body.tipoCartera !== undefined && body.tipoCartera !== null
        && !(TIPO_CARTERA_VALIDOS as readonly string[]).includes(body.tipoCartera)) {
      throw new ValidationError(`tipoCartera debe ser uno de: ${TIPO_CARTERA_VALIDOS.join(', ')}`);
    }

    // Validar plan (Tipo Plan): 'Contado' | 'Credito' | 'Colaborador' | null
    if (body.plan !== undefined && body.plan !== null && body.plan !== '') {
      const VALID_PLAN = ['Contado', 'Credito', 'Colaborador'];
      if (!VALID_PLAN.includes(String(body.plan).trim())) {
        throw new ValidationError(`plan debe ser uno de: ${VALID_PLAN.join(', ')}`);
      }
    }

    // El `saldo` de la fila es "saldo del CONTRATO después de este pago", la
    // misma semántica con la que lo escribe create. Antes update lo recalculaba
    // como "lo que falta de ESTA cuota" (cuota − pagado − desc), así que editar
    // un pago le cambiaba el significado a la columna.
    const next = { ...existing, ...body };
    const valorAplicar = computeValorAplicar(next.valorPagado, next.descuento);
    const saldoAFechaPrevio = toNum(existing.saldo) + computeValorAplicar(existing.valorPagado, existing.descuento);
    const saldo = Math.max(0, Number((saldoAFechaPrevio - valorAplicar).toFixed(2)));
    const payload: Record<string, any> = { ...body, saldo };

    // `realizadopor` es derivado de la fecha del pago: se recalcula (nunca se toma
    // del body) cuando el pago queda marcado como Cambio Contado, y se limpia si se
    // desmarca para no dejar una atribución huérfana. Con Cambio Contado la nota
    // sigue siendo obligatoria.
    if (next.cambioContado === true) {
      if (!String(next.nota ?? '').trim()) {
        throw new ValidationError('La nota es obligatoria cuando el pago se marca como Cambio Contado');
      }
      const titularDelPago = await PeopleRepository.findById(existing.idPeople);
      payload.realizadopor = titularDelPago
        ? resolveRealizadoPor(fechaBaseContrato(titularDelPago as any), next.fechaPago)
        : null;
    } else if (body.cambioContado === false) {
      payload.realizadopor = null;
    } else {
      delete payload.realizadopor;
    }

    // El cambio y su rastro van juntos: no puede quedar una edición sin registro.
    const updated = await enTransaccion(async () => {
      const u = await PagosTitularesRepository.updateFields(id, payload, UPDATABLE_FIELDS);
      if (!u) throw new ValidationError('No se pudieron aplicar los cambios');
      await registrarEdicion(existing as any, u as any, 'EDICION', actor);
      return u;
    });

    // Si se editó lo que aplica contra el saldo de un pago YA validado, el Saldo
    // a la Fecha del contrato queda desfasado hasta el próximo pago. update no
    // lo recalculaba (sólo lo hacían validar y delete), así que corregir un
    // valor mal capturado dejaba FINANCIEROS.saldo con el valor viejo.
    const tocaElSaldo = body.valorPagado !== undefined || body.descuento !== undefined;
    if (tocaElSaldo && existing.validado) {
      await syncFinancieroSaldo(existing.idPeople).catch(() => { /* best-effort */ });
    }

    return updated;
  },

  async validar(
    id: string,
    validadoPor: string,
    numeroFactura: string,
    fechaValidacion: string | null = null,
  ): Promise<PagoTitular> {
    const existing = await PagosTitularesRepository.findById(id);
    if (!existing) throw new NotFoundError('PAGOS_TITULARES', id);
    if (existing.validado) throw new ValidationError('El pago ya está validado');

    // La factura ya NO se pide aquí: validar sólo VERIFICA el pago y recalcula
    // el saldo. El número se registra después, en el paso Facturación, que es
    // donde el área de recaudos lo tiene a la mano. Si viene, se guarda igual.
    const factura = (numeroFactura || '').trim();

    const updated = await PagosTitularesRepository.validar(id, validadoPor, factura, fechaValidacion);
    if (!updated) throw new ValidationError('No se pudo validar el pago');

    // Opción 2: el pago acaba de pasar a validado=true → recalcular saldo
    await syncFinancieroSaldo(existing.idPeople);

    return updated;
  },

  /**
   * Validación MASIVA de pagos (Centro de Validación / Bancos). Valida cada id
   * (omite los ya validados o inexistentes), y recalcula el saldo UNA vez por
   * titular afectado. Devuelve conteo ok/fail + errores por id.
   */
  async validarMasivo(
    ids: string[],
    validadoPor: string,
    numeroFactura: string,
    fechaValidacion: string | null = null,
  ): Promise<{ ok: number; fail: number; errores: { id: string; error: string }[] }> {
    const factura = (numeroFactura || '').trim();
    const idPeopleSet = new Set<string>();
    const errores: { id: string; error: string }[] = [];
    let ok = 0;

    for (const id of ids) {
      try {
        const existing = await PagosTitularesRepository.findById(id);
        if (!existing) { errores.push({ id, error: 'no existe' }); continue; }
        if (existing.validado) { errores.push({ id, error: 'ya validado' }); continue; }
        const updated = await PagosTitularesRepository.validar(id, validadoPor, factura, fechaValidacion);
        if (!updated) { errores.push({ id, error: 'no se pudo validar' }); continue; }
        idPeopleSet.add(existing.idPeople);
        ok++;
      } catch (e: any) {
        errores.push({ id, error: e?.message || 'error' });
      }
    }

    // Recalcular saldo una vez por titular afectado.
    for (const idp of idPeopleSet) {
      await syncFinancieroSaldo(idp).catch(() => { /* best-effort */ });
    }

    return { ok, fail: errores.length, errores };
  },

  /**
   * Elimina un pago.
   * - Pagos pendientes: cualquier rol con `PAGOS_ELIMINAR` puede borrar.
   * - Pagos validados: sólo SUPER_ADMIN / ADMIN. Otros roles reciben error
   *   ("No se puede eliminar un pago validado"). Tras borrar un validado se
   *   recalcula `FINANCIEROS.saldo`/`cuotasPagadas` para que el monto vuelva
   *   al saldo.
   */
  /**
   * Genera el PDF del recibo de pago (MOS-####).
   * - Disponible apenas se registra el pago — NO requiere validado=true.
   *   (El recaudo necesita entregar el recibo al titular en el momento; la
   *   validación contable suele venir después por el área financiera.)
   * - Si no tiene numeroRecibo se le asigna uno atómicamente.
   * - Si ya tiene, se reutiliza (idempotente: vuelve a generar el mismo PDF).
   * - HTML inline + API2PDF.
   *
   * Devuelve `{ pdfUrl, numeroRecibo }`.
   */
  async generarRecibo(id: string): Promise<{ pdfUrl: string; numeroRecibo: string }> {
    const pago = await PagosTitularesRepository.findById(id);
    if (!pago) throw new NotFoundError('PAGOS_TITULARES', id);

    const titular = await PeopleRepository.findById(pago.idPeople);
    if (!titular) throw new NotFoundError('PEOPLE', pago.idPeople);

    const numeroRecibo = await PagosTitularesRepository.assignNumeroRecibo(id);

    const t: any = titular;
    const nombreCompleto = [t.primerNombre, t.segundoNombre, t.primerApellido, t.segundoApellido]
      .filter(Boolean).join(' ').trim();

    const fmtMoney = (v: any): string => {
      const n = typeof v === 'number' ? v : parseFloat(String(v ?? 0).replace(/[^0-9.\-]/g, ''));
      if (!Number.isFinite(n)) return '$ 0';
      return '$ ' + new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(n);
    };
    const fmtDate = (d: any): string => {
      if (!d) return '—';
      try { return new Date(d).toLocaleDateString('es-CO', { timeZone: 'UTC' }); } catch { return '—'; }
    };

    const fechaRecibo  = fmtDate(pago.fechaValidacion || pago.fechaPago);
    const valorPagado  = fmtMoney(pago.valorPagado);
    const medioPago    = (pago.medioPago || '—').toString();
    const numCuotaText = pago.numCuota != null ? String(pago.numCuota) : '—';
    const periodo      = fmtDate(pago.fechaVencimiento);
    const recibeConforme = (pago.validadoPor || '—').toString();
    const baseUrl = process.env.NEXTAUTH_URL || 'https://mosaicosorobanplataforma.com';
    const logoUrl = `${baseUrl}/logo.png`;

    const htmlContent = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<title>Recibo ${numeroRecibo}</title>
<style>
  @page { margin: 0; size: A4; }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #1a1a1a; margin: 0; padding: 0; }
  .page { width: 210mm; min-height: 297mm; padding: 0; }
  .header { background: #4f46e5; color: #fff; padding: 28px 40px; display: flex; align-items: center; justify-content: space-between; }
  .header .logo { background: #fff; padding: 12px 16px; border-radius: 6px; display: inline-block; }
  .header .logo img { height: 48px; display: block; }
  .header h1 { font-size: 28pt; margin: 0; letter-spacing: 2px; font-weight: 700; }
  .meta { padding: 36px 60px 12px 60px; text-align: right; font-size: 13pt; }
  .meta .row { margin: 10px 0; }
  .meta .label { color: #555; margin-right: 10px; }
  .meta .value { display: inline-block; min-width: 180px; border-bottom: 1px solid #999; padding: 2px 8px; font-weight: 600; }
  .body { padding: 24px 60px 40px 60px; font-size: 13pt; }
  .field { margin: 22px 0; display: flex; align-items: baseline; gap: 12px; }
  .field .label { white-space: nowrap; color: #333; }
  .field .value { flex: 1; border-bottom: 1px solid #999; padding: 2px 8px; font-weight: 600; min-height: 20px; }
  .field.half { display: inline-flex; width: 48%; }
  .row2 { display: flex; gap: 24px; }
  .row2 > .field { flex: 1; }
  .footer { padding: 80px 60px 40px 60px; text-align: center; }
  .footer .line { width: 320px; margin: 0 auto 8px auto; border-top: 1px solid #333; }
  .footer .caption { font-size: 11pt; color: #444; font-weight: 600; letter-spacing: 0.5px; }
</style>
</head>
<body>
  <div class="page">
    <div class="header">
      <span class="logo"><img src="${logoUrl}" alt="MOSAICO"/></span>
      <h1>RECIBO DE PAGO</h1>
    </div>

    <div class="meta">
      <div class="row"><span class="label">Fecha</span><span class="value">${fechaRecibo}</span></div>
      <div class="row"><span class="label">Recibo N°</span><span class="value">${numeroRecibo}</span></div>
    </div>

    <div class="body">
      <div class="field">
        <span class="label">Recibí de</span>
        <span class="value">${escapeHtml(nombreCompleto || '—')}</span>
      </div>

      <div class="row2">
        <div class="field">
          <span class="label">La suma de</span>
          <span class="value">${valorPagado}</span>
        </div>
        <div class="field">
          <span class="label">Forma de pago</span>
          <span class="value">${escapeHtml(medioPago)}</span>
        </div>
      </div>

      <div class="field">
        <span class="label">Cuota No.</span>
        <span class="value">${escapeHtml(numCuotaText)}</span>
      </div>

      <div class="field">
        <span class="label">Periodo</span>
        <span class="value">${periodo}</span>
      </div>

      <div class="field">
        <span class="label">Recibe conforme</span>
        <span class="value">${escapeHtml(recibeConforme)}</span>
      </div>
    </div>

    <div class="footer">
      <div class="line"></div>
      <div class="caption">Departamento de Recaudos · MOSAICO</div>
    </div>
  </div>
</body>
</html>`;

    const pdfRes = await fetch('https://v2018.api2pdf.com/chrome/html', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': API2PDF_KEY },
      body: JSON.stringify({
        html: htmlContent,
        fileName: `Recibo_${numeroRecibo}.pdf`,
        inline: false,
        options: { printBackground: true },
      }),
    });
    if (!pdfRes.ok) {
      const err = await pdfRes.text();
      throw new Error(`API2PDF error ${pdfRes.status}: ${err}`);
    }
    const pdfData = await pdfRes.json();
    if (!pdfData.success || !pdfData.pdf) {
      throw new Error(`API2PDF falló: ${pdfData.error || 'Sin URL de PDF'}`);
    }
    return { pdfUrl: pdfData.pdf as string, numeroRecibo };
  },

  async remove(id: string, actor: ActorPago, motivo: string): Promise<void> {
    const existing = await PagosTitularesRepository.findById(id);
    if (!existing) throw new NotFoundError('PAGOS_TITULARES', id);

    const isAdmin = actor.rol === 'SUPER_ADMIN' || actor.rol === 'ADMIN' || actor.rol === 'admin';
    if (existing.validado && !isAdmin) {
      throw new ValidationError('No se puede eliminar un pago validado');
    }
    const razon = String(motivo || '').trim();
    if (razon.length < MOTIVO_ELIMINACION_MIN) {
      throw new ValidationError(`Escribe el motivo de la eliminación (mínimo ${MOTIVO_ELIMINACION_MIN} caracteres)`);
    }

    await enTransaccion(async () => {
      await registrarEliminacion(existing as any, razon, actor);
      await PagosTitularesRepository.deleteById(id);
    });

    // Si el pago borrado estaba validado, hay que recalcular saldo del titular
    if (existing.validado) {
      await syncFinancieroSaldo(existing.idPeople);
    }
  },

  /**
   * Cambia el `tipoCartera` del titular (anclado en la fila cuota#0 de
   * PAGOS_TITULARES). Pide motivo obligatorio; el cambio se registra en
   * `tipoCarteraHistory` (JSONB array) con snapshot before/after, actor
   * y timestamp — inmutable, sólo append.
   *
   * Si no existe cuota#0 (caso raro — contratos viejos sin migrar) se
   * lanza ValidationError indicando que primero hay que registrar el
   * contrato vía Crear/Migrar Contrato.
   */
  async cambiarTipoCartera(
    idPeople: string,
    input: { nuevoTipo: string; motivo: string },
    actor: { email: string; nombre?: string | null },
  ): Promise<{ tipoCarteraAnterior: string | null; tipoCarteraNuevo: string }> {
    const nuevoTipo = String(input.nuevoTipo || '').trim().toLowerCase();
    const motivo = String(input.motivo || '').trim();

    if (!nuevoTipo || !(TIPO_CARTERA_VALIDOS as readonly string[]).includes(nuevoTipo)) {
      throw new ValidationError(`nuevoTipo debe ser uno de: ${TIPO_CARTERA_VALIDOS.join(', ')}`);
    }
    if (!motivo) {
      throw new ValidationError('El motivo es obligatorio');
    }

    // Resolver la fila cuota#0 (anchor de tipoCartera para este titular).
    const cuotaCero = await queryOne<{ _id: string; tipoCartera: string | null; tipoCarteraHistory: any }>(
      `SELECT "_id", "tipoCartera", "tipoCarteraHistory"
       FROM "PAGOS_TITULARES"
       WHERE "idPeople" = $1 AND "numCuota" = 0
       ORDER BY "_createdDate" ASC
       LIMIT 1`,
      [idPeople],
    );
    if (!cuotaCero) {
      throw new ValidationError('No se encontró la fila cuota#0 para este titular — no se puede cambiar el estado de cartera');
    }

    const previo = cuotaCero.tipoCartera ?? null;
    const historyArr: any[] = Array.isArray(cuotaCero.tipoCarteraHistory)
      ? cuotaCero.tipoCarteraHistory
      : (typeof cuotaCero.tipoCarteraHistory === 'string'
          ? (() => { try { return JSON.parse(cuotaCero.tipoCarteraHistory as any) || []; } catch { return []; } })()
          : []);

    const nuevaEntrada = {
      fecha: new Date().toISOString(),
      motivo,
      estadoAnterior: previo,
      estadoNuevo: nuevoTipo,
      realizadoPor: actor.email,
      realizadoPorNombre: actor.nombre || null,
    };
    const nuevoHistory = [...historyArr, nuevaEntrada];

    await query(
      `UPDATE "PAGOS_TITULARES"
       SET "tipoCartera" = $1,
           "tipoCarteraHistory" = $2::jsonb,
           "_updatedDate" = NOW()
       WHERE "_id" = $3`,
      [nuevoTipo, JSON.stringify(nuevoHistory), cuotaCero._id],
    );

    return { tipoCarteraAnterior: previo, tipoCarteraNuevo: nuevoTipo };
  },

  /**
   * Anexa documentos a un pago ya registrado (comprobantes, factura escaneada).
   * Se concatenan sobre los existentes para no pisar lo que otro haya subido.
   */
  async addDocumentos(id: string, docs: any[]): Promise<PagoTitular> {
    const existing = await PagosTitularesRepository.findById(id);
    if (!existing) throw new NotFoundError('PAGOS_TITULARES', id);

    const clean = (Array.isArray(docs) ? docs : [])
      .filter(d => d && typeof d.url === 'string' && d.url.trim())
      .map(d => ({
        url: String(d.url).trim(),
        nombre: d.nombre ? String(d.nombre) : null,
        tipo: d.tipo ? String(d.tipo) : null,
        fechaSubida: d.fechaSubida ? String(d.fechaSubida) : new Date().toISOString(),
      }));
    if (!clean.length) throw new ValidationError('No hay documentos válidos para adjuntar');

    const updated = await PagosTitularesRepository.appendDocumentos(id, clean);
    if (!updated) throw new ValidationError('No se pudo adjuntar la documentación');
    return updated;
  },

  /**
   * Quita un documento del pago. Se permite aunque el pago esté validado: un
   * adjunto es evidencia, no un dato financiero, y corregir un archivo mal
   * subido no debería obligar a revertir la validación. Best-effort: borra
   * también el objeto en Spaces si la url es de nuestro bucket.
   */
  async removeDocumento(id: string, url: string): Promise<PagoTitular> {
    const existing = await PagosTitularesRepository.findById(id);
    if (!existing) throw new NotFoundError('PAGOS_TITULARES', id);
    const u = (url || '').trim();
    if (!u) throw new ValidationError('url del documento requerida');

    const updated = await PagosTitularesRepository.removeDocumento(id, u);
    if (!updated) throw new ValidationError('No se pudo eliminar el documento');

    try {
      if (u.startsWith(SPACES_CDN + '/')) {
        const key = decodeURIComponent(u.slice(SPACES_CDN.length + 1));
        await spacesClient.send(new DeleteObjectCommand({ Bucket: SPACES_BUCKET, Key: key }));
      }
    } catch (err: any) {
      console.warn(`[pagos-titulares] no se pudo borrar el objeto de Spaces: ${err?.message || err}`);
    }
    return updated;
  },

  /**
   * Paso Facturación: le pone el número de factura a un pago YA verificado.
   *
   * Es el segundo tiempo del pipeline. `validar` verifica y mueve el saldo;
   * esto sólo registra la factura y saca el pago de la cola. Deliberadamente
   * NO toca el saldo: el dinero ya se aplicó al verificar, y volver a tocarlo
   * aquí lo contaría dos veces.
   */
  async facturar(
    id: string,
    numeroFactura: string,
    documento?: { url?: string; nombre?: string; tipo?: string } | null,
  ): Promise<PagoTitular> {
    const factura = (numeroFactura || '').trim();
    if (!factura) throw new ValidationError('El número de factura es obligatorio');

    const existing = await PagosTitularesRepository.findById(id);
    if (!existing) throw new NotFoundError('PAGOS_TITULARES', id);
    if (!existing.validado) throw new ValidationError('Solo se puede facturar un pago ya verificado');

    const updated = await PagosTitularesRepository.facturar(id, factura);
    if (!updated) throw new ValidationError('No se pudo registrar la factura');

    // El archivo de la factura es opcional; el cliente ya lo subió a Spaces.
    if (documento && typeof documento.url === 'string' && documento.url.trim()) {
      const withDoc = await PagosTitularesRepository.appendDocumentos(id, [{
        url: documento.url.trim(),
        nombre: documento.nombre ? String(documento.nombre) : `Factura ${factura}`,
        tipo: documento.tipo ? String(documento.tipo) : null,
        fechaSubida: new Date().toISOString(),
      }]);
      if (withDoc) return withDoc;
    }
    return updated;
  },

  /**
   * Facturación EN BLOQUE: cada pago con SU número de factura (no se comparte).
   * Pasa por `facturar`, así cada uno cumple las mismas reglas que el botón de la
   * fila; uno que falle (ya no está verificado, se borró) no detiene a los demás.
   * Repetir un número dentro del mismo lote se rechaza antes de tocar nada,
   * salvo "ADMIN" (lib/factura-admin): la factura sin número propio.
   */
  async facturarMasivo(
    items: { id: string; numeroFactura: string; documento?: { url?: string; nombre?: string; tipo?: string } | null }[],
  ): Promise<{ ok: number; fail: number; errores: { id: string; error: string }[] }> {
    // Cada pago puede traer el archivo de SU boleta/factura (opcional), igual que
    // el botón Facturar de la fila; `facturar` lo adjunta al pago.
    const limpios = items.map(i => ({
      id: String(i.id || '').trim(),
      numeroFactura: String(i.numeroFactura || '').trim(),
      documento: i.documento && typeof i.documento.url === 'string' && i.documento.url.trim() ? i.documento : null,
    }));
    if (limpios.some(i => !i.id)) throw new ValidationError('Hay un pago sin identificar en la selección.');
    if (limpios.some(i => !i.numeroFactura)) throw new ValidationError('Cada pago necesita su número de factura.');
    const vistos = new Set<string>();
    for (const i of limpios) {
      // "ADMIN" es la factura sin número propio: es el único valor que se repite.
      if (esFacturaAdmin(i.numeroFactura)) { i.numeroFactura = FACTURA_ADMIN; continue; }
      const k = i.numeroFactura.toUpperCase();
      if (vistos.has(k)) throw new ValidationError(`El número de factura ${i.numeroFactura} está repetido en la selección.`);
      vistos.add(k);
    }

    const errores: { id: string; error: string }[] = [];
    let ok = 0;
    for (const i of limpios) {
      try {
        // Si alguien lo facturó mientras se armaba el lote, no se le pisa el número.
        const actual = await PagosTitularesRepository.findById(i.id);
        const yaTiene = String(actual?.numeroFactura || '').trim();
        if (yaTiene) { errores.push({ id: i.id, error: `ya estaba facturado (${yaTiene})` }); continue; }
        await this.facturar(i.id, i.numeroFactura, i.documento);
        ok++;
      } catch (e: any) {
        errores.push({ id: i.id, error: e?.message || 'error' });
      }
    }
    return { ok, fail: errores.length, errores };
  },
};
