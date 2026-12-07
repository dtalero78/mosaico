/**
 * Ficha académica (ACADEMICA) ↔ persona (PEOPLE): UNA FICHA POR CONTRATO (dic-2026).
 *
 * Antes se suponía una sola ficha por documento, y el alumno que volvía con un
 * contrato nuevo (curso anterior cerrado) quedaba sin ficha propia: el contrato
 * nuevo reusaba la vieja — inactiva y de otro curso — y no se le agendaban clases
 * ni se le activaba el login (caso Josefa Cortés, KODOMO → OKINA). Ahora cada
 * contrato tiene su ficha, y la del contrato anterior conserva su historia.
 *
 * Por eso NINGUNA consulta debe unir ACADEMICA y PEOPLE sólo por documento:
 * con dos contratos, cada persona tomaría (o duplicaría) la ficha del otro.
 * Estos fragmentos son la regla, en un solo sitio.
 *
 * Verificado contra la base al introducirla: la condición no deja fuera a ningún
 * alumno real; sólo excluye cruces entre contratos distintos (titulares que
 * cursan en otro contrato y el caso que la motivó).
 */

/**
 * Condición de unión: la ficha `a` es la de la persona `p`. Misma persona
 * (peopleId/usuarioId) o mismo contrato; una ficha sin contrato (legado) sirve
 * para cualquiera.
 *
 *   JOIN "ACADEMICA" a ON ${fichaDePersonaSql('a', 'p')}
 */
export function fichaDePersonaSql(a: string, p: string): string {
  return `(${a}."numeroId" = ${p}."numeroId" AND (${a}."peopleId" = ${p}."_id" OR ${a}."usuarioId" = ${p}."_id"
    OR COALESCE(${a}."contrato", '') IN ('', COALESCE(${p}."contrato", ''))))`;
}

/**
 * Igual pero con parámetros: la ficha de la persona `$id` del contrato `$contrato`,
 * dentro de una consulta sobre ACADEMICA sin alias.
 *
 *   SELECT "_id" FROM "ACADEMICA" WHERE "numeroId" = $1 AND ${esFichaDeSql('$2', '$3')}
 */
export function esFichaDeSql(idParam: string, contratoParam: string): string {
  return `("peopleId" = ${idParam} OR "usuarioId" = ${idParam}
    OR COALESCE("contrato", '') IN ('', COALESCE(${contratoParam}::text, '')))`;
}

/**
 * Orden para elegir UNA ficha cuando sólo se conoce el documento: la activa
 * primero y, entre iguales, la más reciente (la del contrato vigente).
 */
export const ORDEN_FICHA = `"estadoInactivo" IS TRUE, "_createdDate" DESC`;

/** Orden con alias: `ORDER BY ${ordenFichaSql('a')}`. */
export function ordenFichaSql(a: string): string {
  return `${a}."estadoInactivo" IS TRUE, ${a}."_createdDate" DESC`;
}

/**
 * Elegir la PERSONA de una ficha: la que la ficha apunta (peopleId), luego una del
 * mismo contrato, luego beneficiario. Dentro de un LATERAL sobre PEOPLE `p2`.
 *
 *   ORDER BY ${ordenPersonaDeFichaSql('p2', 'a')} LIMIT 1
 */
export function ordenPersonaDeFichaSql(p2: string, a: string): string {
  return `(${p2}."_id" = ${a}."peopleId" OR ${p2}."_id" = ${a}."usuarioId") DESC,
    (COALESCE(${p2}."contrato", '') = COALESCE(${a}."contrato", '')) DESC,
    CASE WHEN ${p2}."tipoUsuario" = 'BENEFICIARIO' THEN 0 ELSE 1 END`;
}
