'use client'

/**
 * Panel reutilizable de validación de pagos (Recaudos).
 *
 * Lo usan dos páginas con la MISMA consulta/acciones, cambiando solo el
 * filtro+columna lateral según `variant`:
 *   - variant='gestor'    → Centro de Validación de Pagos (filtro/columna Gestor de Recaudo)
 *   - variant='medioPago' → Bancos (filtro/columna Medio de Pago)
 *
 * Tres pestañas (pipeline verificar → facturar):
 *   - "Verificación Pago"        → cuotas numCuota>0 pendientes de verificar
 *   - "Verificación Inscripción" → cuota #0 pendiente de verificar
 *   - "Facturación"              → verificados (validado=true) SIN número de
 *                                   factura (pagos + inscripciones). Aquí se
 *                                   captura el # de factura.
 * Al "Validar" ya NO se pide factura: el pago pasa a Facturación, donde el
 * modal pide el número de factura.
 */
import { useState, useEffect, useCallback, useRef, type ReactNode } from 'react'
import Link from 'next/link'
import toast from 'react-hot-toast'
import { BanknotesIcon, BuildingLibraryIcon, CheckBadgeIcon, ArrowPathIcon, ArrowDownTrayIcon, MagnifyingGlassIcon, XMarkIcon, DocumentTextIcon, PaperClipIcon, ArrowTopRightOnSquareIcon, PencilSquareIcon } from '@heroicons/react/24/outline'
import { PersonPermission, RecaudosPermission } from '@/types/permissions'
import { formatCurrency } from '@/lib/utils'
import { mediosPagoPara } from '@/lib/medios-pago'
import { api, handleApiError } from '@/hooks/use-api'
import { usePermissions } from '@/hooks/usePermissions'
import FilialSelect from './FilialSelect'
import { exportToExcel } from '@/lib/export-excel'
import DocumentosReciboModal from '@/components/common/DocumentosReciboModal'
import { montoCoincide, type ReciboInscripcion } from '@/lib/recibo-inscripcion'
import { FACTURA_ADMIN, esFacturaAdmin } from '@/lib/factura-admin'

interface DocAdjunto { url: string; nombre?: string | null; tipo?: string | null; fechaSubida?: string | null }
/** Lo que devuelve /leer-documento: el número con prefijo y los avisos contra el pago. */
interface LecturaDoc { tipo: 'BOLETA' | 'FACTURA'; numeroFactura: string; monto: number | null; origen: 'TEXTO' | 'IA'; avisos: string[] }
type LecturaEstado = { leyendo?: boolean; leido?: LecturaDoc; error?: string }

/** Estado de la lectura bajo el campo del número: leyendo, lo leído y los avisos. */
function LecturaInfo({ estado }: { estado: LecturaEstado | null | undefined }) {
  if (!estado) return null
  if (estado.leyendo) return <p className="text-[11px] text-gray-500 mt-1">Leyendo el documento…</p>
  if (estado.error) return <p className="text-[11px] text-amber-700 mt-1">{estado.error} — escriba el número a mano.</p>
  const l = estado.leido
  if (!l) return null
  return (
    <div className="mt-1 space-y-0.5">
      <p className="text-[11px] text-emerald-700">
        ✓ {l.tipo === 'BOLETA' ? 'Boleta' : 'Factura'} {l.numeroFactura}
        {l.monto !== null ? ` · ${formatCurrency(l.monto)}` : ''}{l.origen === 'IA' ? ' · leída con IA, revise' : ''}
      </p>
      {l.avisos.map((a, i) => <p key={i} className="text-[11px] text-amber-700">⚠ {a}</p>)}
    </div>
  )
}

interface PagoRow {
  _id: string
  idPeople: string
  numCuota: number | null
  fechaPago: string | null
  valorPagado: number | null
  descuento: number | null
  validado: boolean
  fechaValidacion: string | null
  validadoPor: string | null
  numeroFactura: string | null
  numeroReferencia: string | null
  numeroRecibo: string | null
  pagoTercero: string | null
  idTercero: string | null
  gestorRecaudo: string | null
  medioPago: string | null
  titular_primerNombre: string
  titular_primerApellido: string
  titular_segundoApellido: string | null
  titular_numeroId: string
  titular_contrato: string | null
  titular_plataforma: string | null
  titular_asesorNombre: string | null
  /** Recibo de inscripción del contrato (PEOPLE.reciboInscripcion del titular). */
  titular_reciboInscripcion?: ReciboInscripcion | null
  documentosAdjuntos: DocAdjunto[] | null
  /**
   * Documentación del TITULAR (PEOPLE.documentacion). La cuota #0 nace sin
   * adjuntos propios: el comprobante y el contrato firmado se suben a la
   * persona, así que esta es la evidencia real de una inscripción.
   */
  titular_documentacion: DocAdjunto[] | null
}

interface DisplayUser { _id: string; email: string; nombre: string; rol: string }

type Variant = 'gestor' | 'medioPago'
type Tab = 'pago' | 'inscripcion' | 'facturacion'

const DISPLAY_ROLES = ['RECAUDOS_ASESOR', 'RECAUDOS_JEFE', 'COMERCIAL', 'SUPER_ADMIN', 'ADMIN']
const ROLE_LABEL: Record<string, string> = { RECAUDOS_ASESOR: 'Asesor', RECAUDOS_JEFE: 'Jefe', COMERCIAL: 'Comercial', SUPER_ADMIN: 'Admin', ADMIN: 'Admin' }
const PAGE_SIZE = 50
const PLATAFORMAS = ['Chile', 'Colombia', 'Ecuador', 'Perú']

function getLocalToday(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function fmtDate(d: string | null): string {
  if (!d) return '—'
  try { return new Date(d).toLocaleDateString('es', { timeZone: 'UTC' }) } catch { return '—' }
}

/** Lista de adjuntos del modal. Vive fuera del panel porque la usan las DOS
 *  secciones (documentos del pago y del titular) y duplicarla las haría
 *  divergir al primer ajuste. */
function DocsList({ docs, vacio }: { docs: DocAdjunto[]; vacio: string }) {
  if (!docs.length) return <p className="text-xs text-gray-400 italic">{vacio}</p>
  return (
    <ul className="space-y-2">
      {docs.map((d, idx) => (
        <li key={`${d.url}-${idx}`} className="border border-gray-200 rounded-lg p-2">
          {(d.tipo || '').startsWith('image/') ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={d.url} alt={d.nombre || `doc-${idx}`} className="max-h-48 rounded mb-2" />
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-gray-600 truncate" title={d.nombre || ''}>{d.nombre || `Documento ${idx + 1}`}</span>
            <a href={d.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline whitespace-nowrap">
              Abrir <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
            </a>
          </div>
        </li>
      ))}
    </ul>
  )
}

/**
 * Celda "Recibo" de Verificación Inscripción: si hay recibo, lo que leyó la IA y
 * si el monto cuadra con el valor de la cuota. Al pulsarla se abre el modal en
 * modo revisión (corregir lo leído y precargar la cuota, sin validarla).
 */
function ReciboCelda({ recibo, valor, onAbrir }: { recibo: ReciboInscripcion | null; valor: number | null; onAbrir?: () => void }) {
  let linea: ReactNode
  if (!recibo) {
    linea = <span className="text-xs text-gray-400 italic">Sin recibo</span>
  } else if (recibo.lectura === 'FALLIDA') {
    linea = <span className="text-xs text-red-600">No se pudo leer</span>
  } else if (recibo.lectura !== 'OK' || !recibo.extraido) {
    linea = <span className="text-xs text-gray-500">Pendiente de lectura</span>
  } else {
    const monto = recibo.extraido.monto
    const ok = montoCoincide(monto ?? null, valor === null ? null : Number(valor))
    linea = (
      <span className="flex flex-col leading-tight">
        <span className={`text-xs font-medium ${ok ? 'text-emerald-700' : 'text-amber-700'}`}>
          {monto !== null && monto !== undefined ? formatCurrency(monto) : 'Sin monto'} {ok ? '✓' : '≠'}
        </span>
        <span className="text-[11px] text-gray-500 truncate">
          {[recibo.extraido.medioPago, recibo.extraido.fecha].filter(Boolean).join(' · ') || '—'}
          {recibo.revisadoPor ? ' · revisado' : ''}
        </span>
      </span>
    )
  }
  if (!onAbrir) return <div className="min-w-0">{linea}</div>
  return (
    <button type="button" onClick={onAbrir} title={recibo ? 'Ver y revisar el recibo' : 'Subir el recibo de inscripción'}
      className="block w-full min-w-0 text-left rounded px-1 -mx-1 py-0.5 hover:bg-emerald-50">
      {linea}
    </button>
  )
}

export default function PagosValidacionPanel({ variant }: { variant: Variant }) {
  const { hasPermission } = usePermissions()
  const canValidar = hasPermission(PersonPermission.PAGOS_VALIDAR)
  const canRecibo = hasPermission(PersonPermission.PAGOS_RECIBO)
  const canEditar = hasPermission(PersonPermission.PAGOS_EDITAR)
  const canFacturar = hasPermission(PersonPermission.PAGOS_FACTURAR)
  // La casilla "factura ADMIN" del lote; el servidor también lo exige.
  const canFacturarAdmin = hasPermission(PersonPermission.PAGOS_FACTURAR_ADMIN)
  // Ver documentos adjuntos — gateado para poder definir usuarios de solo consulta.
  const canVerDocs = hasPermission(PersonPermission.PAGOS_VER)
  // Aprobación EN BLOQUE — gateada por rol (permiso propio).
  const canAprobarMasivo = hasPermission(RecaudosPermission.APROBACION_MASIVA)

  const isGestor = variant === 'gestor'
  const lateralLabel = isGestor ? 'Gestor de Recaudo' : 'Medio de Pago'

  // Pestaña (pipeline): Verificación Pago | Verificación Inscripción | Facturación
  const [tab, setTab] = useState<Tab>('pago')
  const cuotaTipo = tab === 'inscripcion' ? 'inscripcion' : 'regular'
  const isFacturacion = tab === 'facturacion'
  // En inscripciones se muestra el recibo del contrato y lo que leyó la IA.
  const esInscripcion = tab === 'inscripcion'
  const [reciboDe, setReciboDe] = useState<PagoRow | null>(null)

  // Filtros
  const [estado, setEstado] = useState<'' | 'validado' | 'pendiente'>('pendiente')
  const [search, setSearch] = useState('')
  const [fechaInicio, setFechaInicio] = useState('')
  const [fechaFin, setFechaFin] = useState('')
  const [gestorFiltro, setGestorFiltro] = useState('')
  const [medioFiltro, setMedioFiltro] = useState('')
  const [plataformaFiltro, setPlataformaFiltro] = useState('')
  const [filialFiltro, setFilialFiltro] = useState('')

  // Datos
  const [pagos, setPagos] = useState<PagoRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [displayUsers, setDisplayUsers] = useState<DisplayUser[]>([])
  const [medios, setMedios] = useState<string[]>([])

  // Modales
  const [validateModal, setValidateModal] = useState<{ id: string; numCuota: number | null; titular: string; medioPago: string | null } | null>(null)
  const [validating, setValidating] = useState(false)
  // El modal separa los adjuntos del PAGO de los del TITULAR: son evidencias
  // distintas (el comprobante de esta cuota vs. el contrato y los documentos de
  // la persona) y mezclarlas haría dudar de qué se está mirando.
  const [docsModal, setDocsModal] = useState<{ titular: string; contrato: string | null; numCuota: number | null; docsPago: DocAdjunto[]; docsTitular: DocAdjunto[] } | null>(null)

  // Modal Facturar (pestaña Facturación)
  const [facturarModal, setFacturarModal] = useState<{ id: string; idPeople: string; numCuota: number | null; titular: string } | null>(null)
  const [facturaInput, setFacturaInput] = useState('')
  const [facturaFile, setFacturaFile] = useState<DocAdjunto | null>(null)
  const [subiendoFactura, setSubiendoFactura] = useState(false)
  const [facturando, setFacturando] = useState(false)
  // Lectura de la boleta/factura adjuntada (precarga el número y avisa).
  const [facturaLectura, setFacturaLectura] = useState<LecturaEstado | null>(null)

  // Edición de pago pendiente
  const [editModal, setEditModal] = useState<{ id: string; titular: string; numCuota: number | null } | null>(null)
  const [editForm, setEditForm] = useState({ fechaPago: '', valorPagado: '', descuento: '', medioPago: '', numeroReferencia: '', numCuota: '' })
  const [editing, setEditing] = useState(false)

  // Selección para aprobación masiva
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkModal, setBulkModal] = useState(false)
  const [bulkValidating, setBulkValidating] = useState(false)

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  // Sólo pinta la ÚLTIMA consulta pedida: al cambiar de pestaña rápido, la
  // respuesta de la pestaña anterior (p. ej. los ~250 pagos) llegaba después y
  // se mostraba bajo "Verificación Inscripción".
  const reqRef = useRef(0)

  const fetchPagos = useCallback(async (resetPage = false) => {
    const reqId = ++reqRef.current
    setLoading(true)
    try {
      const pageToUse = resetPage ? 1 : page
      const qs = new URLSearchParams()
      if (isFacturacion) {
        qs.set('vista', 'facturacion')
      } else {
        qs.set('cuotaTipo', cuotaTipo)
        if (estado) qs.set('estado', estado)
      }
      if (search.trim()) qs.set('search', search.trim())
      if (fechaInicio) qs.set('fechaInicio', fechaInicio)
      if (fechaFin) qs.set('fechaFin', fechaFin)
      if (isGestor) { if (gestorFiltro) qs.set('gestorRecaudo', gestorFiltro) }
      else { if (medioFiltro) qs.set('medioPago', medioFiltro) }
      if (plataformaFiltro) qs.set('plataforma', plataformaFiltro)
      if (filialFiltro) qs.set('filial', filialFiltro)
      qs.set('page', String(pageToUse))
      qs.set('pageSize', String(PAGE_SIZE))
      const data = await api.get<{ pagos: PagoRow[]; total: number }>(`/api/postgres/recaudos/pagos?${qs.toString()}`)
      if (reqId !== reqRef.current) return
      setPagos(data.pagos || [])
      setTotal(data.total || 0)
      setSelected(new Set())
      if (resetPage) setPage(1)
    } catch (err) {
      if (reqId === reqRef.current) handleApiError(err, 'Error cargando pagos')
    } finally {
      if (reqId === reqRef.current) setLoading(false)
    }
  }, [tab, cuotaTipo, isFacturacion, estado, search, fechaInicio, fechaFin, isGestor, gestorFiltro, medioFiltro, plataformaFiltro, filialFiltro, page])

  // Carga de catálogos según variante
  useEffect(() => {
    if (isGestor) {
      api.get<{ users: DisplayUser[] }>(`/api/postgres/users/by-role?roles=${DISPLAY_ROLES.join(',')}&activeOnly=true`)
        .then(d => setDisplayUsers(d.users || [])).catch(() => {})
    } else {
      api.get<{ medios: string[] }>(`/api/postgres/recaudos/medios-pago`)
        .then(d => setMedios(d.medios || [])).catch(() => {})
    }
  }, [isGestor])

  useEffect(() => { fetchPagos() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [page])
  useEffect(() => { fetchPagos(true) /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [])
  // Al cambiar de pestaña, refetch desde la página 1
  useEffect(() => { fetchPagos(true) /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tab])

  const handleAplicarFiltros = () => fetchPagos(true)
  const handleLimpiar = () => {
    setEstado('pendiente'); setSearch(''); setFechaInicio(''); setFechaFin(''); setGestorFiltro(''); setMedioFiltro(''); setPlataformaFiltro(''); setFilialFiltro('')
    setTimeout(() => fetchPagos(true), 0)
  }

  const openValidar = (p: PagoRow) => {
    setValidateModal({ id: p._id, numCuota: p.numCuota, titular: `${p.titular_primerNombre} ${p.titular_primerApellido}`.trim(), medioPago: p.medioPago })
  }

  // Validar = VERIFICAR (ya NO pide factura). El pago pasa a Facturación.
  const handleValidar = async () => {
    if (!validateModal) return
    setValidating(true)
    try {
      await api.post(`/api/postgres/pagos-titulares/${validateModal.id}/validar`, { fechaValidacion: getLocalToday() })
      toast.success(validateModal.numCuota === 0 ? 'Inscripción verificada → pasa a Facturación' : 'Pago verificado → pasa a Facturación')
      setValidateModal(null)
      fetchPagos()
    } catch (err) {
      handleApiError(err, 'Error al verificar el pago')
    } finally {
      setValidating(false)
    }
  }

  // ── Facturar (pestaña Facturación): registra el # de factura + adjunta el archivo ──
  const openFacturar = (p: PagoRow) => {
    setFacturaInput(''); setFacturaFile(null); setFacturaLectura(null)
    setFacturarModal({ id: p._id, idPeople: p.idPeople, numCuota: p.numCuota, titular: `${p.titular_primerNombre} ${p.titular_primerApellido}`.trim() })
  }

  // Subir y leer la boleta/factura: lo usan el modal de una fila y el de la
  // facturación en bloque (un archivo por pago).
  const subirArchivoDePago = async (idPeople: string, file: File): Promise<DocAdjunto> => {
    const fd = new FormData()
    fd.append('file', file)
    const res = await fetch(`/api/contracts/${idPeople}/upload-url`, { method: 'POST', body: fd })
    if (!res.ok) {
      const err = await res.json().catch(() => ({} as any))
      throw new Error(err.details || err.error || `Error ${res.status}`)
    }
    const { publicUrl } = await res.json()
    return { url: publicUrl, nombre: file.name, tipo: file.type, fechaSubida: new Date().toISOString() }
  }
  /** Lee el número del documento (B-69351 / F-246) y los avisos contra el pago. */
  const leerDocumentoDePago = (pagoId: string, url: string) =>
    api.post<{ lectura: LecturaDoc }>(`/api/postgres/pagos-titulares/${pagoId}/leer-documento`, { url }).then(r => r.lectura)
  const elegirArchivo = (onFile: (f: File) => void) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/jpeg,image/jpg,image/png,image/webp,image/heic,application/pdf'
    input.style.display = 'none'
    document.body.appendChild(input)
    input.addEventListener('change', () => {
      const f = input.files?.[0]
      if (f) onFile(f)
      document.body.removeChild(input)
    })
    input.click()
  }

  // Modal de una fila: sube, lee y precarga el número (editable).
  const subirFacturaArchivo = async (file: File) => {
    if (!facturarModal) return
    const pagoId = facturarModal.id
    setSubiendoFactura(true); setFacturaLectura(null)
    try {
      const doc = await subirArchivoDePago(facturarModal.idPeople, file)
      setFacturaFile(doc)
      setFacturaLectura({ leyendo: true })
      try {
        const l = await leerDocumentoDePago(pagoId, doc.url)
        setFacturaInput(prev => (prev.trim() ? prev : l.numeroFactura))
        setFacturaLectura({ leido: l })
      } catch (e: any) {
        setFacturaLectura({ error: e?.message || 'No se pudo leer el documento' })
      }
    } catch (e: any) {
      toast.error(`Error subiendo el archivo: ${e?.message || ''}`)
    } finally {
      setSubiendoFactura(false)
    }
  }
  const pickFacturaArchivo = () => elegirArchivo(subirFacturaArchivo)
  const handleFacturar = async () => {
    if (!facturarModal) return
    const factura = facturaInput.trim()
    if (!factura) { toast.error('El número de factura es obligatorio'); return }
    setFacturando(true)
    try {
      await api.post(`/api/postgres/pagos-titulares/${facturarModal.id}/facturar`, {
        numeroFactura: factura,
        documento: facturaFile ? { url: facturaFile.url, nombre: `Factura ${factura} — ${facturaFile.nombre || ''}`.trim(), tipo: facturaFile.tipo } : null,
      })
      toast.success(`Factura ${factura} registrada${facturaFile ? ' con archivo adjunto' : ''}`)
      setFacturarModal(null); setFacturaInput(''); setFacturaFile(null)
      fetchPagos()
    } catch (err) {
      handleApiError(err, 'Error al registrar la factura')
    } finally {
      setFacturando(false)
    }
  }

  // ── Editar pago pendiente ──────────────────────────────────────────────
  const openEditar = (p: PagoRow) => {
    setEditForm({
      fechaPago: (p.fechaPago || '').slice(0, 10),
      valorPagado: p.valorPagado != null ? String(p.valorPagado) : '',
      descuento: p.descuento != null ? String(p.descuento) : '',
      medioPago: p.medioPago || '',
      numeroReferencia: p.numeroReferencia || '',
      numCuota: p.numCuota != null ? String(p.numCuota) : '',
    })
    setEditModal({ id: p._id, titular: `${p.titular_primerNombre} ${p.titular_primerApellido}`.trim(), numCuota: p.numCuota })
  }

  const editMedios = (() => {
    const p = pagos.find(x => x._id === editModal?.id)
    return mediosPagoPara(p?.titular_plataforma ?? undefined)
  })()

  const handleEditar = async () => {
    if (!editModal) return
    setEditing(true)
    try {
      await api.patch(`/api/postgres/pagos-titulares/${editModal.id}`, {
        fechaPago: editForm.fechaPago || null,
        valorPagado: editForm.valorPagado === '' ? null : Number(editForm.valorPagado),
        descuento: editForm.descuento === '' ? 0 : Number(editForm.descuento),
        medioPago: editForm.medioPago.trim() || null,
        numeroReferencia: editForm.numeroReferencia.trim() || null,
        numCuota: editForm.numCuota === '' ? null : Number(editForm.numCuota),
      })
      toast.success('Pago actualizado')
      setEditModal(null)
      fetchPagos()
    } catch (err) {
      handleApiError(err, 'Error al actualizar el pago')
    } finally {
      setEditing(false)
    }
  }

  // ── Selección masiva ─────────────────────────────────────────────────────
  // Verificación: aprobar en bloque (permiso propio). Facturación: facturar en
  // bloque con el MISMO permiso del botón Facturar de cada fila.
  const showBulk = canAprobarMasivo && !isFacturacion
  const showBulkFact = canFacturar && isFacturacion
  const showSelect = showBulk || showBulkFact
  // Lo seleccionable: en Verificación los aún no verificados; en Facturación
  // todas las filas (la vista ya trae sólo los verificados sin factura).
  const pendientes = isFacturacion ? pagos : pagos.filter(p => !p.validado)
  const allPendingSelected = pendientes.length > 0 && pendientes.every(p => selected.has(p._id))
  const selectedCount = pendientes.filter(p => selected.has(p._id)).length

  const toggleOne = (id: string) => setSelected(prev => {
    const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n
  })
  const toggleAllPending = () => setSelected(prev =>
    allPendingSelected ? new Set() : new Set(pendientes.map(p => p._id))
  )

  const handleBulkValidar = async () => {
    const ids = pendientes.filter(p => selected.has(p._id)).map(p => p._id)
    if (ids.length === 0) return
    setBulkValidating(true)
    try {
      const r = await api.post<{ ok: number; fail: number }>(
        `/api/postgres/pagos-titulares/validar-masivo`,
        { ids, numeroFactura: '', fechaValidacion: getLocalToday() }
      )
      const noun = cuotaTipo === 'inscripcion' ? 'inscripción(es)' : 'pago(s)'
      toast.success(`${r.ok} ${noun} verificado(s)${r.fail ? ` · ${r.fail} con error` : ''}`)
      setBulkModal(false)
      fetchPagos()
    } catch (err) {
      handleApiError(err, 'Error en la aprobación masiva')
    } finally {
      setBulkValidating(false)
    }
  }

  // ── Facturación masiva: un número de factura por pago ───────────────────
  const [bulkFactModal, setBulkFactModal] = useState(false)
  const [bulkFacturas, setBulkFacturas] = useState<Record<string, string>>({})
  const [bulkFacturando, setBulkFacturando] = useState(false)
  // Casilla "Factura ADMIN": todos los pagos del lote salen con ese número, sin
  // tener que escribir uno por uno. Es el único valor que puede repetirse.
  const [bulkComoAdmin, setBulkComoAdmin] = useState(false)
  const filasAFacturar = pendientes.filter(p => selected.has(p._id))
  const numeroDe = (id: string) => (bulkComoAdmin && canFacturarAdmin ? FACTURA_ADMIN : (bulkFacturas[id] || '').trim())
  const numerosLote = filasAFacturar.map(p => numeroDe(p._id))
  const faltanNumeros = numerosLote.filter(n => !n).length
  const repetidos = new Set(
    numerosLote.filter(n => n && !esFacturaAdmin(n)).map(n => n.toUpperCase())
      .filter((n, i, arr) => arr.indexOf(n) !== i)
  )

  // Un archivo (boleta o factura) por pago, leído al subirlo para precargar su número.
  const [bulkDocs, setBulkDocs] = useState<Record<string, DocAdjunto>>({})
  const [bulkLecturas, setBulkLecturas] = useState<Record<string, LecturaEstado>>({})
  const [bulkSubiendo, setBulkSubiendo] = useState<Set<string>>(new Set())
  const bulkLeyendo = Object.values(bulkLecturas).some(l => l.leyendo) || bulkSubiendo.size > 0

  const abrirFacturarMasivo = () => {
    setBulkFacturas({}); setBulkComoAdmin(false); setBulkDocs({}); setBulkLecturas({}); setBulkSubiendo(new Set())
    setBulkFactModal(true)
  }

  const adjuntarEnLote = (p: PagoRow) => elegirArchivo(async (file) => {
    const marcar = (on: boolean) => setBulkSubiendo(prev => { const n = new Set(prev); on ? n.add(p._id) : n.delete(p._id); return n })
    marcar(true)
    try {
      const doc = await subirArchivoDePago(p.idPeople, file)
      setBulkDocs(prev => ({ ...prev, [p._id]: doc }))
      setBulkLecturas(prev => ({ ...prev, [p._id]: { leyendo: true } }))
      marcar(false)
      try {
        const l = await leerDocumentoDePago(p._id, doc.url)
        // No pisa un número que ya se escribió a mano.
        setBulkFacturas(prev => ((prev[p._id] || '').trim() ? prev : { ...prev, [p._id]: l.numeroFactura }))
        setBulkLecturas(prev => ({ ...prev, [p._id]: { leido: l } }))
      } catch (e: any) {
        setBulkLecturas(prev => ({ ...prev, [p._id]: { error: e?.message || 'No se pudo leer' } }))
      }
    } catch (e: any) {
      toast.error(`Error subiendo el archivo de ${p.titular_primerNombre}: ${e?.message || ''}`)
    } finally {
      marcar(false)
    }
  })
  const quitarDeLote = (id: string) => {
    setBulkDocs(prev => { const n = { ...prev }; delete n[id]; return n })
    setBulkLecturas(prev => { const n = { ...prev }; delete n[id]; return n })
  }

  const handleBulkFacturar = async () => {
    if (!filasAFacturar.length || faltanNumeros || repetidos.size || bulkLeyendo) return
    setBulkFacturando(true)
    try {
      const r = await api.post<{ ok: number; fail: number; errores: { id: string; error: string }[] }>(
        `/api/postgres/pagos-titulares/facturar-masivo`,
        {
          items: filasAFacturar.map(p => {
            const doc = bulkDocs[p._id]
            const n = numeroDe(p._id)
            return {
              id: p._id, numeroFactura: n,
              documento: doc ? { url: doc.url, nombre: `Factura ${n} — ${doc.nombre || ''}`.trim(), tipo: doc.tipo } : null,
            }
          }),
        }
      )
      if (r.fail) {
        const nombre = (id: string) => {
          const p = filasAFacturar.find(x => x._id === id)
          return p ? `${p.titular_primerNombre} ${p.titular_primerApellido}`.trim() : id
        }
        toast.error(`${r.ok} facturado(s) · ${r.fail} sin facturar: ${r.errores.map(e => `${nombre(e.id)} (${e.error})`).join('; ')}`, { duration: 10000 })
      } else {
        toast.success(`${r.ok} pago(s) facturado(s)`)
      }
      setBulkFactModal(false)
      fetchPagos()
    } catch (err) {
      handleApiError(err, 'Error en la facturación masiva')
    } finally {
      setBulkFacturando(false)
    }
  }

  const handleGenerarRecibo = async (id: string) => {
    const tid = toast.loading('Generando recibo…')
    try {
      const data = await api.post<{ pdfUrl: string; numeroRecibo: string }>(`/api/postgres/pagos-titulares/${id}/recibo`, {})
      toast.success(`Recibo ${data.numeroRecibo} generado`, { id: tid })
      if (data.pdfUrl) window.open(data.pdfUrl, '_blank', 'noopener,noreferrer')
      fetchPagos()
    } catch (err) {
      toast.dismiss(tid); handleApiError(err, 'Error generando recibo')
    }
  }

  const gestorNombre = (p: PagoRow) => {
    const gr = (p.gestorRecaudo || '').toLowerCase()
    const g = displayUsers.find(u => u._id === p.gestorRecaudo) || displayUsers.find(u => (u.email || '').toLowerCase() === gr)
    // Fallback: en inscripciones el gestor es el asesor (email) → nombre del creador del contrato.
    return g?.nombre || (p.titular_asesorNombre && p.titular_asesorNombre.trim()) || p.gestorRecaudo || ''
  }

  const handleExport = () => {
    if (!pagos.length) { toast.error('No hay pagos para exportar'); return }
    const rows = pagos.map(p => ({
      Titular: `${p.titular_primerNombre} ${p.titular_primerApellido} ${p.titular_segundoApellido ?? ''}`.trim(),
      'Número ID': p.titular_numeroId,
      Contrato: p.titular_contrato || '',
      'Cuota #': p.numCuota ?? '',
      'Fecha Pago': fmtDate(p.fechaPago),
      'Valor Pagado': p.valorPagado ?? 0,
      Descuento: p.descuento ?? 0,
      '# Referencia': p.numeroReferencia || '',
      'Pago Tercero': p.pagoTercero || '',
      [lateralLabel]: isGestor ? gestorNombre(p) : (p.medioPago || ''),
      Validado: p.validado ? 'Sí' : 'No',
      'Fecha Validación': fmtDate(p.fechaValidacion),
      'Validado por': p.validadoPor || '',
      '# Factura': p.numeroFactura || '',
      Plataforma: p.titular_plataforma || '',
    }))
    const columns = (Object.keys(rows[0]) as Array<keyof typeof rows[0]>).map(k => ({ header: String(k), accessor: (row: typeof rows[0]) => row[k] as any }))
    const fileBase = isGestor ? 'centro-validacion-pagos' : 'bancos'
    exportToExcel(rows, columns, `${fileBase}-${isFacturacion ? 'facturacion' : cuotaTipo}-${getLocalToday()}.csv`)
  }

  const countLabel = isFacturacion ? 'Facturación' : cuotaTipo === 'inscripcion' ? 'Inscripciones' : 'Pagos'

  return (
    <div className="max-w-7xl mx-auto p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            {isGestor ? <BanknotesIcon className="h-7 w-7 text-purple-600" /> : <BuildingLibraryIcon className="h-7 w-7 text-purple-600" />}
            {isGestor ? 'Centro de Validación de Pagos' : 'Bancos'}
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            {isGestor ? 'Pagos registrados pendientes de validación por recaudos.' : 'Pagos registrados, consultados por medio de pago.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={handleExport} disabled={!pagos.length || loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-green-600 rounded-md hover:bg-green-700 disabled:opacity-50">
            <ArrowDownTrayIcon className="h-4 w-4" /> Exportar Excel
          </button>
          <button type="button" onClick={() => fetchPagos()} disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-50">
            <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Actualizar
          </button>
        </div>
      </div>

      {/* Pestañas (pipeline: verificar → facturar) */}
      <div className="flex gap-1 border-b border-gray-200">
        {([
          { key: 'pago', label: 'Verificación Pago' },
          { key: 'inscripcion', label: 'Verificación Inscripción' },
          { key: 'facturacion', label: 'Facturación' },
        ] as { key: Tab; label: string }[]).map(t => (
          <button key={t.key} type="button" onClick={() => setTab(t.key)}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition ${tab === t.key ? 'border-purple-600 text-purple-700' : 'border-transparent text-gray-500 hover:text-gray-800 hover:border-gray-300'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Filtros */}
      <div className="bg-white border border-gray-200 rounded-lg p-4 grid grid-cols-1 md:grid-cols-4 lg:grid-cols-8 gap-3 items-end">
        <div className="md:col-span-2">
          <label htmlFor="search" className="block text-xs font-medium text-gray-700">Buscar (titular, ID, contrato)</label>
          <div className="mt-1 relative">
            <MagnifyingGlassIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
            <input id="search" type="text" value={search} onChange={e => setSearch(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleAplicarFiltros() }}
              placeholder="Apellido o nombre del titular..." className="w-full pl-8 pr-3 py-2 border border-gray-300 rounded-md text-sm" />
          </div>
        </div>
        <div>
          <label htmlFor="estado" className="block text-xs font-medium text-gray-700">Estado</label>
          <select id="estado" value={isFacturacion ? '' : estado} onChange={e => setEstado(e.target.value as any)} disabled={isFacturacion}
            title={isFacturacion ? 'En Facturación se muestran los pagos verificados sin factura' : undefined}
            className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm disabled:bg-gray-100 disabled:text-gray-400">
            <option value="">Todos</option>
            <option value="pendiente">Pendientes</option>
            <option value="validado">Validados</option>
          </select>
        </div>
        <div>
          <label htmlFor="lateral" className="block text-xs font-medium text-gray-700">{lateralLabel}</label>
          {isGestor ? (
            <select id="lateral" value={gestorFiltro} onChange={e => setGestorFiltro(e.target.value)} className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm">
              <option value="">Todos</option>
              {displayUsers.filter(u => u.rol === 'RECAUDOS_ASESOR' || u.rol === 'RECAUDOS_JEFE').map(u => (
                <option key={u._id} value={u._id}>{u.nombre} · {ROLE_LABEL[u.rol] || u.rol}</option>
              ))}
            </select>
          ) : (
            <select id="lateral" value={medioFiltro} onChange={e => setMedioFiltro(e.target.value)} className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm">
              <option value="">Todos</option>
              {medios.map(m => (<option key={m} value={m}>{m}</option>))}
            </select>
          )}
        </div>
        <div>
          <label htmlFor="plataformaFiltro" className="block text-xs font-medium text-gray-700">Plataforma</label>
          <select id="plataformaFiltro" value={plataformaFiltro} onChange={e => setPlataformaFiltro(e.target.value)} className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm">
            <option value="">Todas</option>
            {PLATAFORMAS.map(pf => (<option key={pf} value={pf}>{pf}</option>))}
          </select>
        </div>
        <FilialSelect id="filialFiltro" value={filialFiltro} onChange={setFilialFiltro} />
        <div>
          <label htmlFor="fechaInicio" className="block text-xs font-medium text-gray-700">Fecha desde</label>
          <input id="fechaInicio" type="date" value={fechaInicio} onChange={e => setFechaInicio(e.target.value)} className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm" />
        </div>
        <div>
          <label htmlFor="fechaFin" className="block text-xs font-medium text-gray-700">Fecha hasta</label>
          <input id="fechaFin" type="date" value={fechaFin} onChange={e => setFechaFin(e.target.value)} className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm" />
        </div>
        <div className="col-span-full flex items-center justify-end gap-2 pt-2">
          <button type="button" onClick={handleLimpiar} className="px-3 py-1.5 text-xs text-gray-700 border border-gray-300 rounded-md hover:bg-gray-50">Limpiar filtros</button>
          <button type="button" onClick={handleAplicarFiltros} className="px-3 py-1.5 text-xs font-medium text-white bg-purple-600 rounded-md hover:bg-purple-700">Aplicar</button>
        </div>
      </div>

      {/* Tabla */}
      <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-gray-900">
            {countLabel} {estado === 'pendiente' ? 'pendientes' : estado === 'validado' ? 'validados' : ''} ({total})
          </h3>
          <span className="text-xs text-gray-500">Página {page} de {totalPages}</span>
        </div>

        {/* Barra de aprobación masiva (solo con permiso + selección, en Verificación) */}
        {showBulk && selectedCount > 0 && (
          <div className="px-4 py-2 bg-emerald-50 border-b border-emerald-200 flex items-center justify-between flex-wrap gap-2">
            <span className="text-sm font-medium text-emerald-900">{selectedCount} seleccionado(s)</span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setSelected(new Set())}
                className="px-3 py-1.5 text-xs text-gray-700 border border-gray-300 rounded-md bg-white hover:bg-gray-50">Limpiar</button>
              <button type="button" onClick={() => setBulkModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 rounded-md hover:bg-emerald-700">
                <CheckBadgeIcon className="h-4 w-4" /> Verificar seleccionados
              </button>
            </div>
          </div>
        )}

        {/* Barra de facturación masiva (pestaña Facturación, con el permiso de facturar) */}
        {showBulkFact && selectedCount > 0 && (
          <div className="px-4 py-2 bg-purple-50 border-b border-purple-200 flex items-center justify-between flex-wrap gap-2">
            <span className="text-sm font-medium text-purple-900">{selectedCount} seleccionado(s)</span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setSelected(new Set())}
                className="px-3 py-1.5 text-xs text-gray-700 border border-gray-300 rounded-md bg-white hover:bg-gray-50">Limpiar</button>
              <button type="button" onClick={abrirFacturarMasivo}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-purple-600 rounded-md hover:bg-purple-700">
                <DocumentTextIcon className="h-4 w-4" /> Facturar seleccionados
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <p className="p-6 text-sm text-gray-400 italic text-center">Cargando…</p>
        ) : pagos.length === 0 ? (
          <p className="p-6 text-sm text-gray-400 italic text-center">No hay {isFacturacion ? 'pagos por facturar' : countLabel.toLowerCase()} con los filtros seleccionados</p>
        ) : (
          <div className="overflow-x-auto">
            {/*
              Anchos FIJOS por columna. Con `min-w-full` y contenido corto el
              navegador reparte el sobrante entre las columnas angostas (Cuota
              siempre dice "Insc.", # Ref. suele venir vacía) y deja huecos en
              medio mientras Acciones se sale del borde derecho. Fijándolos, el
              espacio sobrante se lo queda Titular, que es el que lo aprovecha.
              En Verificación Inscripción no va Cuota (siempre sería "Insc.") y
              entra Recibo: los anchos se ajustan para que Titular no quede
              aplastado (con la suma anterior le quedaban ~80px).
            */}
            <table className="w-full min-w-[1080px] table-fixed text-sm">
              <colgroup>
                {showSelect && <col style={{ width: 36 }} />}
                <col />{/* Titular — absorbe el sobrante */}
                <col style={{ width: 132 }} />
                <col style={{ width: 92 }} />
                <col style={{ width: 96 }} />
                {!esInscripcion && <col style={{ width: 64 }} />}
                <col style={{ width: 96 }} />
                {esInscripcion && <col style={{ width: 160 }} />}
                <col style={{ width: 168 }} />
                <col style={{ width: esInscripcion ? 196 : 236 }} />
              </colgroup>
              <thead className="bg-gray-50 border-b border-gray-200">
                <tr className="whitespace-nowrap text-xs uppercase tracking-wide">
                  {showSelect && (
                    <th className="px-2 py-2 w-8 text-center">
                      <input type="checkbox" aria-label="Seleccionar todos los pendientes"
                        title={isFacturacion ? 'Seleccionar todos los de esta página' : 'Seleccionar todos los pendientes de esta página'}
                        checked={allPendingSelected} disabled={pendientes.length === 0}
                        onChange={toggleAllPending} />
                    </th>
                  )}
                  <th className="px-2 py-2 text-left font-medium text-gray-600">Titular</th>
                  <th className="px-2 py-2 text-left font-medium text-gray-600">Contrato</th>
                  <th className="px-2 py-2 text-left font-medium text-gray-600">Fecha</th>
                  <th className="px-2 py-2 text-right font-medium text-gray-600">Valor</th>
                  {!esInscripcion && <th className="px-2 py-2 text-center font-medium text-gray-600">Cuota</th>}
                  <th className="px-2 py-2 text-left font-medium text-gray-600"># Ref.</th>
                  {esInscripcion && <th className="px-2 py-2 text-left font-medium text-gray-600">Recibo</th>}
                  <th className="px-2 py-2 text-left font-medium text-gray-600">{lateralLabel}</th>
                  <th className="px-2 py-2 text-right font-medium text-gray-600">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {pagos.map(p => {
                  const titularNombre = `${p.titular_primerNombre} ${p.titular_primerApellido}`.trim()
                  const gr = (p.gestorRecaudo || '').toLowerCase()
                  const g = displayUsers.find(u => u._id === p.gestorRecaudo) || displayUsers.find(u => (u.email || '').toLowerCase() === gr)
                  // Evidencia de dos orígenes: los adjuntos de ESTE pago y la
                  // documentación de la PERSONA. En inscripciones el pago casi
                  // nunca trae adjuntos propios — la evidencia vive en el titular.
                  const docsPago = Array.isArray(p.documentosAdjuntos) ? p.documentosAdjuntos : []
                  const docsTitular = Array.isArray(p.titular_documentacion) ? p.titular_documentacion : []
                  const totalDocs = docsPago.length + docsTitular.length
                  return (
                    <tr key={p._id} className={`hover:bg-gray-50 ${selected.has(p._id) ? (isFacturacion ? 'bg-purple-50/40' : 'bg-emerald-50/40') : ''}`}>
                      {showSelect && (
                        <td className="px-2 py-2 text-center align-top">
                          {isFacturacion || !p.validado ? (
                            <input type="checkbox" aria-label={`Seleccionar pago de ${p.titular_primerNombre}`}
                              checked={selected.has(p._id)} onChange={() => toggleOne(p._id)} />
                          ) : (
                            <CheckBadgeIcon className="h-4 w-4 text-emerald-500 mx-auto" />
                          )}
                        </td>
                      )}
                      <td className="px-2 py-2 align-top">
                        <Link href={`/person/${p.idPeople}?tab=financiera`} target="_blank" rel="noopener noreferrer" title={titularNombre} className="block truncate text-blue-600 hover:underline font-medium">
                          {titularNombre || '—'}
                        </Link>
                        <div className="text-[11px] text-gray-500 truncate">ID {p.titular_numeroId}</div>
                      </td>
                      <td className="px-2 py-2 text-gray-700 align-top whitespace-nowrap">
                        <div>{p.titular_contrato || '—'}</div>
                        {p.pagoTercero && p.pagoTercero.trim() && (
                          <span title={`Pago realizado por: ${p.pagoTercero}${p.idTercero ? ` (ID ${p.idTercero})` : ''}`}
                            className="mt-0.5 inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-sky-100 text-sky-800">
                            Pago tercero
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-gray-900 align-top whitespace-nowrap">{fmtDate(p.fechaPago)}</td>
                      <td className="px-2 py-2 text-right text-gray-900 font-medium align-top whitespace-nowrap">{p.valorPagado ? formatCurrency(p.valorPagado) : '—'}</td>
                      {!esInscripcion && (
                        <td className="px-2 py-2 text-center text-gray-900 font-medium align-top whitespace-nowrap">{p.numCuota === 0 ? 'Insc.' : (p.numCuota ?? '—')}</td>
                      )}
                      <td className="px-2 py-2 text-gray-700 text-xs align-top">
                        <span className="block truncate" title={p.numeroReferencia || ''}>{p.numeroReferencia || '—'}</span>
                      </td>
                      {esInscripcion && (
                        <td className="px-2 py-2 align-top">
                          <ReciboCelda recibo={p.titular_reciboInscripcion || null} valor={p.valorPagado}
                            onAbrir={canVerDocs ? () => setReciboDe(p) : undefined} />
                        </td>
                      )}
                      <td className="px-2 py-2 text-gray-700 align-top">
                        {isGestor ? (
                          g ? (
                            <div className="flex items-start gap-1">
                              <span className="inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-purple-100 text-purple-800 shrink-0">{ROLE_LABEL[g.rol] || g.rol}</span>
                              <span className="text-xs min-w-0 truncate" title={g.nombre}>{g.nombre}</span>
                            </div>
                          ) : p.titular_asesorNombre && p.titular_asesorNombre.trim() ? (
                            // Inscripciones: el gestor guardado es el asesor (email) que creó
                            // el contrato → mostramos su NOMBRE (PEOPLE.asesorCreadorContrato).
                            <div className="flex items-start gap-1">
                              <span className="inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-sky-100 text-sky-800 shrink-0">Comercial</span>
                              <span className="text-xs min-w-0 truncate" title={`${p.titular_asesorNombre}${p.gestorRecaudo ? ` · ${p.gestorRecaudo}` : ''}`}>{p.titular_asesorNombre}</span>
                            </div>
                          ) : <span className="text-xs text-gray-400 italic">{p.gestorRecaudo || '—'}</span>
                        ) : (
                          <span className="text-xs">{p.medioPago || '—'}</span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right align-top">
                        <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                          {canVerDocs && totalDocs > 0 && (
                            <button type="button" onClick={() => setDocsModal({ titular: titularNombre, contrato: p.titular_contrato, numCuota: p.numCuota, docsPago, docsTitular })}
                              title={[
                                docsPago.length ? `${docsPago.length} del pago` : null,
                                docsTitular.length ? `${docsTitular.length} del titular` : null,
                              ].filter(Boolean).join(' · ')}
                              className="inline-flex items-center gap-0.5 px-1.5 py-1 text-xs font-medium text-gray-700 bg-gray-100 rounded hover:bg-gray-200">
                              <PaperClipIcon className="h-3.5 w-3.5" /> {totalDocs}
                            </button>
                          )}
                          {/* Verificación: Editar + Validar (pendientes) */}
                          {!isFacturacion && !p.validado && canEditar && (
                            <button type="button" onClick={() => openEditar(p)} title="Editar pago" className="inline-flex items-center gap-0.5 px-1.5 py-1 text-xs font-medium text-white bg-amber-500 rounded hover:bg-amber-600">
                              <PencilSquareIcon className="h-3.5 w-3.5" /> Editar
                            </button>
                          )}
                          {!isFacturacion && !p.validado && canValidar && (
                            <button type="button" onClick={() => openValidar(p)} title="Verificar pago (pasa a Facturación)" className="inline-flex items-center gap-0.5 px-1.5 py-1 text-xs font-medium text-white bg-green-600 rounded hover:bg-green-700">
                              <CheckBadgeIcon className="h-3.5 w-3.5" /> Validar
                            </button>
                          )}
                          {/* Facturación: Facturar (registra # factura) */}
                          {isFacturacion && canFacturar && (
                            <button type="button" onClick={() => openFacturar(p)} title="Registrar número de factura" className="inline-flex items-center gap-0.5 px-1.5 py-1 text-xs font-medium text-white bg-purple-600 rounded hover:bg-purple-700">
                              <DocumentTextIcon className="h-3.5 w-3.5" /> Facturar
                            </button>
                          )}
                          {p.validado && canRecibo && (
                            <button type="button" onClick={() => handleGenerarRecibo(p._id)} title={p.numeroRecibo ? `Descargar recibo ${p.numeroRecibo}` : 'Generar recibo de pago'} className="inline-flex items-center gap-0.5 px-1.5 py-1 text-xs font-medium text-white bg-indigo-600 rounded hover:bg-indigo-700">
                              <DocumentTextIcon className="h-3.5 w-3.5" /> Recibo
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        {pagos.length > 0 && (
          <div className="px-4 py-3 border-t border-gray-200 flex items-center justify-between text-sm">
            <span className="text-gray-500 text-xs">{((page - 1) * PAGE_SIZE) + 1} – {Math.min(page * PAGE_SIZE, total)} de {total}</span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1 || loading} className="px-3 py-1 text-xs border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-50">Anterior</button>
              <span className="text-xs text-gray-700">Página {page} de {totalPages}</span>
              <button type="button" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page >= totalPages || loading} className="px-3 py-1 text-xs border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-50">Siguiente</button>
            </div>
          </div>
        )}
      </div>

      {/* Modal validar (verificar → pasa a Facturación) */}
      {validateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">✅ Verificar {validateModal.numCuota === 0 ? 'Inscripción' : 'Pago'}</h3>
              <button type="button" onClick={() => setValidateModal(null)} title="Cerrar" className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <p className="text-sm text-gray-600">
              Confirme la verificación del pago{validateModal.numCuota != null ? (validateModal.numCuota === 0 ? ' (inscripción)' : ` (cuota ${validateModal.numCuota})`) : ''}
              {' '}de <strong>{validateModal.titular}</strong>
              {validateModal.medioPago ? <>, con el medio de pago <strong>{validateModal.medioPago}</strong></> : ''}.
              {' '}La fecha de validación quedará registrada hoy y el pago pasará a la pestaña <strong>Facturación</strong>, donde se registrará el número de factura.
            </p>
            <p className="text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">⚠️ UNA VEZ VERIFICADO, EL PAGO NO SE PUEDE EDITAR NI ELIMINAR.</p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button type="button" onClick={() => setValidateModal(null)} disabled={validating} className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">Cancelar</button>
              <button type="button" onClick={handleValidar} disabled={validating} className="px-4 py-2 text-sm font-medium text-white bg-green-600 rounded-lg hover:bg-green-700 disabled:opacity-50">{validating ? 'Verificando…' : 'Verificar Pago'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal facturar (registra # de factura del pago verificado) */}
      {facturarModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">🧾 Facturar {facturarModal.numCuota === 0 ? 'Inscripción' : 'Pago'}</h3>
              <button type="button" onClick={() => { setFacturarModal(null); setFacturaInput(''); setFacturaFile(null) }} title="Cerrar" className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <p className="text-sm text-gray-600">
              Registre el <strong>número de factura</strong> del pago{facturarModal.numCuota != null ? (facturarModal.numCuota === 0 ? ' (inscripción)' : ` (cuota ${facturarModal.numCuota})`) : ''}
              {' '}de <strong>{facturarModal.titular}</strong>. Al facturar, el registro sale de esta cola.
            </p>
            <div>
              <label htmlFor="facturar-input" className="block text-sm font-medium text-gray-700 mb-1"># Factura <span className="text-red-500">*</span></label>
              <input id="facturar-input" type="text" value={facturaInput} onChange={e => setFacturaInput(e.target.value.replace(/[^A-Za-z0-9\-]/g, ''))} autoFocus placeholder="Ej. B-69351 o F-246" className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500" />
              {facturaLectura
                ? <LecturaInfo estado={facturaLectura} />
                : <p className="text-[11px] text-gray-400 mt-1">Al adjuntar la boleta o factura se lee el número solo.</p>}
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-sm font-medium text-gray-700">Boleta o factura <span className="text-gray-400 font-normal">(opcional)</span></label>
                <button type="button" onClick={pickFacturaArchivo} disabled={subiendoFactura || facturando}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-gray-600 rounded-md hover:bg-gray-700 disabled:opacity-50">
                  <PaperClipIcon className="h-4 w-4" /> {subiendoFactura ? 'Subiendo…' : 'Adjuntar'}
                </button>
              </div>
              {facturaFile ? (
                <div className="flex items-center justify-between gap-2 border border-gray-200 rounded-md px-2 py-1.5 bg-gray-50">
                  <span className="text-xs text-gray-700 truncate" title={facturaFile.nombre || ''}>📎 {facturaFile.nombre || 'archivo'}</span>
                  <button type="button" onClick={() => { setFacturaFile(null); setFacturaLectura(null) }} disabled={facturando} title="Quitar archivo" className="text-gray-400 hover:text-red-600"><XMarkIcon className="h-4 w-4" /></button>
                </div>
              ) : (
                <p className="text-xs text-gray-400 italic">Sin archivo adjunto (JPG, PNG, WEBP, HEIC o PDF · máx 20MB).</p>
              )}
            </div>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button type="button" onClick={() => { setFacturarModal(null); setFacturaInput(''); setFacturaFile(null) }} disabled={facturando} className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">Cancelar</button>
              <button type="button" onClick={handleFacturar} disabled={facturando || subiendoFactura || !!facturaLectura?.leyendo || !facturaInput.trim()} className="px-4 py-2 text-sm font-medium text-white bg-purple-600 rounded-lg hover:bg-purple-700 disabled:opacity-50 disabled:cursor-not-allowed">{facturando ? 'Registrando…' : 'Registrar Factura'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal editar pago pendiente */}
      {editModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">✏️ Editar {editModal.numCuota === 0 ? 'Inscripción' : 'Pago'}</h3>
              <button type="button" onClick={() => setEditModal(null)} title="Cerrar" className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <p className="text-sm text-gray-600">Editando el pago de <strong>{editModal.titular}</strong>{editModal.numCuota != null ? (editModal.numCuota === 0 ? ' (inscripción)' : ` (cuota ${editModal.numCuota})`) : ''}.</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="edit-fechaPago" className="block text-sm font-medium text-gray-700 mb-1">Fecha de Pago</label>
                <input id="edit-fechaPago" type="date" value={editForm.fechaPago} onChange={e => setEditForm(f => ({ ...f, fechaPago: e.target.value }))} className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500" />
              </div>
              <div>
                <label htmlFor="edit-numCuota" className="block text-sm font-medium text-gray-700 mb-1"># Cuota</label>
                <input id="edit-numCuota" type="number" min={0} value={editForm.numCuota} onChange={e => setEditForm(f => ({ ...f, numCuota: e.target.value.replace(/[^0-9]/g, '') }))} className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500" />
              </div>
              <div>
                <label htmlFor="edit-valorPagado" className="block text-sm font-medium text-gray-700 mb-1">Valor Pagado</label>
                <input id="edit-valorPagado" type="number" min={0} value={editForm.valorPagado} onChange={e => setEditForm(f => ({ ...f, valorPagado: e.target.value.replace(/[^0-9.]/g, '') }))} className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500" />
              </div>
              <div>
                <label htmlFor="edit-descuento" className="block text-sm font-medium text-gray-700 mb-1">Descuento</label>
                <input id="edit-descuento" type="number" min={0} value={editForm.descuento} onChange={e => setEditForm(f => ({ ...f, descuento: e.target.value.replace(/[^0-9.]/g, '') }))} className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500" />
              </div>
              <div>
                <label htmlFor="edit-medioPago" className="block text-sm font-medium text-gray-700 mb-1">Medio de Pago</label>
                <select id="edit-medioPago" value={editForm.medioPago} onChange={e => setEditForm(f => ({ ...f, medioPago: e.target.value }))} className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm bg-white focus:outline-none focus:ring-purple-500 focus:border-purple-500">
                  <option value="">— Seleccione —</option>
                  {editForm.medioPago && !editMedios.includes(editForm.medioPago) && <option value={editForm.medioPago}>{editForm.medioPago}</option>}
                  {editMedios.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="edit-numeroReferencia" className="block text-sm font-medium text-gray-700 mb-1"># Referencia</label>
                <input id="edit-numeroReferencia" type="text" value={editForm.numeroReferencia} onChange={e => setEditForm(f => ({ ...f, numeroReferencia: e.target.value.replace(/[^A-Za-z0-9\-]/g, '') }))} placeholder="Alfanumérico" className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500" />
              </div>
            </div>
            <p className="text-xs text-gray-500">El saldo se recalcula automáticamente. Solo se pueden editar pagos <strong>pendientes</strong> (no validados).</p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button type="button" onClick={() => setEditModal(null)} disabled={editing} className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">Cancelar</button>
              <button type="button" onClick={handleEditar} disabled={editing} className="px-4 py-2 text-sm font-medium text-white bg-amber-500 rounded-lg hover:bg-amber-600 disabled:opacity-50">{editing ? 'Guardando…' : 'Guardar Cambios'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal aprobación masiva */}
      {bulkModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">✅ Verificar {selectedCount} {cuotaTipo === 'inscripcion' ? 'inscripción(es)' : 'pago(s)'}</h3>
              <button type="button" onClick={() => !bulkValidating && setBulkModal(false)} title="Cerrar" className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <p className="text-sm text-gray-600">
              Se verificarán <strong>{selectedCount}</strong> {cuotaTipo === 'inscripcion' ? 'inscripción(es)' : 'pago(s)'} seleccionado(s).
              La fecha de validación quedará registrada hoy y pasarán a la pestaña <strong>Facturación</strong>.
            </p>
            <p className="text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">⚠️ UNA VEZ VERIFICADOS, LOS PAGOS NO SE PUEDEN EDITAR NI ELIMINAR.</p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button type="button" onClick={() => setBulkModal(false)} disabled={bulkValidating} className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">Cancelar</button>
              <button type="button" onClick={handleBulkValidar} disabled={bulkValidating} className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-50">{bulkValidating ? 'Verificando…' : `Verificar ${selectedCount}`}</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal facturación masiva — cada pago con SU número de factura */}
      {bulkFactModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-2xl w-full p-6 space-y-4 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">Facturar {filasAFacturar.length} pago(s)</h3>
              <button type="button" onClick={() => !bulkFacturando && setBulkFactModal(false)} title="Cerrar" className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <p className="text-sm text-gray-600">
              Escribe el número de factura de cada pago, o adjunta su boleta o factura con 📎 y el número se lee solo.
              Cada uno lleva el suyo; al confirmar salen de la pestaña <strong>Facturación</strong>. El saldo no cambia.
            </p>
            {canFacturarAdmin && (
              <label className={`flex items-start gap-2 text-sm rounded-lg border px-3 py-2 cursor-pointer ${bulkComoAdmin ? 'border-purple-300 bg-purple-50 text-purple-900' : 'border-gray-200 text-gray-700'}`}>
                <input type="checkbox" className="mt-0.5" checked={bulkComoAdmin} disabled={bulkFacturando}
                  onChange={e => setBulkComoAdmin(e.target.checked)} />
                <span>
                  <strong>Marcar todos como factura {FACTURA_ADMIN}</strong> — los {filasAFacturar.length} pago(s) quedan con
                  el número <strong>{FACTURA_ADMIN}</strong>, sin escribirlo uno por uno.
                </span>
              </label>
            )}
            <div className="overflow-y-auto border border-gray-200 rounded-lg divide-y divide-gray-100">
              {filasAFacturar.map((p, idx) => {
                const valor = numeroDe(p._id)
                const repetido = !!valor && repetidos.has(valor.toUpperCase())
                return (
                  <div key={p._id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-gray-900 truncate">{`${p.titular_primerNombre} ${p.titular_primerApellido}`.trim()}</div>
                      <div className="text-xs text-gray-500 tabular-nums">
                        {p.titular_contrato || '—'} · {p.numCuota === 0 ? 'Insc.' : `Cuota ${p.numCuota ?? '—'}`} · {p.valorPagado ? formatCurrency(p.valorPagado) : '—'}
                      </div>
                    </div>
                    <div className="w-56">
                      <div className="flex items-center gap-1.5">
                        <input type="text" value={bulkComoAdmin ? FACTURA_ADMIN : (bulkFacturas[p._id] || '')} autoFocus={idx === 0 && !bulkComoAdmin}
                          onChange={e => setBulkFacturas(prev => ({ ...prev, [p._id]: e.target.value.replace(/[^A-Za-z0-9\-]/g, '') }))}
                          placeholder="N.º de factura" aria-label={`Número de factura de ${p.titular_primerNombre}`}
                          disabled={bulkFacturando || bulkComoAdmin}
                          className={`min-w-0 flex-1 px-2 py-1.5 text-sm border rounded-md focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:bg-gray-50 ${repetido ? 'border-red-400 bg-red-50' : 'border-gray-300'}`} />
                        <button type="button" onClick={() => adjuntarEnLote(p)} disabled={bulkFacturando || bulkSubiendo.has(p._id)}
                          title={bulkDocs[p._id] ? 'Reemplazar la boleta o factura' : 'Adjuntar la boleta o factura (se lee el número)'}
                          aria-label={`Adjuntar documento de ${p.titular_primerNombre}`}
                          className={`shrink-0 p-1.5 rounded-md border disabled:opacity-50 ${bulkDocs[p._id] ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-gray-300 text-gray-600 hover:bg-gray-50'}`}>
                          {bulkSubiendo.has(p._id) ? <ArrowPathIcon className="h-4 w-4 animate-spin" /> : <PaperClipIcon className="h-4 w-4" />}
                        </button>
                      </div>
                      {repetido && <p className="text-[11px] text-red-600 mt-0.5">Número repetido</p>}
                      {bulkDocs[p._id] && (
                        <div className="flex items-center justify-between gap-1 mt-1">
                          <span className="text-[11px] text-gray-600 truncate" title={bulkDocs[p._id].nombre || ''}>📎 {bulkDocs[p._id].nombre || 'archivo'}</span>
                          <button type="button" onClick={() => quitarDeLote(p._id)} disabled={bulkFacturando} title="Quitar archivo" className="text-gray-400 hover:text-red-600"><XMarkIcon className="h-3.5 w-3.5" /></button>
                        </div>
                      )}
                      <LecturaInfo estado={bulkLecturas[p._id]} />
                    </div>
                  </div>
                )
              })}
            </div>
            {(faltanNumeros > 0 || repetidos.size > 0) && (
              <p className="text-xs text-amber-700">
                {faltanNumeros > 0 ? `Falta el número de ${faltanNumeros} pago(s).` : ''}
                {faltanNumeros > 0 && repetidos.size > 0 ? ' ' : ''}
                {repetidos.size > 0 ? 'Hay números de factura repetidos.' : ''}
              </p>
            )}
            <div className="flex items-center justify-end gap-3 pt-1">
              <button type="button" onClick={() => setBulkFactModal(false)} disabled={bulkFacturando} className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">Cancelar</button>
              <button type="button" onClick={handleBulkFacturar}
                disabled={bulkFacturando || bulkLeyendo || faltanNumeros > 0 || repetidos.size > 0 || filasAFacturar.length === 0}
                className="px-4 py-2 text-sm font-medium text-white bg-purple-600 rounded-lg hover:bg-purple-700 disabled:opacity-50">
                {bulkFacturando ? 'Facturando…' : `Facturar ${filasAFacturar.length}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Recibo de inscripción — el mismo modal del contrato, en modo revisión */}
      <DocumentosReciboModal
        open={!!reciboDe}
        personId={reciboDe?.idPeople || null}
        subtitulo={reciboDe ? `${reciboDe.titular_primerNombre} ${reciboDe.titular_primerApellido} · Contrato ${reciboDe.titular_contrato || ''}` : undefined}
        onClose={() => { setReciboDe(null); fetchPagos() }}
        revision
      />

      {/* Modal documentos */}
      {docsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">📎 Documentos</h3>
              <button type="button" onClick={() => setDocsModal(null)} title="Cerrar" className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <p className="text-sm text-gray-600">
              <strong>{docsModal.titular}</strong>
              {docsModal.contrato ? ` · ${docsModal.contrato}` : ''}
              {docsModal.numCuota != null ? ` · ${docsModal.numCuota === 0 ? 'inscripción' : `cuota ${docsModal.numCuota}`}` : ''}
            </p>
            <div className="space-y-4 max-h-[60vh] overflow-y-auto">
              <section>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">
                  Del pago ({docsModal.docsPago.length})
                </h4>
                <DocsList docs={docsModal.docsPago} vacio="Este pago no tiene adjuntos propios." />
              </section>
              <section>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">
                  Del titular ({docsModal.docsTitular.length})
                </h4>
                <DocsList docs={docsModal.docsTitular} vacio="El titular no tiene documentación cargada." />
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
