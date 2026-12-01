/**
 * Asignación semanal automática — resultado por guía.
 *   GET ?semana=AAAA-MM-DD            → lo registrado por el proceso del lunes
 *   GET ?semana=AAAA-MM-DD&simular=1  → calcula la semana SIN escribir (vista previa)
 * Gateado por ACADEMICO.HORAS_ADMIN.ASIGNAR.
 */
import 'server-only';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { AcademicoPermission } from '@/types/permissions';
import { ValidationError } from '@/lib/errors';
import { esLunes } from '@/lib/horas-semanales';
import { ejecutarSemana, resultadosSemana } from '@/services/horas-semanales.service';

export const GET = handlerWithAuth(async (request, _ctx, session) => {
  await requirePermission(session, AcademicoPermission.HORAS_ADMIN_ASIGNAR);
  const { searchParams } = new URL(request.url);
  const semana = String(searchParams.get('semana') || '');
  if (!esLunes(semana)) throw new ValidationError('semana debe ser un lunes (AAAA-MM-DD)');
  if (searchParams.get('simular') === '1') return successResponse({ simulado: true, items: await ejecutarSemana(semana, { dryRun: true }) });
  return successResponse({ simulado: false, items: await resultadosSemana(semana) });
});
