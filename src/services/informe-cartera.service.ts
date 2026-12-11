/**
 * Recaudos › Informes › Cumplimiento y Cartera.
 *
 * Universo: contratos aprobados o finalizados (sin PRB-). El gestor, el estado
 * de cartera y el plan son los ACTUALES, también al mirar fechas pasadas.
 */
import 'server-only';
import { queryMany } from '@/lib/postgres';
import { buildPlataformaWhereSql } from '@/lib/recaudos-scope';
import { montoDe } from '@/lib/cuotas-pagos';
import {
  antiguedadAlCorte, cumplimientoDelMes, cumplimientoDelPeriodo, cumplimientoPorCorte, estadoPlan, segmentoDe,
  type BolsaCorte,
  type Antiguedad, type Cumplimiento, type PagoCartera, type PlanContrato, type Segmento,
} from '@/lib/informe-cartera';
import { alcanceInformes, type SesionInforme } from '@/services/informes-recaudos-alcance';
import { getVigencia } from '@/services/vigencias-recaudo.service';
import { esOpcionalEn, ultimoDiaEfectivo } from '@/lib/vigencias-recaudo';
import { hoyEnChile } from '@/lib/cursos-campaign';
import { queryMany as consultar } from '@/lib/postgres';

export interface ContratoInforme {
  titularId: string;
  titular: string;
  documento: string | null;
  contrato: string;
  plataforma: string | null;
  filial: string | null;
  gestor: string | null;
  segmento: Segmento;
  /** La fecha de corte es anterior al contrato: casi siempre mal digitada. */
  corteSospechoso: boolean;
}

interface Cargado {
  info: ContratoInforme; plan: PlanContrato; pagos: PagoCartera[]; fechaContrato: string | null
  gestorId: string | null; creadoDia: string | null
}

async function cargarContratos(session: SesionInforme) {
  const { soloPropios, gestorId, scope } = await alcanceInformes(session);
  const params: any[] = [];
  let filtro = '';
  if (soloPropios) { params.push(gestorId); filtro += ` AND p."gestorRecaudo" = $${params.length}`; }
  const sc = buildPlataformaWhereSql(scope, 'p."plataforma"', params.length + 1);
  filtro += sc.sql;
  params.push(...sc.params);

  const titulares = await queryMany<any>(
    `SELECT DISTINCT ON (p."contrato") p."_id", p."contrato", p."numeroId", p."plataforma", p."filial",
            p."aprobacion", p."estado", p."fechaOnHold", p."fechaContrato", p."gestorRecaudo" AS "gestorId",
            (p."_createdDate" AT TIME ZONE 'America/Santiago')::date AS "creadoDia",
            CONCAT_WS(' ', p."primerNombre", p."primerApellido", p."segundoApellido") AS "titular",
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u."nombre", u."apellido")), ''), p."gestorRecaudo") AS "gestor"
       FROM "PEOPLE" p
       LEFT JOIN "USUARIOS_ROLES" u ON u."_id" = p."gestorRecaudo"
      WHERE p."tipoUsuario" = 'TITULAR' AND p."aprobacion" IN ('Aprobado','Aprobada','FINALIZADA')
        AND COALESCE(p."contrato",'') <> '' AND p."contrato" NOT LIKE 'PRB-%'${filtro}
      ORDER BY p."contrato", p."_createdDate" DESC`,
    params,
  );
  const contratos = titulares.map(t => t.contrato);
  if (!contratos.length) return { cargados: [] as Cargado[], sinDatos: [] as ContratoInforme[], soloPropios };

  const [planes, pagos, cartera, penalidades] = await Promise.all([
    queryMany<any>(
      `SELECT DISTINCT ON ("contrato") "contrato","fechaPago","numeroCuotas","valorCuota","pagoInscripcion","totalPlan","saldo"
         FROM "FINANCIEROS" WHERE "contrato" = ANY($1::text[]) ORDER BY "contrato", "_createdDate" DESC`,
      [contratos]),
    // Por contrato y no por fila de titular: así no se pierden pagos de una ficha duplicada.
    queryMany<any>(
      `SELECT p."contrato", pt."_id", pt."numCuota", pt."fechaPago", pt."_createdDate", pt."valorPagado",
              pt."descuento", pt."inscripcion", pt."validado"
         FROM "PAGOS_TITULARES" pt JOIN "PEOPLE" p ON p."_id" = pt."idPeople"
        WHERE p."contrato" = ANY($1::text[]) AND pt."penalidadPlanId" IS NULL`,
      [contratos]),
    queryMany<any>(
      `SELECT DISTINCT ON (p."contrato") p."contrato", pt."tipoCartera"
         FROM "PAGOS_TITULARES" pt JOIN "PEOPLE" p ON p."_id" = pt."idPeople"
        WHERE p."contrato" = ANY($1::text[]) AND pt."numCuota" = 0
        ORDER BY p."contrato", pt."_createdDate"`,
      [contratos]),
    queryMany<any>(
      `SELECT p."contrato", x."estado" FROM "PENALIDADES" x JOIN "PEOPLE" p ON p."_id" = x."idPeople"
        WHERE p."contrato" = ANY($1::text[]) AND x."estado" IN ('ACTIVA','COMPLETADA')`,
      [contratos]),
  ]);

  const planDe = new Map(planes.map(r => [r.contrato, r]));
  const carteraDe = new Map(cartera.map(r => [r.contrato, r.tipoCartera]));
  const activas = new Set(penalidades.filter(r => r.estado === 'ACTIVA').map(r => r.contrato));
  const cerradas = new Set(penalidades.filter(r => r.estado === 'COMPLETADA').map(r => r.contrato));
  const pagosDe = new Map<string, PagoCartera[]>();
  for (const p of pagos) {
    const lista = pagosDe.get(p.contrato);
    if (lista) lista.push(p); else pagosDe.set(p.contrato, [p]);
  }

  const cargados: Cargado[] = [];
  const sinDatos: ContratoInforme[] = [];
  for (const t of titulares) {
    // Penalidad completada: el resto se condonó, no hay nada que cobrar.
    if (cerradas.has(t.contrato)) continue;
    const f = planDe.get(t.contrato);
    // Saldo en cero (verificado): contrato pagado.
    if (f && montoDe(f.totalPlan) > 0 && String(f.saldo ?? '').trim() !== '' && montoDe(f.saldo) <= 0) continue;
    const plan: PlanContrato = {
      fechaPago: f?.fechaPago ? String(f.fechaPago) : null,
      numeroCuotas: f?.numeroCuotas, valorCuota: f?.valorCuota,
      pagoInscripcion: f?.pagoInscripcion, totalPlan: f?.totalPlan,
    };
    const info: ContratoInforme = {
      titularId: t._id,
      titular: String(t.titular || '').trim(),
      documento: t.numeroId,
      contrato: t.contrato,
      plataforma: t.plataforma,
      filial: t.filial,
      gestor: t.gestor || null,
      segmento: segmentoDe({
        aprobacion: t.aprobacion, estado: t.estado, tipoCartera: carteraDe.get(t.contrato),
        penalidadActiva: activas.has(t.contrato), fechaOnHold: t.fechaOnHold,
      }),
      corteSospechoso: !!plan.fechaPago && !!t.fechaContrato
        && Date.parse(plan.fechaPago) < Date.parse(String(t.fechaContrato)) - 60 * 86_400_000,
    };
    const estado = estadoPlan(plan);
    if (estado === 'sin-cuotas') continue;
    if (estado === 'sin-datos') { sinDatos.push(info); continue; }
    cargados.push({ info, plan, pagos: pagosDe.get(t.contrato) ?? [], fechaContrato: t.fechaContrato ? String(t.fechaContrato) : null,
      gestorId: t.gestorId ?? null, creadoDia: t.creadoDia ? String(t.creadoDia) : null });
  }
  return { cargados, sinDatos, soloPropios };
}

export async function informeCumplimiento(session: SesionInforme, mes: string) {
  const { cargados, sinDatos, soloPropios } = await cargarContratos(session);
  const filas: (ContratoInforme & Cumplimiento)[] = [];
  for (const c of cargados) {
    const r = cumplimientoDelMes(c.plan, c.pagos, mes);
    if (r) filas.push({ ...c.info, ...r });
  }
  return { filas, sinDatos, soloPropios };
}

/**
 * Cumplimiento de una vigencia. Cada gestor cuenta los pagos hasta su último día
 * ampliado, si lo tiene. Un contrato creado en la ventana opcional no debe su primera
 * cuota en esa vigencia.
 */
export async function informeCumplimientoVigencia(session: SesionInforme, vigenciaId: string) {
  const v = await getVigencia(vigenciaId);
  const ext = new Map(v.extensiones.map(e => [e.gestorId, e.ultimoDia]));
  const { cargados, sinDatos, soloPropios } = await cargarContratos(session);
  const filas: (ContratoInforme & Cumplimiento)[] = [];
  for (const c of cargados) {
    const r = cumplimientoDelPeriodo(c.plan, c.pagos, {
      inicio: v.primerDia, fin: v.ultimoDia,
      finPagos: c.gestorId ? ext.get(c.gestorId) : undefined,
      cuotaUnoOpcional: esOpcionalEn(v, c.creadoDia),
    });
    if (r) filas.push({ ...c.info, ...r });
  }
  return { filas, sinDatos, soloPropios };
}

export interface FilaGestor {
  gestorId: string;
  gestor: string;
  cuentas: number;
  obligatorio: BolsaCorte;
  opcional: BolsaCorte;
}

const vacia = (): BolsaCorte => ({ esperado: 0, verificado: 0, porVerificar: 0 });
const sumaBolsa = (a: BolsaCorte, b: BolsaCorte) => {
  a.esperado += b.esperado; a.verificado += b.verificado; a.porVerificar += b.porVerificar;
};

/**
 * Gestión por gestor de una vigencia: cuentas, lo que debía recaudar cada uno en el
 * corte (obligatorio y opcional) y lo cobrado hasta la fecha de consulta. Cada gestor
 * cuenta los pagos hasta su último día efectivo (el de la vigencia o su extensión).
 * Sólo contratos en cartera normal; prejurídico, penalidad, OnHold y finalizados no entran.
 */
export async function gestionPorGestor(session: SesionInforme, vigenciaId: string, hastaPedida: string | null) {
  const v = await getVigencia(vigenciaId);
  const ext = new Map(v.extensiones.map(e => [e.gestorId, e.ultimoDia]));
  const maxDia = v.extensiones.reduce((m, e) => (e.ultimoDia > m ? e.ultimoDia : m), v.ultimoDia);
  const hoy = hoyEnChile();
  // Por defecto, hoy dentro de la vigencia; una vigencia pasada se muestra completa.
  let hasta = hastaPedida && /^\d{4}-\d{2}-\d{2}$/.test(hastaPedida) ? hastaPedida : hoy;
  if (hasta < v.primerDia) hasta = v.primerDia;
  if (hasta > maxDia) hasta = maxDia;

  const { cargados, soloPropios } = await cargarContratos(session);
  const { gestorId: yo, scope } = await alcanceInformes(session);

  // Gestores en el alcance de quien consulta (todos los activos, también los sin cuentas).
  const params: any[] = [];
  let filtro = '';
  if (soloPropios) { params.push(yo); filtro += ` AND u."_id" = $${params.length}`; }
  const sc = buildPlataformaWhereSql(scope, 'u."plataforma"', params.length + 1);
  filtro += sc.sql; params.push(...sc.params);
  const gestores = await consultar<{ _id: string; nombre: string }>(
    `SELECT u."_id", COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u."nombre", u."apellido")), ''), u."email") AS "nombre"
       FROM "USUARIOS_ROLES" u WHERE u."rol" IN ('RECAUDOS_JEFE','RECAUDOS_ASESOR') AND u."activo" = true${filtro}`, params);

  // Cuentas asignadas: titulares aprobados, activos y no finalizados, por gestor.
  const p2: any[] = [];
  let f2 = '';
  if (soloPropios) { p2.push(yo); f2 += ` AND p."gestorRecaudo" = $${p2.length}`; }
  const s2 = buildPlataformaWhereSql(scope, 'p."plataforma"', p2.length + 1);
  f2 += s2.sql; p2.push(...s2.params);
  const cuentas = await consultar<{ gestorId: string; n: number }>(
    `SELECT p."gestorRecaudo" AS "gestorId", COUNT(*)::int AS "n" FROM "PEOPLE" p
      WHERE p."tipoUsuario" = 'TITULAR' AND p."gestorRecaudo" IS NOT NULL
        AND LOWER(COALESCE(p."aprobacion",'')) IN ('aprobado','aprobada')
        AND COALESCE(p."estadoInactivo", false) = false AND COALESCE(p."estado",'') <> 'FINALIZADA'
        AND COALESCE(p."contrato",'') NOT LIKE 'PRB-%'${f2} GROUP BY p."gestorRecaudo"`, p2);
  const cuentasDe = new Map(cuentas.map(c => [c.gestorId, c.n]));

  const filas = new Map<string, FilaGestor>();
  const fila = (id: string, nombre: string) => {
    let f = filas.get(id);
    if (!f) { f = { gestorId: id, gestor: nombre, cuentas: cuentasDe.get(id) ?? 0, obligatorio: vacia(), opcional: vacia() }; filas.set(id, f); }
    return f;
  };
  for (const g of gestores) fila(g._id, g.nombre);

  for (const c of cargados) {
    if (c.info.segmento !== 'Normal') continue;
    const id = c.gestorId ?? '';
    // Hasta cuándo cuenta ESTE gestor: la consulta, sin pasar de su último día.
    const tope = ultimoDiaEfectivo(v, id ? ext.get(id) : null);
    const r = cumplimientoPorCorte(c.plan, c.pagos, {
      inicio: v.primerDia, fin: v.ultimoDia, hasta: hasta < tope ? hasta : tope,
      cuotaUnoOpcional: esOpcionalEn(v, c.creadoDia),
    });
    if (!r.obligatorio.esperado && !r.opcional.esperado) continue;
    const f = fila(id, id ? (c.info.gestor || id) : 'Sin asignar');
    sumaBolsa(f.obligatorio, r.obligatorio);
    sumaBolsa(f.opcional, r.opcional);
  }

  const lista = Array.from(filas.values()).sort((a, b) =>
    (b.obligatorio.esperado + b.opcional.esperado) - (a.obligatorio.esperado + a.opcional.esperado) || a.gestor.localeCompare(b.gestor, 'es'));
  return { vigencia: v, hasta, maxDia, filas: lista, soloPropios };
}

export async function informeCartera(session: SesionInforme, corte: string, soloVerificados: boolean) {
  const { cargados, sinDatos, soloPropios } = await cargarContratos(session);
  const filas: (ContratoInforme & Antiguedad)[] = [];
  for (const c of cargados) {
    // Un contrato firmado después del corte todavía no existía.
    if (c.fechaContrato && c.fechaContrato.slice(0, 10) > corte) continue;
    const r = antiguedadAlCorte(c.plan, c.pagos, corte, soloVerificados);
    if (r) filas.push({ ...c.info, ...r });
  }
  filas.sort((a, b) => b.diasMayor - a.diasMayor);
  return { filas, sinDatos, soloPropios };
}
