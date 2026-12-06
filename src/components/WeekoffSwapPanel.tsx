import React, { useEffect, useState } from 'react';
import { ArrowRightLeft, Check, X, Loader2 } from 'lucide-react';
import { weekoffSwapService, WeekoffSwap, SWAP_STATUS_STYLE, fmtSwapDay } from '../services/weekoffSwapService';

/** Manager side: approve or reject weekly off swap requests. */
const WeekoffSwapPanel: React.FC<{ canDecide: boolean }> = ({ canDecide }) => {
  const [items, setItems] = useState<WeekoffSwap[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [comments, setComments] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try { setItems(await weekoffSwapService.list()); } catch (e) { setError((e as Error).message); }
    setLoading(false);
  };
  useEffect(() => { load(); }, []);

  const decide = async (id: string, status: 'approved' | 'rejected') => {
    setBusyId(id); setError(null);
    const r = await weekoffSwapService.decide(id, status, comments[id]);
    setBusyId(null);
    if (r.error || !r.data) return setError(r.error || 'Could not save. Try again.');
    const saved = r.data;
    setItems(prev => prev.map(x => (x.id === id ? saved : x)));
  };

  const pending = items.filter(i => i.status === 'pending');
  const shown = showAll ? items : pending;

  return (
    <section className="rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-card)] p-4 mb-6">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-500/15 text-blue-600"><ArrowRightLeft size={18} /></span>
          <div>
            <h3 className="text-sm font-bold text-[var(--text-primary)]">Weekly off swaps</h3>
            <p className="text-xs text-[var(--text-muted)]">{pending.length} waiting{canDecide ? ' for you' : ''}</p>
          </div>
        </div>
        <button onClick={() => setShowAll(v => !v)} className="rounded-xl border border-[var(--glass-border)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)]">
          {showAll ? 'Waiting only' : 'Show all'}
        </button>
      </div>
      {error && <p className="mb-2 text-xs font-semibold text-red-600">{error}</p>}
      {loading ? (
        <p className="text-xs text-[var(--text-muted)]">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="text-xs text-[var(--text-muted)]">{showAll ? 'No swap requests yet.' : 'Nothing waiting.'}</p>
      ) : (
        <ul className="space-y-2">
          {shown.map(s => (
            <li key={s.id} className="rounded-xl border border-[var(--glass-border)] p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[var(--text-primary)]">{s.staffName || 'Staff'} <span className="font-normal text-[var(--text-muted)]">· {s.location}</span></p>
                  <p className="text-sm text-[var(--text-primary)]">Works {fmtSwapDay(s.workDate)} → Off {fmtSwapDay(s.offDate)}</p>
                  <p className="text-xs text-[var(--text-muted)]">{s.reason}</p>
                  {s.managerComment && <p className="text-xs text-[var(--text-muted)] mt-1">Note: {s.managerComment}</p>}
                </div>
                <span className={`rounded-full border px-2 py-0.5 text-[11px] font-bold capitalize ${SWAP_STATUS_STYLE[s.status]}`}>{s.status}</span>
              </div>
              {canDecide && s.status === 'pending' && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <input value={comments[s.id] || ''} maxLength={200} onChange={e => setComments(c => ({ ...c, [s.id]: e.target.value }))}
                    placeholder="Note (optional)" className="flex-1 min-w-[140px] rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 py-2 text-xs text-[var(--text-primary)]" />
                  <button onClick={() => decide(s.id, 'approved')} disabled={busyId === s.id} className="flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-60">
                    {busyId === s.id ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />} Approve
                  </button>
                  <button onClick={() => decide(s.id, 'rejected')} disabled={busyId === s.id} className="flex items-center gap-1 rounded-xl bg-red-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-60">
                    <X size={12} /> Reject
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

export default WeekoffSwapPanel;
