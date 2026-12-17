// Timed phone alerts: runs on the server every 15 minutes (database timer), so alerts arrive
// at the chosen times even when nobody has the app open.
// deno-lint-ignore-file no-explicit-any
import {
  type AlertSchedule,
  type DueSlot,
  dueSlots,
  builtinDue,
  localMidnightUtc,
  localNow,
  STAFF_KINDS,
  to12h,
  isAttendancePut,
} from "../_shared/alertSlots.ts";
import { buildStaffBriefing } from "../_shared/dailyBriefing.ts";
import type { MuteKind } from "../_shared/fcm.ts";
import { shouldAlert as shouldAlertDoc, daysLeft as docDaysLeft } from "../_shared/docExpiry.ts";

type Recipient = { staffId?: string | null; appUserId?: string | null };
type Push = (r: Recipient[], p: { title: string; body: string; actionUrl?: string }, kind?: MuteKind) => Promise<number>;
type RecordFn = (
  tenantId: string, category: string, audience: string,
  rows: Array<{ staffId?: string | null; appUserId?: string | null; title: string; message: string; type: string; actionUrl?: string; tabId?: string }>,
  pushCount: number,
) => Promise<void>;

const DEFAULT_SHIFT = { start: "09:00", end: "18:00" };
const isIn = (k: string) => { const v = String(k || "").toLowerCase(); return v === "in" || v.endsWith("_in") || v === "check_in"; };
const isOut = (k: string) => { const v = String(k || "").toLowerCase(); return v === "out" || v.endsWith("_out") || v === "check_out"; };

async function todayState(admin: any, tenantId: string, tz: string, date: string) {
  const since = localMidnightUtc(tz).toISOString();
  const [{ data: staff }, { data: punches }, { data: att }] = await Promise.all([
    admin.from("staff").select("id, name, location").eq("tenant_id", tenantId).eq("is_active", true).limit(5000),
    admin.from("punch_events").select("staff_id, kind, event_time, created_at").eq("tenant_id", tenantId)
      .gte("created_at", since).order("created_at", { ascending: true }).limit(20000),
    admin.from("attendance").select("staff_id, attendance_value").eq("tenant_id", tenantId).eq("date", date).limit(5000),
  ]);
  const lastKind = new Map<string, "in" | "out">();
  const everIn = new Set<string>();
  for (const p of punches || []) {
    if (isIn(p.kind)) { lastKind.set(p.staff_id, "in"); everIn.add(p.staff_id); }
    else if (isOut(p.kind)) lastKind.set(p.staff_id, "out");
  }
  const marked = new Set<string>((att || []).filter((a: any) => (a.attendance_value ?? 0) > 0).map((a: any) => a.staff_id));
  return { staff: (staff || []) as Array<{ id: string; name: string; location: string | null }>, lastKind, everIn, marked };
}

async function managersFor(admin: any, tenantId: string, roles: string[]) {
  const { data } = await admin.from("app_users").select("id, role, location")
    .eq("tenant_id", tenantId).eq("is_active", true).in("role", roles.length ? roles : ["admin", "manager"]);
  return (data || []) as Array<{ id: string; role: string; location: string | null }>;
}

/** Groups managers by what they may see: admins (and people with no branch) see all, others their branch. */
function byScope(users: Array<{ id: string; role: string; location: string | null }>) {
  const groups = new Map<string, string[]>();
  for (const u of users) {
    const key = u.role === "admin" || !u.location ? "*" : u.location;
    groups.set(key, [...(groups.get(key) || []), u.id]);
  }
  return groups;
}

async function sendManagerAlert(ctx: Ctx, s: AlertSchedule & { audience_roles: string[] }, slot: DueSlot) {
  const { admin, tenantId, tz, now } = ctx;
  const users = await managersFor(admin, tenantId, s.audience_roles || []);
  if (!users.length) return { recipients: 0, pushed: 0 };
  const groups = byScope(users);
  let recipients = 0, pushed = 0;

  const state = (s.kind === "attendance_summary" || s.kind === "mark_attendance")
    ? await todayState(admin, tenantId, tz, now.date) : null;
  let pendingLeaves: Array<{ location: string | null }> = [];
  if (s.kind === "leave_pending") {
    const { data } = await admin.from("leave_requests").select("location").eq("tenant_id", tenantId).eq("status", "pending").limit(2000);
    pendingLeaves = data || [];
  }

  for (let [scope, ids] of groups) {
    let title = "", message = "", tab = "attendance";
    if (state) {
      const list = state.staff.filter((st) => scope === "*" || st.location === scope);
      const present = list.filter((st) => state.everIn.has(st.id) || state.marked.has(st.id)).length;
      const out = list.filter((st) => state.lastKind.get(st.id) === "out").length;
      const notIn = list.length - present;
      const where = scope === "*" ? "" : ` at ${scope}`;
      if (s.kind === "attendance_summary") {
        title = `Attendance at ${to12h(slot.target)} 📋`;
        message = `${present} of ${list.length} staff in${where}, ${notIn} not in yet, ${out} punched out.`;
      } else {
        if (notIn === 0) continue; // nothing to check
        title = "Please check attendance ✅";
        message = `${notIn} of ${list.length} staff${where} have no attendance yet today. Please check and mark it.`;
      }
    } else if (s.kind === "leave_pending") {
      const n = pendingLeaves.filter((l) => scope === "*" || l.location === scope).length;
      if (n === 0) continue;
      title = "Leave requests waiting ⏳";
      message = `${n} leave request${n > 1 ? "s are" : " is"} waiting for your decision.`;
      tab = "leave";
    } else if (s.kind === "salary_prep") {
      title = "Salary preparation 💼";
      message = "Time to prepare salary: check attendance, advances, loans and overrides, then run payroll.";
      tab = "salary";
    } else continue;

    const actionUrl = `/?tab=${tab}`;
    const p = await ctx.push(ids.map((id) => ({ appUserId: id })), { title, body: message, actionUrl }, "report");
    await ctx.record(tenantId, `scheduled_${s.kind}`, "managers",
      ids.map((id) => ({ appUserId: id, title, message, type: s.kind, tabId: tab })), p);
    recipients += ids.length; pushed += p;
  }
  return { recipients, pushed };
}

async function sendStaffReminder(ctx: Ctx, s: AlertSchedule, slot: DueSlot) {
  const { admin, tenantId, tz, now, shiftOf } = ctx;
  const state = await todayState(admin, tenantId, tz, now.date);
  const wantIn = s.kind === "punch_in_reminder";
  const targets = state.staff.filter((st) => {
    if (slot.shift) {
      const sh = shiftOf(st.location);
      if ((wantIn ? sh.start : sh.end) !== slot.shift) return false;
    }
    return wantIn
      ? !state.everIn.has(st.id) && !state.marked.has(st.id)
      : state.lastKind.get(st.id) === "in";
  });
  if (!targets.length) return { recipients: 0, pushed: 0 };
  const title = wantIn ? "Time to punch IN ⏰" : "Time to punch OUT 👋";
  const message = slot.shift
    ? `Your shift ${wantIn ? "starts" : "ends"} at ${to12h(slot.shift)}. Remember to punch ${wantIn ? "in" : "out"}.`
    : `Reminder: please punch ${wantIn ? "in" : "out"} for today.`;
  const pushed = await ctx.push(targets.map((t) => ({ staffId: t.id })), { title, body: message, actionUrl: "/?tab=attendance" }, "reminder");
  await ctx.record(tenantId, `scheduled_${s.kind}`, "staff",
    targets.map((t) => ({ staffId: t.id, title, message, type: s.kind, tabId: "attendance" })), pushed);
  return { recipients: targets.length, pushed };
}

type Ctx = {
  admin: any; tenantId: string; tz: string; now: ReturnType<typeof localNow>;
  push: Push; record: RecordFn; shiftOf: (loc: string | null) => { start: string; end: string };
};

export async function runAlertSchedules(admin: any, push: Push, record: RecordFn) {
  const { data: schedules, error } = await admin.from("alert_schedules").select("*").eq("enabled", true).limit(2000);
  if (error) { console.error("alert_schedules read failed:", error.message); return []; }
  const byTenant = new Map<string, any[]>();
  for (const s of schedules || []) byTenant.set(s.tenant_id, [...(byTenant.get(s.tenant_id) || []), s]);

  const results: any[] = [];
  for (const [tenantId, list] of byTenant) {
    try {
      const { data: pref } = await admin.from("notification_preferences").select("timezone").eq("tenant_id", tenantId).maybeSingle();
      const tz = pref?.timezone || "Asia/Kolkata";
      const now = localNow(tz);
      const { data: shifts } = await admin.from("location_shift_config").select("location_name, shift_start, shift_end").eq("tenant_id", tenantId);
      const shiftMap = new Map<string, { start: string; end: string }>();
      for (const sh of shifts || []) shiftMap.set(sh.location_name, { start: String(sh.shift_start || DEFAULT_SHIFT.start).slice(0, 5), end: String(sh.shift_end || DEFAULT_SHIFT.end).slice(0, 5) });
      const shiftOf = (loc: string | null) => (loc && shiftMap.get(loc)) || DEFAULT_SHIFT;
      const starts = [...new Set([...shiftMap.values()].map((v) => v.start).concat(DEFAULT_SHIFT.start))];
      const ends = [...new Set([...shiftMap.values()].map((v) => v.end).concat(DEFAULT_SHIFT.end))];
      const ctx: Ctx = { admin, tenantId, tz, now, push, record, shiftOf };

      for (const s of list as Array<AlertSchedule & { audience_roles: string[] }>) {
        const slots = dueSlots(s, now, s.kind === "punch_in_reminder" ? starts : s.kind === "punch_out_reminder" ? ends : []);
        for (const slot of slots) {
          // Claim the slot first: a second timer tick (or a retry) can never send it twice.
          const { error: claimErr } = await admin.from("alert_runs").insert({ tenant_id: tenantId, schedule_id: s.id, slot_key: slot.slotKey });
          if (claimErr) continue;
          const r = STAFF_KINDS.includes(s.kind) ? await sendStaffReminder(ctx, s, slot) : await sendManagerAlert(ctx, s, slot);
          await admin.from("alert_runs").update({ recipients: r.recipients, pushed: r.pushed })
            .eq("schedule_id", s.id).eq("slot_key", slot.slotKey);
          results.push({ tenant_id: tenantId, kind: s.kind, slot: slot.slotKey, ...r });
        }
      }
    } catch (e) {
      console.error("scheduled alerts failed for tenant", tenantId, (e as Error).message);
    }
  }
  results.push(...(await runBuiltinAlerts(admin, push, record)));
  results.push(...(await runKitchenSummaries(admin, push, record)));
  results.push(...(await runDocExpiryAlerts(admin, push, record)));
  // Keep the run log small: drop entries older than 14 days.
  await admin.from("alert_runs").delete().lt("created_at", new Date(Date.now() - 14 * 86400_000).toISOString());
  await pruneTimedClaims(admin);
  return results;
}

const hm = (iso: string, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
const fmtH = (m: number) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, "0")}m`;

/** Salary month claims must survive timed-alert cleanup or old salaries can be resent. */
export async function pruneTimedClaims(admin: any) {
  await admin.from("builtin_alert_sends").delete()
    .lt("created_at", new Date(Date.now() - 14 * 86400_000).toISOString())
    .not("slot_key", "like", "salary:%");
}

/** Claims (tenant, slot, recipient) before sending; returns only recipients not already sent this slot. */
export async function claimRecipients(admin: any, tenantId: string, slotKey: string, keys: string[]): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const { data, error } = await admin.from("builtin_alert_sends")
    .upsert(keys.map((recipient) => ({ tenant_id: tenantId, slot_key: slotKey, recipient })),
      { onConflict: "tenant_id,slot_key,recipient", ignoreDuplicates: true })
    .select("recipient");
  if (error) { console.error("alert claim failed", error.message); return new Set(); } // fail closed: never double-send
  return new Set((data || []).map((r: any) => r.recipient));
}

/** Built-in alerts for every company: half-hourly pending attendance (two phases), 7 PM digest, flex reminders. */
export async function runBuiltinAlerts(admin: any, push: Push, record: RecordFn) {
  const results: any[] = [];
  const { data: tenants } = await admin.from("tenants").select("id").limit(1000);
  for (const t of tenants || []) {
    const tenantId = t.id;
    try {
      const { data: pref } = await admin.from("notification_preferences").select("timezone").eq("tenant_id", tenantId).maybeSingle();
      const tz = pref?.timezone || "Asia/Kolkata";
      const now = localNow(tz);
      const due = builtinDue(now);
      if (!due.length) continue;
      const since = localMidnightUtc(tz).toISOString();
      const [{ data: staff }, { data: punches }, { data: att }] = await Promise.all([
        admin.from("staff").select("id, name, location, type").eq("tenant_id", tenantId).eq("is_active", true).limit(5000),
        admin.from("punch_events").select("staff_id, kind, event_time, created_at").eq("tenant_id", tenantId)
          .gte("created_at", since).order("created_at", { ascending: true }).limit(20000),
        admin.from("attendance").select("staff_id, attendance_value, status").eq("tenant_id", tenantId).eq("date", now.date).limit(5000),
      ]);
      const first = new Map<string, string>(), last = new Map<string, string>(), lastKind = new Map<string, "in" | "out">();
      for (const p of punches || []) {
        const ts = p.event_time || p.created_at;
        if (isIn(p.kind)) { if (!first.has(p.staff_id)) first.set(p.staff_id, ts); lastKind.set(p.staff_id, "in"); }
        else if (isOut(p.kind)) { last.set(p.staff_id, ts); lastKind.set(p.staff_id, "out"); }
      }
      // Any attendance row (present, absent, leave) counts as "attendance put" for that person.
      const marked = new Set<string>((att || []).filter((a: any) => isAttendancePut(a)).map((a: any) => a.staff_id));
      const statusOf = new Map<string, string>((att || []).filter((a: any) => isAttendancePut(a)).map((a: any) => [a.staff_id, String(a.status || (Number(a.attendance_value) > 0 ? "present" : "absent"))]));
      const all = (staff || []) as Array<{ id: string; name: string; location: string | null; type: string | null }>;
      const full = all.filter((s) => s.type !== "part-time");
      const flex = all.filter((s) => s.type === "part-time");
      const users = await managersFor(admin, tenantId, ["admin", "manager", "supervisor", "floor_supervisor"]);
      const groups = byScope(users);

      // The personal daily briefing also carries month-to-date attendance and leave.
      // Fetch these only for the 7 PM tick; no extra notification is sent.
      const monthStart = `${now.date.slice(0, 8)}01`;
      const tomorrow = new Date(Date.parse(`${now.date}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
      const [{ data: monthAtt }, { data: leaveRows }] = due.some((d) => d.kind === "daily_digest")
        ? await Promise.all([
          admin.from("attendance").select("staff_id, status, attendance_value").eq("tenant_id", tenantId)
            .gte("date", monthStart).lte("date", now.date).limit(20000),
          admin.from("leave_requests").select("staff_id, status, leave_date, leave_end_date").eq("tenant_id", tenantId).limit(10000),
        ])
        : [{ data: [] }, { data: [] }];
      const monthCounts = new Map<string, { present: number; absent: number }>();
      for (const a of monthAtt || []) {
        const count = monthCounts.get(a.staff_id) || { present: 0, absent: 0 };
        const status = String(a.status || "").toLowerCase();
        if (Number(a.attendance_value) > 0 || status === "present" || status === "half day") count.present++;
        else if (status.includes("absent") || (!status.includes("leave") && Number(a.attendance_value) === 0)) count.absent++;
        monthCounts.set(a.staff_id, count);
      }
      const pendingLeave = new Map<string, number>();
      const leaveTomorrow = new Set<string>();
      for (const l of leaveRows || []) {
        if (String(l.status).toLowerCase() === "pending") pendingLeave.set(l.staff_id, (pendingLeave.get(l.staff_id) || 0) + 1);
        if (String(l.status).toLowerCase() === "approved") {
          const start = String(l.leave_date || "").slice(0, 10);
          const end = String(l.leave_end_date || start).slice(0, 10);
          if (start <= tomorrow && end >= tomorrow) leaveTomorrow.add(l.staff_id);
        }
      }

      for (const d of due) {
        let recipients = 0, pushed = 0;
        if (d.kind === "flex_morning" || d.kind === "flex_evening") {
          const morning = d.kind === "flex_morning";
          const wanted = flex.filter((s) => morning ? !first.has(s.id) && !marked.has(s.id) : lastKind.get(s.id) === "in");
          const got = await claimRecipients(admin, tenantId, d.slotKey, wanted.map((s) => `staff:${s.id}`));
          const targets = wanted.filter((s) => got.has(`staff:${s.id}`));
          if (targets.length) {
            const title = morning ? "Good morning! Punch IN ⏰" : "Finishing up? Punch OUT 👋";
            const body = morning ? "If you are working today, please punch in." : "You are still punched in. Please punch out when you finish.";
            pushed = await push(targets.map((s) => ({ staffId: s.id })), { title, body, actionUrl: "/?tab=attendance" }, "reminder");
            await record(tenantId, `builtin_${d.kind}`, "staff", targets.map((s) => ({ staffId: s.id, title, message: body, type: d.kind, tabId: "attendance" })), pushed);
            recipients = targets.length;
          }
        } else {
          for (let [scope, ids] of groups) {
            const list = full.filter((s) => scope === "*" || s.location === scope);
            if (!list.length) continue;
            const where = scope === "*" ? "" : ` at ${scope}`;
            let title = "", body = "", tab = "attendance";
            if (d.kind === "daily_digest") {
              let total = 0, top = { name: "", m: 0 }; let working = 0, done = 0;
              const nowMs = Date.now();
              for (const s of list) {
                const a = first.get(s.id); if (!a) continue;
                const b = lastKind.get(s.id) === "out" ? last.get(s.id)! : null;
                const m = Math.max(0, ((b ? new Date(b).getTime() : nowMs) - new Date(a).getTime()) / 60000);
                total += m; if (m > top.m) top = { name: s.name, m };
                if (b) done++; else working++;
              }
              const present = list.filter((s) => first.has(s.id) || marked.has(s.id)).length;
              const lines = list.filter((s) => first.has(s.id)).slice(0, 6)
                .map((s) => `${s.name} ${hm(first.get(s.id)!, tz)}-${lastKind.get(s.id) === "out" ? hm(last.get(s.id)!, tz) : "now"}`);
              title = `Today's working hours${where} 🕖`;
              body = `${present}/${list.length} in · ${done} done · ${working} still in · total ${fmtH(total)}` +
                (present ? ` · avg ${fmtH(total / Math.max(1, done + working))}` : "") +
                (top.name ? ` · longest ${top.name} ${fmtH(top.m)}` : "") + (lines.length ? `\n${lines.join(", ")}` : "");
              tab = "dashboard";
            } else {
              const missing = list.filter((s) => !first.has(s.id) && !marked.has(s.id));
              if (!missing.length) continue; // everyone has attendance → stay silent
              const names = missing.slice(0, 5).map((s) => s.name).join(", ") + (missing.length > 5 ? ` +${missing.length - 5} more` : "");
              title = d.kind === "pending_phase1" ? "Attendance pending (morning) ✅" : "Attendance still pending (evening) ⚠️";
              body = `${missing.length} of ${list.length} staff${where} have no attendance yet: ${names}.`;
            }
            const got = await claimRecipients(admin, tenantId, d.slotKey, ids.map((id) => `user:${id}`));
            ids = ids.filter((id) => got.has(`user:${id}`));
            if (!ids.length) continue;
            const p = await push(ids.map((id) => ({ appUserId: id })), { title, body, actionUrl: `/?tab=${tab}` }, "report");
            await record(tenantId, `builtin_${d.kind}`, "managers", ids.map((id) => ({ appUserId: id, title, message: body, type: d.kind, tabId: tab })), p);
            recipients += ids.length; pushed += p;
          }
        }
        if (d.kind === "daily_digest") {
          // Personal 7 PM summary to every active staff member (present, absent or not marked).
          const got = await claimRecipients(admin, tenantId, d.slotKey, all.map((s) => `staff:${s.id}`));
          for (const s of all.filter((x) => got.has(`staff:${x.id}`))) {
            const a = first.get(s.id);
            const b = a && lastKind.get(s.id) === "out" ? last.get(s.id)! : null;
            const minutes = a ? Math.max(0, ((b ? new Date(b).getTime() : Date.now()) - new Date(a).getTime()) / 60000) : 0;
            const counts = monthCounts.get(s.id) || { present: 0, absent: 0 };
            const msg = buildStaffBriefing({
              name: s.name,
              day: {
                status: statusOf.get(s.id) || null,
                checkIn: a ? hm(a, tz) : null,
                checkOut: b ? hm(b, tz) : null,
                workedMinutes: minutes,
              },
              monthPresent: counts.present,
              monthAbsent: counts.absent,
              pendingLeave: pendingLeave.get(s.id) || 0,
              approvedLeaveTomorrow: leaveTomorrow.has(s.id),
            });
            const p = await push([{ staffId: s.id }], { ...msg, actionUrl: "/?tab=attendance" }, "report");
            await record(tenantId, "builtin_staff_daily", "staff", [{ staffId: s.id, title: msg.title, message: msg.body, type: "staff_daily", tabId: "attendance" }], p);
            recipients++; pushed += p;
          }
        }
        results.push({ tenant_id: tenantId, kind: d.kind, slot: d.slotKey, recipients, pushed });
      }
    } catch (e) {
      console.error("built-in alerts failed for tenant", tenantId, (e as Error).message);
    }
  }
  await admin.from("builtin_alert_sends").delete().lt("created_at", new Date(Date.now() - 14 * 86400_000).toISOString());
  return results;
}

/** Meal headcount summaries for kitchen in-charge (and managers) before each meal: who is coming and who has not confirmed. */
export const KITCHEN_SLOTS = [
  { meal: "breakfast", at: "07:30", label: "Breakfast" },
  { meal: "lunch", at: "11:30", label: "Lunch" },
  { meal: "dinner", at: "19:00", label: "Dinner" },
] as const;

export async function runKitchenSummaries(admin: any, push: Push, record: RecordFn) {
  const results: any[] = [];
  const { data: tenants } = await admin.from("tenants").select("id").limit(1000);
  for (const t of tenants || []) {
    const tenantId = t.id;
    try {
      const { data: pref } = await admin.from("notification_preferences").select("timezone").eq("tenant_id", tenantId).maybeSingle();
      const tz = pref?.timezone || "Asia/Kolkata";
      const now = localNow(tz);
      const slot = KITCHEN_SLOTS.find((k) => { const m = Number(k.at.slice(0, 2)) * 60 + Number(k.at.slice(3)); return now.minutes >= m && now.minutes <= m + 14; });
      if (!slot) continue;
      const users = await managersFor(admin, tenantId, ["kitchen_incharge", "admin", "manager"]);
      if (!users.length) continue;
      const [{ data: staff }, { data: att }, { data: meals }] = await Promise.all([
        admin.from("staff").select("id, name, location, room_number").eq("tenant_id", tenantId).eq("is_active", true).eq("staff_accommodation", "accommodation").limit(5000),
        admin.from("attendance").select("staff_id, status").eq("tenant_id", tenantId).eq("date", now.date).eq("is_part_time", false).limit(5000),
        admin.from("accommodation_meals").select("staff_id, in_room, food").eq("tenant_id", tenantId).eq("date", now.date).eq("meal", slot.meal).limit(5000),
      ]);
      const residents = (staff || []) as Array<{ id: string; name: string; location: string | null; room_number: string | null }>;
      if (!residents.length) continue;
      const status = new Map<string, string>((att || []).map((a: any) => [a.staff_id, a.status]));
      const entry = new Map<string, any>((meals || []).map((m: any) => [m.staff_id, m]));
      const verdict = (id: string) => {
        const e = entry.get(id), w = status.get(id);
        if (e) {
          if (e.food === "eating" || e.food === "parcel") return "coming";
          if (e.food === "skip" || e.in_room === "away") return "not";
          if (e.in_room === "in_room") return "coming";
        }
        if (w === "Present" || w === "Half Day") return "coming";
        return "missing"; // absent without an answer, or nothing marked yet
      };
      const slotKey = `${now.date}T${slot.at}@kitchen`;
      for (let [scope, ids] of byScope(users)) {
        const list = residents.filter((s) => scope === "*" || s.location === scope);
        if (!list.length) continue;
        const v = list.map((s) => ({ s, v: verdict(s.id) }));
        const coming = v.filter((x) => x.v === "coming").length;
        const parcel = list.filter((s) => entry.get(s.id)?.food === "parcel").length;
        const not = v.filter((x) => x.v === "not").length;
        const missing = v.filter((x) => x.v === "missing").map((x) => x.s.room_number ? `${x.s.name} (R${x.s.room_number})` : x.s.name);
        const title = `${slot.label} headcount 🍽️${scope === "*" ? "" : ` · ${scope}`}`;
        const body = `${coming} coming${parcel ? ` (${parcel} parcel)` : ""} · ${not} not coming · ${missing.length} not confirmed` +
          (missing.length ? `\nAsk: ${missing.slice(0, 6).join(", ")}${missing.length > 6 ? ` +${missing.length - 6} more` : ""}` : "");
        const got = await claimRecipients(admin, tenantId, slotKey, ids.map((id) => `user:${id}`));
        ids = ids.filter((id) => got.has(`user:${id}`));
        if (!ids.length) continue;
        const p = await push(ids.map((id) => ({ appUserId: id })), { title, body, actionUrl: "/?tab=kitchen" }, "report");
        await record(tenantId, "builtin_kitchen_meal", "managers", ids.map((id) => ({ appUserId: id, title, message: body, type: "kitchen_meal", tabId: "kitchen" })), p);
        results.push({ tenant_id: tenantId, kind: `kitchen_${slot.meal}`, recipients: ids.length, pushed: p });
      }
    } catch (e) {
      console.error("kitchen summary failed for tenant", tenantId, (e as Error).message);
    }
  }
  return results;
}

/** Daily 09:00 document expiry alerts: one digest per manager scope, plus a personal note to each staff member. */
export async function runDocExpiryAlerts(admin: any, push: Push, record: RecordFn) {
  const results: any[] = [];
  const { data: tenants } = await admin.from("tenants").select("id").limit(1000);
  for (const t of tenants || []) {
    const tenantId = t.id;
    try {
      const { data: pref } = await admin.from("notification_preferences").select("timezone").eq("tenant_id", tenantId).maybeSingle();
      const now = localNow(pref?.timezone || "Asia/Kolkata");
      if (now.minutes < 9 * 60 || now.minutes > 9 * 60 + 14) continue;
      const horizon = new Date(Date.parse(now.date + "T00:00:00Z") + 31 * 86400_000).toISOString().slice(0, 10);
      const { data: docs } = await admin.from("staff_documents").select("staff_id, staff_name, location, doc_type, expiry_date")
        .eq("tenant_id", tenantId).lte("expiry_date", horizon).limit(5000);
      const due = (docs || []).filter((d: any) => shouldAlertDoc(d.expiry_date, now.date));
      if (!due.length) continue;
      const slotKey = `${now.date}@docs`;
      const label = (d: any) => { const n = docDaysLeft(d.expiry_date, now.date); return n < 0 ? `expired ${-n}d ago` : n === 0 ? "expires today" : `in ${n}d`; };
      const users = await managersFor(admin, tenantId, ["admin", "manager"]);
      for (let [scope, ids] of byScope(users)) {
        const list = due.filter((d: any) => scope === "*" || d.location === scope);
        if (!list.length) continue;
        const got = await claimRecipients(admin, tenantId, slotKey, ids.map((id) => `user:${id}`));
        ids = ids.filter((id) => got.has(`user:${id}`));
        if (!ids.length) continue;
        const title = `📄 ${list.length} staff document${list.length > 1 ? "s" : ""} need renewal`;
        const body = list.slice(0, 6).map((d: any) => `${d.staff_name} – ${d.doc_type} ${label(d)}`).join("\n") + (list.length > 6 ? `\n+${list.length - 6} more` : "");
        const p = await push(ids.map((id) => ({ appUserId: id })), { title, body, actionUrl: "/" }, "report");
        await record(tenantId, "builtin_doc_expiry", "managers", ids.map((id) => ({ appUserId: id, title, message: body, type: "doc_expiry", tabId: "documents" })), p);
        results.push({ tenant_id: tenantId, kind: "doc_expiry_managers", recipients: ids.length, pushed: p });
      }
      const byStaff = new Map<string, any[]>();
      for (const d of due) byStaff.set(d.staff_id, [...(byStaff.get(d.staff_id) || []), d]);
      const got = await claimRecipients(admin, tenantId, slotKey, [...byStaff.keys()].map((id) => `staff:${id}`));
      for (const [staffId, list] of byStaff) {
        if (!got.has(`staff:${staffId}`)) continue;
        const title = "📄 Document renewal needed";
        const body = list.map((d: any) => `${d.doc_type} ${label(d)}`).join(", ") + ". Please renew and share with HR.";
        const p = await push([{ staffId }], { title, body, actionUrl: "/" }, "report");
        await record(tenantId, "builtin_doc_expiry", "staff", [{ staffId, title, message: body, type: "doc_expiry", tabId: "documents" }], p);
      }
      results.push({ tenant_id: tenantId, kind: "doc_expiry_staff", recipients: got.size });
    } catch (e) {
      console.error("document expiry alerts failed for tenant", tenantId, (e as Error).message);
    }
  }
  return results;
}
