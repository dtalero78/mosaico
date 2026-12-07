import { NextRequest, NextResponse } from 'next/server'
import { recordCronRun } from '@/lib/cron-runs'
import { activarElegibles } from '@/services/activacion-academica.service'

const CRON_SECRET = process.env.CRON_SECRET

/**
 * Cron Job (MOSAICO): Activar académicamente a los beneficiarios 1 SEMANA ANTES
 * del inicio de su curso.
 *
 * Llamado por cron-worker (Node.js daemon en Digital Ocean) una vez al día con
 * Authorization: Bearer <CRON_SECRET>. Cada ejecución queda en CRON_RUNS.
 *
 * Flujo de negocio:
 *   - Al crear el contrato, cada beneficiario nace con ACADEMICA.estadoInactivo=true
 *     y USUARIOS_ROLES.activo=false (login bloqueado).
 *   - Al aprobar, PEOPLE pasa a activo/Aprobado y se precargan los bookings, pero
 *     ACADEMICA y el login SIGUEN inactivos.
 *   - Este cron los enciende cuando faltan <= 10 días para `inicioCurso`, SÓLO si el
 *     beneficiario está APROBADO (PEOPLE.aprobacion='Aprobado').
 *
 * Por cada ACADEMICA elegible:
 *   - ACADEMICA.estadoInactivo = false
 *   - USUARIOS_ROLES.activo = true (por numberid = numeroId, o por email)
 */
export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization')
  const providedSecret = authHeader?.replace('Bearer ', '')
  if (CRON_SECRET && providedSecret !== CRON_SECRET) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const result = await recordCronRun('activate-academica', async () => {
      // La regla vive en activacion-academica.service: la usa también la
      // aprobación, para activar en el acto a quien se aprueba con su curso ya
      // empezado o por empezar.
      const details = await activarElegibles()
      const successful = details.filter(r => r.success).length
      const failed = details.filter(r => !r.success).length
      return { processedCount: details.length, successCount: successful, failedCount: failed, metadata: { details } }
    })

    return NextResponse.json({
      success: true,
      message: result.processedCount === 0
        ? 'No hay beneficiarios para activar (ninguno a <=10 días del inicio del curso)'
        : `Proceso completado. ${result.successCount} activados, ${result.failedCount} fallidos.`,
      processed: result.processedCount,
      successful: result.successCount,
      failed: result.failedCount,
      results: result.metadata?.details ?? [],
      timestamp: new Date().toISOString(),
    })
  } catch (error) {
    console.error('Cron activate-academica: Error general:', error)
    return NextResponse.json(
      { success: false, error: 'Error interno del servidor', details: error instanceof Error ? error.message : 'Error desconocido' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest) {
  return GET(request)
}
