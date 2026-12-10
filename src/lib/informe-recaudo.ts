/**
 * Recaudos › Informes › Recaudo: reglas puras (cliente y servidor).
 *
 *  - Monto = dinero que entró (valorPagado). El descuento va aparte, no se suma.
 *  - Verificado es la cifra oficial; Por verificar va al lado.
 *  - La inscripción se agrupa en su propia línea: la registra Comercial.
 */

export const LINEA_INSCRIPCIONES = 'Inscripciones (Comercial)';

/**
 * Hasta el 12-sep-2026 la inscripción nacía verificada, a nombre de quien creaba
 * el contrato: nadie de Recaudos la revisó.
 */
const FIN_VERIFICACION_AUTOMATICA = '2026-09-12';

export type Concepto = 'Inscripción' | 'Cuota' | 'Penalidad';

export interface FilaRecaudo {
  id: string;
  idPeople: string;
  titular: string;
  documento: string | null;
  contrato: string | null;
  plataforma: string | null;
  filial: string | null;
  fechaPago: string | null;
  fechaValidacion: string | null;
  numCuota: number | null;
  concepto: Concepto;
  monto: number;
  descuento: number;
  medioPago: string | null;
  banco: string | null;
  gestor: string | null;
  validado: boolean;
  automatica: boolean;
}

export type Dimension = 'gestor' | 'medioPago' | 'banco' | 'filial' | 'plataforma' | 'concepto';

export const DIMENSIONES: { key: Dimension; label: string }[] = [
  { key: 'gestor', label: 'Gestor' },
  { key: 'medioPago', label: 'Medio de pago' },
  { key: 'banco', label: 'Banco' },
  { key: 'filial', label: 'Filial' },
  { key: 'plataforma', label: 'Plataforma' },
  { key: 'concepto', label: 'Concepto' },
];

export function conceptoDe(p: { numCuota: number | null; penalidad?: boolean | null }): Concepto {
  if (p.penalidad) return 'Penalidad';
  return p.numCuota === 0 ? 'Inscripción' : 'Cuota';
}

export function esVerificacionAutomatica(p: {
  numCuota: number | null;
  validado: boolean;
  validadoPor: string | null;
  createdBy: string | null;
  creado: string | null;
}): boolean {
  return p.numCuota === 0 && p.validado && (p.validadoPor ?? '') === (p.createdBy ?? '')
    && !!p.creado && p.creado.slice(0, 10) < FIN_VERIFICACION_AUTOMATICA;
}

/** "TRANSFERENCIA ", "transferencia" y "Transferencia" son el mismo medio. */
function etiquetaUniforme(v: string | null, vacio: string): string {
  const s = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (!s) return vacio;
  return s.toLocaleLowerCase('es').replace(/(^|\s)(\p{L})/gu, (_m, e, l) => e + l.toLocaleUpperCase('es'));
}

export function grupoDe(f: FilaRecaudo, dim: Dimension): string {
  switch (dim) {
    case 'gestor': return f.concepto === 'Inscripción' ? LINEA_INSCRIPCIONES : (f.gestor?.trim() || 'Sin gestor');
    case 'medioPago': return etiquetaUniforme(f.medioPago, 'Sin medio de pago');
    case 'banco': return etiquetaUniforme(f.banco, 'Sin banco');
    case 'filial': return f.filial?.trim() || 'Sin filial';
    case 'plataforma': return f.plataforma?.trim() || 'Sin plataforma';
    case 'concepto': return f.concepto;
  }
}

export interface Totales {
  pagos: number;
  verificado: number;
  porVerificar: number;
  total: number;
  /** Parte de `verificado` que nadie revisó (ver esVerificacionAutomatica). */
  automatico: number;
  descuento: number;
}

export function totalizar(filas: FilaRecaudo[]): Totales {
  const t: Totales = { pagos: 0, verificado: 0, porVerificar: 0, total: 0, automatico: 0, descuento: 0 };
  for (const f of filas) {
    t.pagos += 1;
    t.total += f.monto;
    t.descuento += f.descuento;
    if (f.validado) t.verificado += f.monto; else t.porVerificar += f.monto;
    if (f.automatica) t.automatico += f.monto;
  }
  return t;
}

export interface Grupo extends Totales { nombre: string; filas: FilaRecaudo[] }

/** Grupos de mayor a menor total; la línea de inscripciones siempre al final. */
export function agrupar(filas: FilaRecaudo[], dim: Dimension): Grupo[] {
  const mapa = new Map<string, FilaRecaudo[]>();
  for (const f of filas) {
    const k = grupoDe(f, dim);
    const g = mapa.get(k);
    if (g) g.push(f); else mapa.set(k, [f]);
  }
  return Array.from(mapa, ([nombre, lista]) => ({ nombre, filas: lista, ...totalizar(lista) }))
    .sort((a, b) =>
      Number(a.nombre === LINEA_INSCRIPCIONES) - Number(b.nombre === LINEA_INSCRIPCIONES) || b.total - a.total);
}
