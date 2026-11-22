import React, { useEffect, useMemo, useState } from 'react';
import { FileText, Plus, Trash2, AlertTriangle } from 'lucide-react';
import { dataApi } from '../lib/dataApi';
import type { Staff } from '../types';
import { DOC_TYPES, daysLeft, expiryState } from '../utils/docExpiry';

interface DocRow { id?: string; staff_id: string; staff_name?: string; location?: string; doc_type: string; doc_number?: string | null; expiry_date: string; notes?: string | null; created_by?: string | null }

const today = () => new Date().toLocaleDateString('en-CA');
const STATE_STYLE: Record<string, string> = {
  expired: 'bg-rose-500/15 text-rose-600 dark:text-rose-300',
  soon: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  upcoming: 'bg-blue-500/15 text-blue-700 dark:text-blue-300',
  ok: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
};

const StaffDocuments: React.FC<{ staff: Staff[]; createdBy?: string }> = ({ staff, createdBy }) => {
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'expired' | 'soon' | 'upcoming'>('all');
  const [form, setForm] = useState<DocRow>({ staff_id: '', doc_type: DOC_TYPES[0], expiry_date: '' });
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true); setError(null);
    const { data, error } = await (dataApi.from('staff_documents').select('*') as any).order('expiry_date', { ascending: true });
    if (error) setError(error.message || 'Could not load documents'); else setDocs(data || []);
    setLoading(false);
  };
  useEffect(() => { load(); }, []);

  const t = today();
  const counts = useMemo(() => {
    const c = { expired: 0, soon: 0, upcoming: 0 } as Record<string, number>;
    docs.forEach(d => { const s = expiryState(d.expiry_date, t); if (s in c) c[s]++; });
    return c;
  }, [docs, t]);
  const shown = docs.filter(d => filter === 'all' || expiryState(d.expiry_date, t) === filter);

  const save = async () => {
    const s = staff.find(x => x.id === form.staff_id);
    if (!s || !form.expiry_date) { setError('Pick a staff member and an expiry date.'); return; }
    setSaving(true); setError(null);
    const { error } = await dataApi.from('staff_documents').insert({ ...form, staff_name: s.name, location: s.location, created_by: createdBy || null });
    setSaving(false);
    if (error) { setError(error.message || 'Could not save'); return; }
    setForm({ staff_id: '', doc_type: DOC_TYPES[0], expiry_date: '' });
    load();
  };
  const remove = async (id?: string) => {
    if (!id || !confirm('Delete this document record?')) return;
    const { error } = await (dataApi.from('staff_documents') as any).delete().eq('id', id);
    if (error) setError(error.message || 'Could not delete'); else load();
  };

  const input = 'w-full rounded-xl border border-[var(--glass-border)] bg-[var(--bg-card)] px-3 py-2 text-sm text-[var(--text-primary)]';
  return (
    <div className="space-y-4">
      <div className="zh-hero rounded-2xl p-5 text-white shadow-lg">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/20"><FileText /></span>
          <div>
            <p className="text-xs uppercase tracking-wide opacity-80">Staff documents</p>
            <p className="text-lg font-bold">IDs, contracts & certificates</p>
            <p className="text-xs opacity-90">Alerts go out 30, 15, 7 and 1 day before expiry, on the day, then every Monday until renewed.</p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {([['all', 'All', docs.length], ['expired', 'Expired', counts.expired], ['soon', '≤ 7 days', counts.soon], ['upcoming', '≤ 30 days', counts.upcoming]] as const).map(([k, l, n]) => (
          <button key={k} onClick={() => setFilter(k)} className={`rounded-2xl border p-3 text-left transition ${filter === k ? 'border-blue-500 bg-blue-500/10' : 'border-[var(--glass-border)] bg-[var(--bg-card)]'}`}>
            <p className="text-xs text-[var(--text-muted)]">{l}</p>
            <p className="text-2xl font-bold text-[var(--text-primary)]">{n}</p>
          </button>
        ))}
      </div>

      <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-card)] p-4 space-y-3">
        <p className="font-semibold text-[var(--text-primary)] flex items-center gap-2"><Plus size={16} /> Add document</p>
        <div className="grid gap-2 sm:grid-cols-5">
          <select className={input} value={form.staff_id} onChange={e => setForm({ ...form, staff_id: e.target.value })}>
            <option value="">Staff member…</option>
            {staff.filter(s => s.isActive !== false).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select className={input} value={form.doc_type} onChange={e => setForm({ ...form, doc_type: e.target.value })}>
            {DOC_TYPES.map(d => <option key={d}>{d}</option>)}
          </select>
          <input className={input} placeholder="Number (optional)" value={form.doc_number || ''} onChange={e => setForm({ ...form, doc_number: e.target.value })} />
          <input className={input} type="date" aria-label="Expiry date" value={form.expiry_date} onChange={e => setForm({ ...form, expiry_date: e.target.value })} />
          <button onClick={save} disabled={saving} className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-60">{saving ? 'Saving…' : 'Save'}</button>
        </div>
        {error && <p className="text-sm text-rose-600 dark:text-rose-300 flex items-center gap-1"><AlertTriangle size={14} />{error}</p>}
      </div>

      <div className="space-y-2">
        {loading ? <p className="text-sm text-[var(--text-muted)]">Loading…</p> : shown.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)] p-4 text-center">No documents here yet.</p>
        ) : shown.map(d => {
          const st = expiryState(d.expiry_date, t), n = daysLeft(d.expiry_date, t);
          return (
            <div key={d.id} className="flex items-center gap-3 rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-card)] p-3">
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-[var(--text-primary)] truncate">{d.staff_name} · {d.doc_type}</p>
                <p className="text-xs text-[var(--text-muted)]">{d.doc_number ? `${d.doc_number} · ` : ''}Expires {d.expiry_date}{d.location ? ` · ${d.location}` : ''}</p>
              </div>
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${STATE_STYLE[st]}`}>
                {n < 0 ? `Expired ${-n}d ago` : n === 0 ? 'Expires today' : `${n} days left`}
              </span>
              <button onClick={() => remove(d.id)} aria-label="Delete" className="p-2 text-[var(--text-muted)] hover:text-rose-500"><Trash2 size={16} /></button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
export default StaffDocuments;
