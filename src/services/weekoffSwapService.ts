import { dataApi } from '../lib/dataApi';

export type WeekoffSwapStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export interface WeekoffSwap {
  id: string;
  staffId: string;
  staffName?: string;
  location?: string;
  /** The usual day off the staff member will work instead. */
  workDate: string;
  /** The new day off. */
  offDate: string;
  reason: string;
  status: WeekoffSwapStatus;
  managerComment?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  createdAt: string;
}

const fromDb = (r: any): WeekoffSwap => ({
  id: r.id, staffId: r.staff_id, staffName: r.staff_name ?? undefined, location: r.location ?? undefined,
  workDate: r.work_date, offDate: r.off_date, reason: r.reason ?? '', status: r.status,
  managerComment: r.manager_comment ?? undefined, reviewedBy: r.reviewed_by ?? undefined,
  reviewedAt: r.reviewed_at ?? undefined, createdAt: r.created_at,
});

type Result<T> = { data: T; error: null } | { data: null; error: string };

export const weekoffSwapService = {
  /** Requests the signed-in person may see (own for staff, branch for managers). */
  async list(): Promise<WeekoffSwap[]> {
    const { data, error } = await dataApi.from('weekoff_swap_requests').select('*').order('created_at', { ascending: false }).limit(300);
    if (error) throw error;
    return ((data as any[]) || []).map(fromDb);
  },

  async create(input: { staffId: string; workDate: string; offDate: string; reason: string }): Promise<Result<WeekoffSwap>> {
    const { data, error } = await dataApi.from('weekoff_swap_requests').insert({
      staff_id: input.staffId, work_date: input.workDate, off_date: input.offDate, reason: input.reason.trim(),
    }).select('*').single();
    if (error || !data) return { data: null, error: error?.message || 'Could not send the request.' };
    return { data: fromDb(data), error: null };
  },

  /** Manager decision. Who decided and when is stamped by the server. */
  async decide(id: string, status: 'approved' | 'rejected', comment?: string): Promise<Result<WeekoffSwap>> {
    const { data, error } = await dataApi.from('weekoff_swap_requests')
      .update({ status, manager_comment: comment?.trim() || null }).eq('id', id).select('*').single();
    if (error || !data) return { data: null, error: error?.message || 'Could not save the decision.' };
    return { data: fromDb(data), error: null };
  },

  async cancel(id: string): Promise<Result<WeekoffSwap>> {
    const { data, error } = await dataApi.from('weekoff_swap_requests').update({ status: 'cancelled' }).eq('id', id).select('*').single();
    if (error || !data) return { data: null, error: error?.message || 'Could not cancel.' };
    return { data: fromDb(data), error: null };
  },
};

export const SWAP_STATUS_STYLE: Record<WeekoffSwapStatus, string> = {
  pending: 'bg-amber-500/15 text-amber-600 border-amber-500/30',
  approved: 'bg-emerald-500/15 text-emerald-600 border-emerald-500/30',
  rejected: 'bg-red-500/15 text-red-600 border-red-500/30',
  cancelled: 'bg-slate-500/15 text-[var(--text-muted)] border-slate-500/30',
};

export const fmtSwapDay = (d: string) =>
  new Date(`${d}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
