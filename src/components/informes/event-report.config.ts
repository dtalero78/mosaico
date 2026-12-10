import type { ReportConfig, ReportType } from './event-report.types'
import { InformesPermission } from '@/types/permissions'

export const TYPE_COLORS: Record<string, string> = {
  SESSION:  '#3b82f6',   // blue
  CLUB:     '#22c55e',   // green
  WELCOME:  '#a855f7',   // purple
}

export const REPORT_CONFIGS: Record<ReportType, ReportConfig> = {
  'sessions': {
    title:    'Calendario Sesiones',
    subtitle: 'Sesiones del calendario académico',
    tiposPermitidos: ['SESSION'],
    kpiLabels: [
      { key: 'SESSION', label: 'Total Sesiones' },
    ],
    showTipoClubFilter: false,
    colors: { SESSION: '#3b82f6' },
    exportPermission: InformesPermission.PROG_SESIONES_JUMPS_EXP,
  },
  'clubs': {
    title:    'Calendario Talleres',
    subtitle: 'Talleres del calendario académico',
    tiposPermitidos: ['CLUB'],
    kpiLabels: [
      { key: 'CLUB', label: 'Total Talleres' },
    ],
    showTipoClubFilter: true,
    colors: { CLUB: '#22c55e' },
    exportPermission: InformesPermission.PROG_TRAINING_CLUBS_EXP,
  },
  'welcome': {
    title:    'Calendario – Welcome',
    subtitle: 'Eventos WELCOME del calendario académico',
    tiposPermitidos: ['WELCOME'],
    kpiLabels: [
      { key: 'WELCOME', label: 'Total Welcome' },
    ],
    showTipoClubFilter: false,
    colors: { WELCOME: '#a855f7' },
    exportPermission: InformesPermission.PROG_WELCOME_EXP,
  },
}
