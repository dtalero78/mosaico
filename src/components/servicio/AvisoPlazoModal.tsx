'use client'

/**
 * Modal de los plazos semanales de Nivelaciones (lib/nivelacion-confirmacion):
 * confirmar después del viernes 12:00, solicitar después del miércoles (23:59) y
 * adicionar después del jueves (23:59). El intento muestra el aviso en vez de
 * esconder la acción, para que se entienda por qué no se puede.
 */
export default function AvisoPlazoModal({ mensaje, onClose }: { mensaje: string; onClose: () => void }) {
  // El primer punto separa el título del detalle: «El plazo … ya venció. Las confirmaciones …».
  const i = mensaje.indexOf('. ')
  const titulo = i > 0 ? mensaje.slice(0, i + 1) : mensaje
  const detalle = i > 0 ? mensaje.slice(i + 2) : ''
  return (
    <div className="fixed inset-0 z-[130] bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="w-full max-w-md bg-white rounded-xl shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="p-5 flex gap-3">
          <div className="flex-shrink-0 w-10 h-10 rounded-full bg-amber-100 grid place-items-center text-xl">⏰</div>
          <div>
            <h3 className="text-base font-semibold text-gray-900">{titulo}</h3>
            {detalle && <p className="mt-1 text-sm text-gray-600">{detalle}</p>}
          </div>
        </div>
        <div className="px-5 py-3 border-t flex justify-end">
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm bg-gray-800 text-white rounded-lg hover:bg-gray-900">Entendido</button>
        </div>
      </div>
    </div>
  )
}

/** Tipos de rechazo por plazo que devuelve el servidor en `detail.tipo`. */
export const TIPOS_PLAZO = ['confirmacion_vencida', 'solicitud_cerrada', 'adicion_cerrada']
export const esErrorDePlazo = (j: any) => TIPOS_PLAZO.includes(j?.detail?.tipo)
