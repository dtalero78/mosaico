'use client'

import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { Student } from '@/types'

interface StudentWhatsAppProps {
  student: Student
}

type Destino = 'APODERADO' | 'ESTUDIANTE'
interface Enviado { cuando: string; destino: string; telefono: string; texto: string; ok: boolean }

const soloDigitos = (v: unknown) => String(v ?? '').replace(/\D/g, '')

export default function StudentWhatsApp({ student }: StudentWhatsAppProps) {
  const s = student as any
  const apoderadoTel = soloDigitos(s.apoderadoTelefono)
  const alumnoTel = soloDigitos(s.celular)
  const tieneApoderado = apoderadoTel.length >= 10
  const [destino, setDestino] = useState<Destino>(tieneApoderado ? 'APODERADO' : 'ESTUDIANTE')
  const [mensaje, setMensaje] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [enviados, setEnviados] = useState<Enviado[]>([])

  const nombreAlumno = `${student.primerNombre || ''} ${student.primerApellido || ''}`.trim()
  const aApoderado = destino === 'APODERADO'
  const telefono = aApoderado ? apoderadoTel : alumnoTel
  const nombreDestino = aApoderado ? (s.apoderado || 'Apoderado') : nombreAlumno
  const saludo = aApoderado ? (String(s.apoderado || '').trim().split(' ')[0] || 'Hola') : (student.primerNombre || '')
  
  const rapidos = useMemo(() => [
    { t: 'Recordatorio de Clase', d: 'Enviar recordatorio sobre la próxima clase programada',
      m: `Hola ${saludo}, le recordamos que ${aApoderado ? student.primerNombre : 'tienes'} ${aApoderado ? 'tiene' : ''} una clase próxima en MOSAICO. ¡Los esperamos!`.replace(/\s+/g, ' ') },
    { t: 'Información de Progreso', d: 'Enviar actualización sobre el progreso académico',
      m: `Hola ${saludo}, le compartimos una actualización del progreso académico ${aApoderado ? `de ${student.primerNombre}` : 'tuyo'} en MOSAICO. Ante cualquier duda, estamos atentos.` },
    { t: 'Material de Estudio', d: 'Compartir material complementario para el nivel actual',
      m: `Hola ${saludo}, le compartimos material de estudio para reforzar los temas vistos en clase ${aApoderado ? `por ${student.primerNombre}` : ''}.`.replace(/\s+/g, ' ') },
    { t: 'Felicitaciones', d: 'Enviar mensaje de felicitación por logros alcanzados',
      m: `¡Felicitaciones ${saludo}! ${aApoderado ? `${student.primerNombre} ha tenido` : 'Has tenido'} un excelente avance en MOSAICO. ¡Sigan así!` },
  ], [saludo, aApoderado, student.primerNombre])

  const enviar = async () => {
    const texto = mensaje.trim()
    if (!texto) return toast.error('Escribe el mensaje')
    if (telefono.length < 10) return toast.error(`${aApoderado ? 'El apoderado' : 'El estudiante'} no tiene un celular válido registrado`)
    if (!window.confirm(`Se enviará este WhatsApp a ${nombreDestino} (${telefono}). ¿Confirmas?`)) return
    setEnviando(true)
    let ok = false
    try {
      const r = await fetch('/api/wix/sendWhatsApp', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toNumber: telefono, messageBody: texto }),
      })
      const j = await r.json().catch(() => ({}))
      ok = r.ok && j?.success !== false
      if (!ok) throw new Error(j?.error || 'No se pudo enviar el mensaje')
      toast.success('Mensaje enviado por WhatsApp')
      setMensaje('')
    } catch (e: any) {
      toast.error(e?.message || 'Error al enviar')
    } finally {
      setEnviando(false)
      setEnviados(prev => [{ cuando: new Date().toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' }),
        destino: aApoderado ? `Apoderado — ${nombreDestino}` : `Estudiante — ${nombreDestino}`, telefono, texto, ok }, ...prev])
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-medium text-gray-900 mb-4">💬 Destinatario del WhatsApp</h3>
        <div className="bg-green-50 border border-green-200 rounded-lg p-6 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer bg-white ${aApoderado ? 'border-green-500 ring-1 ring-green-500' : 'border-gray-200'} ${tieneApoderado ? '' : 'opacity-60'}`}>
              <input type="radio" name="destino" className="mt-1" checked={aApoderado} disabled={!tieneApoderado} onChange={() => setDestino('APODERADO')} />
              <span className="text-sm">
                <span className="block font-medium text-gray-900">Apoderado</span>
                <span className="block text-gray-700">{s.apoderado || '— sin apoderado registrado —'}</span>
                <span className="block text-gray-500">{apoderadoTel ? `Celular: ${apoderadoTel}` : 'Sin celular válido'}</span>
              </span>
            </label>
            <label className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer bg-white ${!aApoderado ? 'border-green-500 ring-1 ring-green-500' : 'border-gray-200'}`}>
              <input type="radio" name="destino" className="mt-1" checked={!aApoderado} onChange={() => setDestino('ESTUDIANTE')} />
              <span className="text-sm">
                <span className="block font-medium text-gray-900">Estudiante</span>
                <span className="block text-gray-700">{nombreAlumno}</span>
                <span className="block text-gray-500">{alumnoTel ? `Celular: ${alumnoTel}` : 'Sin celular válido'}</span>
              </span>
            </label>
          </div>
          <p className="text-xs text-gray-600">Documento: {student.numeroId}</p>
        </div>
      </div>

      <div>
        <h3 className="text-lg font-medium text-gray-900 mb-4">📱 Mensajes Rápidos</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {rapidos.map(r => (
            <button key={r.t} type="button" onClick={() => setMensaje(r.m)}
              className="p-4 text-left border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors">
              <div className="font-medium text-gray-900">{r.t}</div>
              <div className="text-sm text-gray-500 mt-1">{r.d}</div>
            </button>
          ))}
        </div>
        <p className="text-xs text-gray-500 mt-2">Al elegir uno, el texto se carga abajo y puedes editarlo antes de enviar.</p>
      </div>

      <div>
        <h3 className="text-lg font-medium text-gray-900 mb-4">✏️ Mensaje</h3>
        <label htmlFor="custom-message" className="block text-sm font-medium text-gray-700">
          Para: <b>{aApoderado ? 'Apoderado' : 'Estudiante'}</b> {telefono ? `(${telefono})` : ''}
        </label>
        <textarea id="custom-message" rows={4} className="input-field mt-1" value={mensaje}
          onChange={e => setMensaje(e.target.value.slice(0, 1000))} placeholder="Escribe tu mensaje aquí..." />
        <div className="flex items-center gap-3 mt-3">
          <button type="button" className="btn-primary disabled:opacity-50" disabled={enviando || !mensaje.trim() || telefono.length < 10} onClick={enviar}>
            {enviando ? 'Enviando…' : '📤 Enviar WhatsApp'}
          </button>
          <span className="text-xs text-gray-400">{mensaje.length}/1000</span>
        </div>
      </div>

      {enviados.length > 0 && (
        <div>
          <h3 className="text-lg font-medium text-gray-900 mb-4">📋 Enviados en esta sesión</h3>
          <div className="space-y-3">
            {enviados.map((e, i) => (
              <div key={i} className="bg-white border border-gray-200 rounded-lg p-4">
                <div className="flex justify-between items-start gap-3">
                  <div>
                    <div className="font-medium text-gray-900 text-sm">{e.destino} · {e.telefono}</div>
                    <div className="text-sm text-gray-600 mt-1 whitespace-pre-wrap">{e.texto}</div>
                  </div>
                  <div className="text-xs text-gray-400">{e.cuando}</div>
                </div>
                <span className={`mt-2 inline-block text-xs px-2 py-0.5 rounded-full ${e.ok ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>{e.ok ? 'Enviado' : 'Falló'}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
