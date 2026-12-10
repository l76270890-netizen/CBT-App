import { useState, useEffect, useMemo } from 'react'
import { useAuth } from '../context/AuthContext'
import { BarChart3, Trophy, Clock, Target, Trash2, RotateCcw, Award, Calendar } from 'lucide-react'
import './PracticeHistory.css'
import { apiRequest, asArray } from '../api'
import { offlineDb } from '../offline/db'

type HistoryItem = { id: string; title: string; date: string; score: number; total: number; duration: string; status: string; mode?: string; subject?: string; clientAttemptId?: string; local?: boolean }

function localHistoryRows(): Promise<HistoryItem[]> {
  return offlineDb.attempts.toArray().then(rows => rows.filter(row => row.mode !== 'study').map(row => ({
    id: `local-${row.id}`,
    title: row.examTitle || row.subject || 'Exam',
    date: row.completedAt,
    score: row.score,
    total: row.total,
    duration: row.duration,
    status: row.total > 0 && row.score / row.total >= 0.5 ? 'Passed' : 'Failed',
    mode: row.mode,
    subject: row.subject,
    clientAttemptId: row.clientAttemptId,
    local: true,
  })))
}

function mergeHistory(remote: HistoryItem[], local: HistoryItem[]): HistoryItem[] {
  const remoteAttemptIds = new Set(remote.map(item => item.clientAttemptId).filter(Boolean))
  return [...remote, ...local.filter(item => !item.clientAttemptId || !remoteAttemptIds.has(item.clientAttemptId))]
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
}

export default function PracticeHistory({ setActivePage }: any) {
  const { user } = useAuth()
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [filter, setFilter] = useState<'all'|'Passed'|'Failed'>('all')
  const [loading, setLoading] = useState(true)
  const [historyError, setHistoryError] = useState('')

  useEffect(() => {
    if(!user?.user_id) { setLoading(false); return }
    let cancelled = false
    const load = async () => {
      setLoading(true)
      setHistoryError('')
      try {
        const payload = await apiRequest<unknown>(`/api/history/${encodeURIComponent(user.user_id)}`)
        if (cancelled) return
        const data = asArray<HistoryItem>(payload)
        const onlyExams = data.filter(h => h.mode !== 'study').map(item => ({
          ...item,
          id: String(item.id),
          status: item.status === 'Passed' || item.status === 'Failed'
            ? item.status
            : (item.total > 0 && item.score / item.total >= 0.5 ? 'Passed' : 'Failed'),
        }))
        setHistory(mergeHistory(onlyExams, await localHistoryRows()))
      } catch {
        if (cancelled) return
        try { setHistory(await localHistoryRows()) } catch { setHistory([]) }
        setHistoryError('Could not load exam history.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [user?.user_id])

  const filtered = useMemo(() => filter==='all'? history : history.filter(h=>h.status===filter), [history, filter])

  const summary = useMemo(() => {
    if(!history.length) return {avg:0,best:0,passed:0,total:0}
    const percents = history.map(h=>Math.round((h.score/h.total)*100))
    return { avg: Math.round(percents.reduce((a,b)=>a+b,0)/percents.length), best: Math.max(...percents), passed: history.filter(h=>h.status==='Passed').length, total: history.length }
  }, [history])

  const handleDelete = async (id: string) => {
    if(!confirm("Delete?")) return
    try {
      if (id.startsWith('local-')) {
        const localId = Number(id.slice(6))
        if (Number.isFinite(localId)) await offlineDb.attempts.delete(localId)
        setHistory(prev=>prev.filter(h=>h.id!==id))
        return
      }
      await apiRequest(`/api/history/${encodeURIComponent(id)}`, { method: 'DELETE' })
      const item = history.find(row => row.id === id)
      if (item?.clientAttemptId) {
        await offlineDb.attempts.where('clientAttemptId').equals(item.clientAttemptId).delete()
      }
      setHistory(prev=>prev.filter(h=>h.id!==id))
    } catch { setHistoryError('Could not delete exam history.') }
  }

  const handleClear = async () => {
    if(!confirm("Clear all history? Only exams will be cleared. Study is never saved.")) return
    try {
      await apiRequest(`/api/history/clear/${encodeURIComponent(user.user_id)}`, { method: 'DELETE' })
      await offlineDb.attempts.clear()
      setHistory([])
    } catch {
      setHistoryError('Could not clear exam history.')
    }
  }

  if(loading) return <section className="history-section"><div className="history-container"><div className="history-header"><h1>History</h1></div><p>Loading exam history…</p></div></section>

  if(history.length===0) return (
    <section className="history-section">
      <div className="history-container">
        <div className="history-header"><h1>History</h1><p>Only exam tests are saved • Study practice is not saved</p></div>
        {historyError && <p role="alert">{historyError}</p>}
        <div className="empty-state"><BarChart3 size={32}/><h3>No exam history yet</h3><p style={{fontSize:13, color:'var(--text-secondary, #888)'}}>Study mode is practice and does not count</p><button onClick={()=>setActivePage('exams')} className="start-btn">Start Exam</button></div>
      </div>
    </section>
  )

  return (
    <section className="history-section"><div className="history-container">
      {historyError && <p role="alert">{historyError}</p>}
      <div className="history-header"><div><h1>History</h1><p>{summary.total} exams • {summary.passed} passed • Study hidden</p></div><button className="clear-all-btn" onClick={handleClear}><Trash2 size={14}/> Clear Exams</button></div>
      <div className="summary-grid">
        <div className="summary-card"><Target size={18} className="s-blue"/><div><h3>{summary.avg}%</h3><span>Avg</span></div></div>
        <div className="summary-card"><Trophy size={18} className="s-gold"/><div><h3>{summary.best}%</h3><span>Best</span></div></div>
        <div className="summary-card"><Award size={18} className="s-green"/><div><h3>{summary.passed}/{summary.total}</h3><span>Passed</span></div></div>
      </div>
      <div className="filter-tabs">{(['all','Passed','Failed'] as const).map(t=><button key={t} className={`filter-tab ${filter===t?'active':''}`} onClick={()=>setFilter(t)}>{t}</button>)}</div>
      <div className="history-grid">
        {filtered.map(item=>(
          <div key={item.id} className="history-card">
            <div className="card-top"><div><h3>{item.title}</h3><div className="card-meta"><span><Calendar size={12}/> {new Date(item.date).toLocaleDateString()}</span><span><Clock size={12}/> {item.duration}</span></div></div><span className={`status-badge ${item.status.toLowerCase()}`}>{item.status}</span></div>
            <div className="card-stats"><span>{item.score}/{item.total}</span><span>{Math.round((item.score/item.total)*100)}%</span></div>
            <div className="card-actions"><button className="retake-btn" onClick={()=>setActivePage('exams')}><RotateCcw size={14}/> Retake</button><button className="delete-btn" onClick={()=>handleDelete(item.id)}><Trash2 size={16}/></button></div>
          </div>
        ))}
      </div>
    </div></section>
  )
}
