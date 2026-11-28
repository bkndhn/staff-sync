// Copy of supabase/functions/_shared/selfPunch.ts (keep in sync; src must never import from supabase/ because Vercel strips it).
/** Rules for a staff member punching from their own phone. The server decides; the phone only asks. */
export type SelfPunchKind = 'in' | 'break_out' | 'break_in' | 'out';
export const SELF_PUNCH_KINDS: readonly SelfPunchKind[] = ['in', 'break_out', 'break_in', 'out'];
/** Two punches closer than this are treated as a double tap. */
export const SELF_PUNCH_COOLDOWN_MS = 60 * 1000;

export interface SelfPunchRecord {
  arrivalTime?: string | null;
  leavingTime?: string | null;
  breakTimeOut?: string | null;
  breakTimeIn?: string | null;
  status?: string | null;
}
export type SelfPunchDecision =
  | { ok: true; kind: SelfPunchKind; wasAbsent: boolean }
  | { ok: false; title: string; reason: string };

const no = (title: string, reason: string): SelfPunchDecision => ({ ok: false, title, reason });

/**
 * Decide whether a phone punch is allowed. A staff member marked Absent earlier
 * may still Clock In when they arrive (wasAbsent tells the caller to record it).
 */
export function decideSelfPunch(rec: SelfPunchRecord | null | undefined, kind: string, nowMs: number, lastPunchMs?: number): SelfPunchDecision {
  if (!SELF_PUNCH_KINDS.includes(kind as SelfPunchKind)) return no('Unknown punch', 'Tap Clock In, Take Break, End Break or Clock Out.');
  if (lastPunchMs && nowMs - lastPunchMs >= 0 && nowMs - lastPunchMs < SELF_PUNCH_COOLDOWN_MS) {
    return no('Please wait', 'You punched less than a minute ago.');
  }
  const hasIn = !!rec?.arrivalTime, hasOut = !!rec?.leavingTime;
  const hasBreakOut = !!rec?.breakTimeOut, hasBreakIn = !!rec?.breakTimeIn;
  if (hasIn && hasOut) return no('Already done', 'You already clocked in and out today.');
  if (kind !== 'in' && !hasIn) return no('Clock In first', 'You have no Clock In for today yet.');
  if (kind === 'in' && hasIn) return no('Already clocked in', `You clocked in at ${String(rec!.arrivalTime).slice(0, 5)}.`);
  if (kind === 'break_out' && hasBreakOut) return no('Break already taken', 'You can take one break per day here.');
  if (kind === 'break_in' && !hasBreakOut) return no('No break started', 'Tap Take Break first.');
  if (kind === 'break_in' && hasBreakIn) return no('Break already ended', 'Your break has already ended.');
  if (kind === 'out' && hasBreakOut && !hasBreakIn) return no('End your break first', 'Tap End Break before clocking out.');
  return { ok: true, kind: kind as SelfPunchKind, wasAbsent: kind === 'in' && rec?.status === 'Absent' };
}

const FIXED_VALUE: Record<string, number> = { 'Present': 1, '3/4 Day': 0.75, 'Half Day': 0.5, 'Absent': 0 };
const ALLOWED = new Set([...Object.keys(FIXED_VALUE), 'Pending Full Day']);

/**
 * The phone may suggest a status from the branch rules, but the day value always
 * matches that status, so nobody can claim a full day while their status says half.
 */
export function cleanSelfStatus(status: unknown, value: unknown): { status: string; value: number } {
  const s = typeof status === 'string' && ALLOWED.has(status) ? status : 'Present';
  if (s in FIXED_VALUE) return { status: s, value: FIXED_VALUE[s] };
  const v = Number(value);
  return { status: s, value: Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1 };
}

/** Minutes between two HH:MM[:SS] times (0 when unknown or negative). */
export function minutesBetween(from?: string | null, to?: string | null): number {
  if (!from || !to) return 0;
  const m = (t: string) => { const [h, mi] = t.split(':').map(Number); return h * 60 + (mi || 0); };
  return Math.max(0, m(to) - m(from));
}
