// Resolve attendance from company-owned settings, never browser-supplied status or pay values.
// deno-lint-ignore-file no-explicit-any
import { calculateAttendanceStatus, resolveActiveRule } from '../_shared/attendanceRules.ts';
const camel = (r: any): any => r ? Object.fromEntries(Object.entries(r).filter(([,v]) => v != null).map(([k,v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), v])) : null;
export async function trustedPunchStatus(admin: any, st: any, rec: any, kind: string, time: string) {
  const [branch, desigs, overrides, settings] = await Promise.all([
    admin.from('location_shift_config').select('*').eq('tenant_id', st.tenant_id).eq('location_name', st.location).maybeSingle(),
    admin.from('designations').select('*').eq('tenant_id', st.tenant_id),
    admin.from('location_designation_shift_config').select('*').eq('tenant_id', st.tenant_id).eq('location_name', st.location),
    admin.from('app_settings').select('key,value').eq('tenant_id', st.tenant_id).in('key', ['kiosk_morning_cutoff','kiosk_early_exit_time','kiosk_evening_verification_time','kiosk_full_day_requires_morning','hours_based_attendance']),
  ]);
  for (const response of [branch, desigs, overrides, settings]) if (response.error) throw new Error('Cannot load trusted attendance rules. Try again.');
  const cfg = Object.fromEntries((settings.data ?? []).map((r: any) => [r.key, r.value]));
  const resolved = resolveActiveRule({...camel(st), shiftWindow: st.shift_window}, camel(branch.data), (desigs.data ?? []).map(camel), (overrides.data ?? []).map(camel), {
    morningCutoff: cfg.kiosk_morning_cutoff || '12:00', earlyExitTime: cfg.kiosk_early_exit_time || '16:00',
    eveningVerificationTime: cfg.kiosk_evening_verification_time || '18:00', fullDayRequiresMorning: cfg.kiosk_full_day_requires_morning !== 'false',
  });
  const arrival = kind === 'in' ? time : rec?.arrival_time;
  const leaving = kind === 'out' ? time : rec?.leaving_time;
  const [h,m] = time.split(':').map(Number);
  const decision = calculateAttendanceStatus(arrival, leaving, resolved.rules, h*60+m);
  let status: string = decision.status, value = decision.attendanceValue, ruleType: string = resolved.appliedRuleType;
  let hours: any = {};
  try { hours = JSON.parse(cfg.hours_based_attendance || '{}'); } catch { /* existing setting parser falls back too */ }
  const override = hours.overrides?.[st.id];
  const enabled = override?.mode === 'standard' ? false : override?.mode === 'hours' || !!hours.enabled;
  if (enabled && arrival && leaving) {
    const mins = (t: string) => { const [hh,mm] = t.split(':').map(Number); return hh*60+mm; };
    const worked = mins(leaving)-mins(arrival)-(Number(rec?.break_minutes)||0);
    const full = (Number(override?.fullDayHours) || Number(hours.fullDayHours) || 8)*60;
    if (worked > 0) {
      value = worked >= full ? 1 : worked >= full*0.75 ? 0.75 : worked >= full*0.5 ? 0.5 : 0;
      status = value === 1 ? 'Present' : value === 0.75 ? '3/4 Day' : value === 0.5 ? 'Half Day' : 'Absent';
      ruleType = 'hours_based';
    }
  }
  return {status, value, ruleType, rules: resolved.rules};
}
