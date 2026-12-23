'use client'

import { useEffect, useMemo, useState } from 'react'
import { AcademicoPermission } from '@/types/permissions'
import { usePermissions } from '@/hooks/usePermissions'

/**
 * Académico › Sesiones › Suspende Sesión › pestaña "Receso".
 *
 * Período sin clases regulares para las campañas, cursos y salones elegidos. Cada
 * dimensión pide "Todas/Todos" o marcar opciones (vacío NO vale: un receso global
 * jamás se aplica por accidente). Registrar es rápido; la recolocación va curso por
 * curso con barra de avance y es reintentable.
 */

interface CursoOpt { _id: string; campaign: string; tipoCurso: string; salon: string | null; horarioCurso: string; guiaId: string | null }
interface GuiaOpt { _id: string; nombreCompleto: string }
interface CursoReceso {
  cursoCampaignId: string; curso: string; horarioCurso: string; guiaNombre: string | null
  clasesEnPeriodo: number; conRegistro: number; alumnos: number
  ultimaSesionAntes: string | null; sesionesTotal: number; fechas: string[]
}
interface Registrado { _id: string; motivo: string; desde: string; hasta: string; cursos: number; activo: boolean; realizadoPorNombre: string | null; realizadoPor: string | null }
interface Resultado { cursoCampaignId: string; curso: string; ultimaSesionAntes: string | null; ultimaSesionDespues: string | null; sesionesAntes: number; sesionesDespues: number; conRegistro: number; error?: string }

const fmt = (d: string | null) => { if (!d) return '—'; const [y, m, dd] = d.slice(0, 10).split('-'); return `${dd}-${m}-${y}` }
const hoy = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date())

/** Lista de casillas con "Todos" + opciones. */
function Marcador({ titulo, todos, setTodos, opciones, sel, setSel }: {
  titulo: string; todos: boolean; setTodos: (v: boolean) => void
  opciones: { valor: string; etiqueta: string }[]; sel: string[]; setSel: (v: string[]) => void
}) {
  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-1">{titulo} *</label>
      <div className="border border-gray-300 rounded-lg p-2 h-40 overflow-y-auto bg-white text-sm">
        <label className="flex items-center gap-2 font-medium pb-1 mb-1 border-b border-gray-100">
          <input type="checkbox" checked={todos} onChange={e => { setTodos(e.target.checked); if (e.target.checked) setSel([]) }} />
          {titulo === 'Curso' ? 'Todos los cursos' : titulo === 'Salón' ? 'Todos los salones' : 'Todas las campañas'}
        </label>
        {opciones.map(o => (
          <label key={o.valor} className={`flex items-center gap-2 py-0.5 ${todos ? 'text-gray-400' : ''}`}>
            <input type="checkbox" disabled={todos} checked={sel.includes(o.valor)}
              onChange={e => setSel(e.target.checked ? [...sel, o.valor] : sel.filter(x => x !== o.valor))} />
            {o.etiqueta}
          </label>
        ))}
      </div>
    </div>
  )
}

export default function RecesoTab() {
  const { hasPermission, isRole } = usePermissions()
  const puede = hasPermission(AcademicoPermission.SUSPENDER_SESIONES_RECESO) || isRole('SUPER_ADMIN') || isRole('ADMIN')

  const [cursosOpt, setCursosOpt] = useState<CursoOpt[]>([])
  const [guiasOpt, setGuiasOpt] = useState<GuiaOpt[]>([])
  const [campanias, setCampanias] = useState<string[]>([])

  const [todasCamp, setTodasCamp] = useState(false); const [camp, setCamp] = useState<string[]>([])
  const [todosCur, setTodosCur] = useState(false); const [cur, setCur] = useState<string[]>([])
  const [todosSal, setTodosSal] = useState(false); const [sal, setSal] = useState<string[]>([])
  const [guias, setGuias] = useState<string[]>([])
  const [desde, setDesde] = useState(''); const [hasta, setHasta] = useState('')

  const [preview, setPreview] = useState<{ cursos: CursoReceso[]; sinClases: number } | null>(null)
  const [motivo, setMotivo] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [cargando, setCargando] = useState(false)
  const [progreso, setProgreso] = useState<{ hechos: number; total: number } | null>(null)
  const [resultados, setResultados] = useState<Resultado[] | null>(null)
  const [registrados, setRegistrados] = useState<Registrado[]>([])

  const cargarRegistrados = () =>
    fetch('/api/postgres/academic/receso').then(r => r.json()).then(j => setRegistrados(j.recesos || [])).catch(() => {})

  useEffect(() => {
    fetch('/api/postgres/academic/suspender-sesiones?opciones=1').then(r => r.json()).then(j => {
      setCursosOpt((j.opciones?.cursos || []).filter((c: CursoOpt) => c.tipoCurso !== 'IMPULSA'))
      setGuiasOpt(j.opciones?.guias || [])
      setCampanias(j.opciones?.campanias || [])
    }).catch(() => setMsg('No se pudieron cargar los filtros'))
    cargarRegistrados()
  }, [])

  const tipos = useMemo(() => Array.from(new Set(cursosOpt.map(c => c.tipoCurso))), [cursosOpt])
  const salonesOpc = useMemo(() => cursosOpt.filter(c =>
    (todasCamp || camp.includes(c.campaign)) && (todosCur || cur.includes(c.tipoCurso))
    && (guias.length === 0 || (c.guiaId && guias.includes(c.guiaId)))
  ), [cursosOpt, todasCamp, camp, todosCur, cur, guias])

  const filtro = () => ({
    todasCampanias: todasCamp, campanias: camp, todosCursos: todosCur, cursos: cur,
    todosSalones: todosSal, salones: sal, guias,
  })

  const verImpacto = async () => {
    setMsg(null); setPreview(null); setResultados(null); setCargando(true)
    try {
      const j = await fetch('/api/postgres/academic/receso', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filtro: filtro(), desde, hasta }),
      }).then(r => r.json())
      if (j.error) throw new Error(j.error)
      setPreview({ cursos: j.cursos || [], sinClases: j.sinClases || 0 })
      if (!(j.cursos || []).length) setMsg('Ningún curso del alcance tiene clases en ese período.')
    } catch (e: any) { setMsg(e?.message || 'Error al calcular el impacto') } finally { setCargando(false) }
  }

  const post = (body: any) => fetch('/api/postgres/academic/receso/aplicar', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then(r => r.json())

  /** Recoloca curso por curso, con barra de avance. */
  const recolocarTodos = async (cursos: { cursoCampaignId: string; curso: string }[]) => {
    const out: Resultado[] = []
    setProgreso({ hechos: 0, total: cursos.length })
    for (const c of cursos) {
      try {
        const j = await post({ accion: 'recolocar', cursoCampaignId: c.cursoCampaignId })
        out.push(j.resultado || { cursoCampaignId: c.cursoCampaignId, curso: c.curso, ultimaSesionAntes: null, ultimaSesionDespues: null, sesionesAntes: 0, sesionesDespues: 0, conRegistro: 0, error: j.error || 'Sin respuesta' })
      } catch (e: any) {
        out.push({ cursoCampaignId: c.cursoCampaignId, curso: c.curso, ultimaSesionAntes: null, ultimaSesionDespues: null, sesionesAntes: 0, sesionesDespues: 0, conRegistro: 0, error: e?.message || 'Error de red' })
      }
      setProgreso({ hechos: out.length, total: cursos.length })
    }
    setProgreso(null); setResultados(out)
  }

  const aplicar = async () => {
    if (!preview || !motivo.trim()) return
    if (!confirm(`¿Aplicar el receso del ${fmt(desde)} al ${fmt(hasta)} a ${preview.cursos.length} curso(s)?\n\nLas sesiones se corren al final de cada curso.`)) return
    setCargando(true); setMsg(null)
    try {
      const j = await post({ accion: 'crear', filtro: filtro(), desde, hasta, motivo })
      if (j.error) throw new Error(j.error)
      setPreview(null); setMotivo('')
      await recolocarTodos(j.cursos || [])
      cargarRegistrados()
    } catch (e: any) { setMsg(e?.message || 'Error al aplicar el receso') } finally { setCargando(false) }
  }

  const deshacer = async (r: Registrado) => {
    if (!confirm(`¿Deshacer el receso del ${fmt(r.desde)} al ${fmt(r.hasta)}?\n\nLas clases de las fechas futuras vuelven a dictarse y cada curso se recorta al final.`)) return
    setCargando(true); setMsg(null)
    try {
      const j = await post({ accion: 'deshacer', recesoId: r._id })
      if (j.error) throw new Error(j.error)
      await recolocarTodos(j.cursos || [])
      cargarRegistrados()
    } catch (e: any) { setMsg(e?.message || 'Error al deshacer') } finally { setCargando(false) }
  }
  return (
    <div className="space-y-6">
      <div className="card">
        <h1 className="text-2xl font-bold text-gray-900">🏖️ Receso</h1>
        <p className="text-sm text-gray-500 mt-1">
          Define un período <strong>sin clases regulares</strong> para las campañas, cursos y salones que elijas. Cada sesión
          del período <strong>se corre al final de su curso</strong> y se conserva el número total de clases. No afecta a
          IMPULSA, talleres, olimpiadas ni nivelaciones, ni a las clases que ya empezaron.
        </p>
      </div>

      <div className="card">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Marcador titulo="Campaña" todos={todasCamp} setTodos={setTodasCamp}
            opciones={campanias.map(c => ({ valor: c, etiqueta: c }))} sel={camp} setSel={v => { setCamp(v); setSal([]) }} />
          <Marcador titulo="Curso" todos={todosCur} setTodos={setTodosCur}
            opciones={tipos.map(t => ({ valor: t, etiqueta: t }))} sel={cur} setSel={v => { setCur(v); setSal([]) }} />
          <Marcador titulo="Salón" todos={todosSal} setTodos={setTodosSal}
            opciones={salonesOpc.map(c => ({ valor: c._id, etiqueta: `${c.campaign} · ${c.tipoCurso} · Salón ${c.salon || '—'} — ${c.horarioCurso}` }))}
            sel={sal} setSel={setSal} />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-4">
          <div className="md:col-span-2">
            <label className="block text-sm font-medium text-gray-700 mb-1">Guía(s) (opcional)</label>
            <select multiple className="input-field h-20" value={guias}
              onChange={e => { setGuias(Array.from(e.target.selectedOptions).map(o => o.value)); setSal([]) }}>
              {guiasOpt.map(g => <option key={g._id} value={g._id}>{g.nombreCompleto}</option>)}
            </select>
            <p className="text-[11px] text-gray-400 mt-1">Vacío = sin filtrar por guía</p>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Fecha (desde) *</label>
            <input type="date" className="input-field" min={hoy()} value={desde} onChange={e => setDesde(e.target.value)} />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Hasta *</label>
            <input type="date" className="input-field" min={desde || hoy()} value={hasta} onChange={e => setHasta(e.target.value)} />
          </div>
        </div>
        <div className="flex gap-2 mt-4">
          <button onClick={verImpacto} disabled={cargando || !desde || !hasta} className="btn-primary disabled:opacity-50">
            {cargando && !progreso ? 'Calculando…' : 'Ver impacto'}
          </button>
        </div>
        {msg && <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2 mt-3">{msg}</p>}
      </div>

      {preview && preview.cursos.length > 0 && (
        <div className="card">
          <h2 className="font-semibold text-gray-900 mb-1">Impacto: {preview.cursos.length} curso(s)</h2>
          <p className="text-xs text-gray-500 mb-3">
            {preview.cursos.reduce((a, c) => a + c.clasesEnPeriodo, 0)} clases se suspenden ·{' '}
            {preview.cursos.reduce((a, c) => a + c.alumnos, 0)} alumnos
            {preview.sinClases > 0 && ` · ${preview.sinClases} curso(s) del alcance no tienen clases en el período y no se tocan`}
          </p>
          <div className="overflow-x-auto max-h-80 overflow-y-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50 sticky top-0"><tr className="text-left text-xs uppercase tracking-wide text-gray-500">
                <th className="px-3 py-2">Curso</th><th className="px-3 py-2">Horario</th><th className="px-3 py-2">Guía</th>
                <th className="px-3 py-2 text-right">Clases en el período</th><th className="px-3 py-2 text-right">Alumnos</th>
                <th className="px-3 py-2">Última sesión hoy</th><th className="px-3 py-2 text-right">Con registro</th>
              </tr></thead>
              <tbody className="divide-y divide-gray-100">
                {preview.cursos.map(c => (
                  <tr key={c.cursoCampaignId}>
                    <td className="px-3 py-2">{c.curso}</td><td className="px-3 py-2">{c.horarioCurso}</td>
                    <td className="px-3 py-2">{c.guiaNombre || <span className="text-gray-400">Sin asignar</span>}</td>
                    <td className="px-3 py-2 text-right">{c.clasesEnPeriodo}</td><td className="px-3 py-2 text-right">{c.alumnos}</td>
                    <td className="px-3 py-2">{fmt(c.ultimaSesionAntes)}</td>
                    <td className="px-3 py-2 text-right">{c.conRegistro > 0 ? <span className="badge bg-amber-100 text-amber-800">{c.conRegistro}</span> : 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.cursos.some(c => c.conRegistro > 0) && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2 mt-3">
              ⚠️ Las clases que ya tienen asistencia o registro <strong>no se moverán</strong>: quedan en su fecha; revísalas a mano.
            </p>
          )}
          {puede ? (
            <div className="mt-4">
              <label className="block text-sm font-medium text-gray-700 mb-1">Motivo *</label>
              <textarea value={motivo} onChange={e => setMotivo(e.target.value)} rows={2} className="input-field"
                placeholder="Ej: Receso de verano 2027" />
              <div className="flex justify-end mt-3">
                <button onClick={aplicar} disabled={cargando || !motivo.trim()}
                  className="px-4 py-2 text-sm font-medium text-white bg-red-600 rounded-md hover:bg-red-700 disabled:opacity-50">
                  Aplicar receso
                </button>
              </div>
            </div>
          ) : <p className="text-xs text-gray-500 mt-3">No tienes permiso para aplicar recesos.</p>}
        </div>
      )}

      {progreso && (
        <div className="card">
          <p className="text-sm font-medium text-gray-900 mb-2">Recolocando cursos… {progreso.hechos} de {progreso.total}</p>
          <div className="h-3 bg-gray-100 rounded-full overflow-hidden">
            <div className="h-full bg-primary-600 transition-all" style={{ width: `${(progreso.hechos / Math.max(1, progreso.total)) * 100}%` }} />
          </div>
          <p className="text-xs text-gray-500 mt-2">No cierres esta pestaña. Si algo falla, el receso queda registrado y se puede reintentar.</p>
        </div>
      )}

      {resultados && (
        <div className="card">
          <h2 className="font-semibold text-gray-900 mb-2">
            Resultado: {resultados.filter(r => !r.error).length} curso(s) recolocados
            {resultados.some(r => r.error) && <span className="text-red-600"> · {resultados.filter(r => r.error).length} con error</span>}
          </h2>
          <div className="space-y-2 max-h-80 overflow-y-auto">
            {resultados.map(r => (
              <div key={r.cursoCampaignId} className={`border rounded-lg p-2 text-sm ${r.error ? 'border-red-200 bg-red-50' : 'border-emerald-200 bg-emerald-50'}`}>
                <p className="font-medium text-gray-900">{r.curso}</p>
                {r.error ? <p className="text-red-700">❌ {r.error}</p> : (
                  <p className="text-gray-700 text-xs">
                    Fin del curso {fmt(r.ultimaSesionAntes)} → {fmt(r.ultimaSesionDespues)} · Clases {r.sesionesAntes} → {r.sesionesDespues}
                    {r.conRegistro > 0 && <span className="text-amber-700"> · ⚠️ {r.conRegistro} con registro sin mover</span>}
                  </p>
                )}
              </div>
            ))}
          </div>
          {resultados.some(r => r.error) && (
            <div className="flex justify-end mt-3">
              <button className="btn-secondary" onClick={() => recolocarTodos(resultados.filter(r => r.error))}>Reintentar los que fallaron</button>
            </div>
          )}
        </div>
      )}

      {registrados.length > 0 && (
        <div className="card">
          <h2 className="font-semibold text-gray-900 mb-3">Recesos registrados</h2>
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50"><tr className="text-left text-xs uppercase tracking-wide text-gray-500">
              <th className="px-3 py-2">Período</th><th className="px-3 py-2">Cursos</th><th className="px-3 py-2">Motivo</th>
              <th className="px-3 py-2">Registró</th><th className="px-3 py-2">Estado</th><th className="px-3 py-2"></th>
            </tr></thead>
            <tbody className="divide-y divide-gray-100">
              {registrados.map(r => (
                <tr key={r._id}>
                  <td className="px-3 py-2 whitespace-nowrap">{fmt(r.desde)} → {fmt(r.hasta)}</td>
                  <td className="px-3 py-2">{r.cursos}</td>
                  <td className="px-3 py-2 text-gray-600">{r.motivo}</td>
                  <td className="px-3 py-2 text-xs text-gray-500">{r.realizadoPorNombre || r.realizadoPor || '—'}</td>
                  <td className="px-3 py-2">{r.activo ? <span className="badge bg-emerald-100 text-emerald-800">Vigente</span> : <span className="badge bg-gray-100 text-gray-600">Deshecho</span>}</td>
                  <td className="px-3 py-2 text-right">
                    {puede && r.activo && r.hasta.slice(0, 10) >= hoy() && (
                      <button onClick={() => deshacer(r)} disabled={cargando}
                        className="text-xs px-3 py-1 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">Deshacer</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
