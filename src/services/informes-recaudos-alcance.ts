/**
 * Alcance de Recaudos › Informes, resuelto en el servidor:
 *  - RECAUDOS_ASESOR: sólo lo suyo (`gestorId`).
 *  - Los demás roles: todo, dentro de su alcance por plataforma.
 */
import 'server-only';
import { queryOne } from '@/lib/postgres';
import { computePlataformaScope, getSessionPlataforma, type PlataformaScope } from '@/lib/recaudos-scope';

export interface SesionInforme { role: string; email?: string | null }

export interface Alcance {
  soloPropios: boolean;
  /** '' cuando es asesor sin cuenta: no ve nada. */
  gestorId: string | null;
  scope: PlataformaScope;
}

export async function alcanceInformes(session: SesionInforme): Promise<Alcance> {
  const soloPropios = session.role === 'RECAUDOS_ASESOR';
  let gestorId: string | null = null;
  if (soloPropios) {
    const yo = await queryOne<{ _id: string }>(
      `SELECT "_id" FROM "USUARIOS_ROLES" WHERE LOWER("email") = LOWER($1) AND "rol" = 'RECAUDOS_ASESOR' LIMIT 1`,
      [session.email ?? ''],
    );
    gestorId = yo?._id ?? '';
  }
  const scope = computePlataformaScope(session.role, await getSessionPlataforma(session.email));
  return { soloPropios, gestorId, scope };
}
