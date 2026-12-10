'use client'

import { useState } from 'react'
import DashboardLayout from '@/components/layout/DashboardLayout'
import { PermissionGuard } from '@/components/permissions'
import { usePermissions } from '@/hooks/usePermissions'
import { RecaudosPermission } from '@/types/permissions'
import InformeRecaudo from '@/components/recaudos/InformeRecaudo'
import InformeCumplimiento from '@/components/recaudos/InformeCumplimiento'
import InformeCartera from '@/components/recaudos/InformeCartera'
import InformeAuditoria from '@/components/recaudos/InformeAuditoria'

const INFORMES = [
  { key: 'recaudo', label: 'Recaudo', permiso: RecaudosPermission.INFORMES_RECAUDO, Componente: InformeRecaudo,
    que: 'Dinero recibido en el período, según los pagos registrados.' },
  { key: 'cumplimiento', label: 'Cumplimiento', permiso: RecaudosPermission.INFORMES_CUMPLIMIENTO, Componente: InformeCumplimiento,
    que: 'Lo que se debía cobrar en el mes frente a lo cobrado.' },
  { key: 'cartera', label: 'Cartera y mora', permiso: RecaudosPermission.INFORMES_CARTERA, Componente: InformeCartera,
    que: 'Deuda vencida por antigüedad a una fecha de corte.' },
  { key: 'auditoria', label: 'Gestión y auditoría', permiso: RecaudosPermission.INFORMES_AUDITORIA, Componente: InformeAuditoria,
    que: 'Pagos sin verificar, sin factura, realizados y eliminados, con alertas.' },
]

export default function InformesRecaudosPage() {
  const { hasPermission } = usePermissions()
  const permitidos = INFORMES.filter(i => hasPermission(i.permiso))
  const [elegido, setElegido] = useState('recaudo')
  const actual = permitidos.find(i => i.key === elegido) ?? permitidos[0]

  return (
    <DashboardLayout>
      <PermissionGuard permission={RecaudosPermission.INFORMES_VER} showDefaultMessage>
        <div className="mb-4">
          <h1 className="text-2xl font-bold text-gray-900">Informes de Recaudos</h1>
          {actual && <p className="text-sm text-gray-500">{actual.que}</p>}
        </div>
        {!actual ? (
          <p className="text-sm text-gray-500">No tienes ningún informe habilitado. Pide que te marquen uno en Permisos.</p>
        ) : (
          <>
            <div className="mb-4 flex flex-wrap gap-6 border-b border-gray-200">
              {permitidos.map(i => (
                <button key={i.key} type="button" onClick={() => setElegido(i.key)}
                  className={`-mb-px border-b-2 pb-2 text-sm font-semibold ${actual.key === i.key
                    ? 'border-purple-600 text-purple-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                  {i.label}
                </button>
              ))}
            </div>
            <actual.Componente />
          </>
        )}
      </PermissionGuard>
    </DashboardLayout>
  )
}
