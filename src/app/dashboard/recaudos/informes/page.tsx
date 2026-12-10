'use client'

import DashboardLayout from '@/components/layout/DashboardLayout'
import { PermissionGuard } from '@/components/permissions'
import { RecaudosPermission } from '@/types/permissions'
import InformeRecaudo from '@/components/recaudos/InformeRecaudo'

export default function InformesRecaudosPage() {
  return (
    <DashboardLayout>
      <PermissionGuard permission={RecaudosPermission.INFORMES_VER} showDefaultMessage>
        <div className="mb-4">
          <h1 className="text-2xl font-bold text-gray-900">Informes de Recaudos</h1>
          <p className="text-sm text-gray-500">Dinero recibido en el período, según los pagos registrados.</p>
        </div>
        <PermissionGuard permission={RecaudosPermission.INFORMES_RECAUDO} showDefaultMessage>
          <h2 className="mb-3 inline-block border-b-2 border-purple-600 pb-1 text-sm font-semibold text-purple-700">Recaudo</h2>
          <InformeRecaudo />
        </PermissionGuard>
      </PermissionGuard>
    </DashboardLayout>
  )
}
