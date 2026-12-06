import React, { useEffect, useState } from 'react';
import { ArrowRightLeft, Loader2, Plus, X } from 'lucide-react';
import { weekoffSwapService, WeekoffSwap, SWAP_STATUS_STYLE, fmtSwapDay } from '../../services/weekoffSwapService';

/** Staff side: ask to swap a weekly off day; a manager approves it. */
const WeekoffSwapCard: React.FC<{ staffId: string }> = ({ staffId }) => {
  const [items, setItems] = useState<WeekoffSwap[]>([]);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ workDate: '', offDate: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = () => weekoffSwapService.list().then(setItems).catch(() => setError('Could not load swap requests. Try again.'));
  useEffect(() => { load(); }, [staffId]);

  const submit = async () => {
    setError(null);
    if (!form.workDate || !form.offDate) return setError('Pick both days.');
    if (form.workDate === form.offDate) return setError('Pick two different days.');
    if (form.reason.trim().length < 3) return setError('Give a short reason.');
    setBusy(true);
    const r = await weekoffSwapService.create({ staffId, ...form });
    setBusy(false);
    if (r.error || !r.data) return setError(r.error || 'Could not save. Try again.');
    const saved = r.data;
    setItems(prev => [saved, ...prev]);
    setForm({ workDate: '', offDate: '', reason: '' });
    setOpen(false);
  };

  const cancel = async (id: string) => {
    const r = await weekoffSwapService.cancel(id);
    if (!r.data) return setError(r.error || 'Could not cancel.');
    const saved = r.data;
    setItems(prev => prev.map(x => (x.id === id ? saved : x)));
  };

  const inputCls = 'w-full rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-primary)] p-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/50';

  return (
    <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-card)] p-4 mb-4">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-500/15 text-blue-600"><ArrowRightLeft size={18} /></span>
          <div>
            <p className="text-sm font-bold text-[var(--text-primary)]">Swap weekly off</p>
            <p className="text-xs text-[var(--text-muted)]">Work on your off day and take another day off. Your manager approves it.</p>
          </div>
        </div>
        {!open && (
          <button onClick={() => setOpen(true)} className="flex items-center gap-1 rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white active:scale-95 transition">
            <Plus size={14} /> Ask
          </button>
        )}
      </div>

      {open && (
        <div className="space-y-3 mb-3 rounded-xl border border-[var(--glass-border)] p-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="text-xs font-semibold text-[var(--text-muted)]">Off day I will work
              <input type="date" value={form.workDate} onChange={e => setForm(f => ({ ...f, workDate: e.target.value }))} className={inputCls + ' mt-1'} />
            </label>
            <label className="text-xs font-semibold text-[var(--text-muted)]">New day off
              <input type="date" value={form.offDate} onChange={e => setForm(f => ({ ...f, offDate: e.target.value }))} className={inputCls + ' mt-1'} />
            </label>
          </div>
          <label className="block text-xs font-semibold text-[var(--text-muted)]">Reason
            <input value={form.reason} maxLength={300} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} placeholder="e.g. Family function on Wednesday" className={inputCls + ' mt-1'} />
          </label>
          <p className="text-[11px] text-[var(--text-muted)]">Your manager reviews both dates before changing your weekly schedule.</p>
          {error && <p className="text-xs font-semibold text-red-600">{error}</p>}
          <div className="flex gap-2">
            <button onClick={submit} disabled={busy} className="flex-1 rounded-xl bg-blue-600 py-2.5 text-sm font-bold text-white disabled:opacity-60 flex items-center justify-center gap-2">
              {busy && <Loader2 size={14} className="animate-spin" />} Send to manager
            </button>
            <button onClick={() => { setOpen(false); setError(null); }} className="rounded-xl border border-[var(--glass-border)] px-4 text-sm text-[var(--text-primary)]">Close</button>
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <p className="text-xs text-[var(--text-muted)]">No swap requests yet.</p>
      ) : (
        <ul className="space-y-2">
          {items.slice(0, 6).map(s => (
            <li key={s.id} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--glass-border)] px-3 py-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[var(--text-primary)]">Work {fmtSwapDay(s.workDate)} → Off {fmtSwapDay(s.offDate)}</p>
                <p className="text-xs text-[var(--text-muted)] truncate">{s.managerComment ? `Manager: ${s.managerComment}` : s.reason}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className={`rounded-full border px-2 py-0.5 text-[11px] font-bold capitalize ${SWAP_STATUS_STYLE[s.status]}`}>{s.status}</span>
                {s.status === 'pending' && (
                  <button onClick={() => cancel(s.id)} title="Cancel request" className="rounded-lg p-1 text-[var(--text-muted)] hover:text-red-600"><X size={14} /></button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default WeekoffSwapCard;
