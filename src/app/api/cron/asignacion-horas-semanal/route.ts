import { NextRequest, NextResponse } from 'next/server'
import { recordCronRun } from '@/lib/cron-runs'
import { lunesDeSemanaChile } from '@/lib/reporte-academico-ventana'
import { sumarDias } from '@/lib/horas-semanales'
import { ejecutarSemana } from '@/services/horas-semanales.service'

const CRON_SECRET = process.env.CRON_SECRET

/**
 * Cron: asignación semanal automática de horas administrativas.
 * Corre los lunes a las 00:30 de Chile y evalúa la semana INMEDIATAMENTE anterior
 * (lunes a domingo). Quien no cerró todos sus informes académicos hasta el domingo
 * 23:59 pierde esa semana, y no se recupera. Idempotente por (guía, semana).
 * `?semana=AAAA-MM-DD&dryRun=1` calcula una semana concreta sin escribir.
 */
export async function GET(request: NextRequest) {
  const provided = request.headers.get('authorization')?.replace('Bearer ', '')
  if (CRON_SECRET && provided !== CRON_SECRET) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const url = new URL(request.url)
    const dryRun = url.searchParams.get('dryRun') === '1'
    const semana = url.searchParams.get('semana') || sumarDias(lunesDeSemanaChile(), -7)
    if (dryRun) return NextResponse.json({ success: true, semana, dryRun: true, items: await ejecutarSemana(semana, { dryRun: true }) })

    const result = await recordCronRun('asignacion-horas-semanal', async () => {
      const items = await ejecutarSemana(semana)
      const hechos = items.filter((i: any) => i.resultado !== 'YA_PROCESADA')
      return {
        processedCount: hechos.length,
        successCount: hechos.filter((i: any) => i.resultado === 'ASIGNADAS').length,
        failedCount: hechos.filter((i: any) => i.resultado === 'PERDIDAS').length,
        metadata: { semana, details: hechos.map((i: any) => ({ guia: i.guia, resultado: i.resultado, horas: i.horas })) },
      }
    })
    return NextResponse.json({ success: true, semana, ...result })
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error?.message || 'Error' }, { status: 500 })
  }
}
