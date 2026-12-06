// Staff phone punch, decided and written only on the server.
// The phone never chooses the time, the staff member or the order of punches.
// deno-lint-ignore-file no-explicit-any
import { decideSelfPunch } from "../_shared/selfPunch.ts";
import { distanceMeters, localStamp } from "../_shared/fingerprintPunch.ts";
import { trustedPunchStatus } from "./trustedPunchStatus.ts";

export async function handleSelfPunch(admin: any, user: any, role: string, body: any, headers: Record<string, string>): Promise<Response> {
  const reply = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...headers, "Content-Type": "application/json" } });
  if (role !== "staff") return reply({ error: "Only staff can punch for themselves here." }, 403);
  const v = (body?.values && typeof body.values === "object") ? body.values : {};

  const { data: st } = await admin.from("staff").select("id, name, location, floor, shift, designation, shift_window, is_active, tenant_id").eq("id", user.id).maybeSingle();
  if (!st || st.is_active === false) return reply({ error: "Your staff profile is not active." }, 403);
  const tenant = st.tenant_id;

  const audit = (action: string, details: string, metadata: Record<string, unknown> = {}) =>
    admin.from("audit_logs").insert({ tenant_id: tenant, action, staff_id: String(st.id), staff_name: st.name, details, performed_by: st.name ?? "staff", metadata: { source: "staff_phone", ...metadata } })
      .then(() => undefined, () => undefined);

  const { data: pref } = await admin.from("notification_preferences").select("timezone").eq("tenant_id", tenant).maybeSingle();
  const nowMs = Date.now();
  const { date, time } = localStamp(nowMs, pref?.timezone || "Asia/Kolkata");

  // Server-side branch fence: a phone can't skip the location check.
  const { data: loc } = await admin.from("locations").select("latitude, longitude, radius_meters")
    .eq("tenant_id", tenant).eq("name", st.location || "").maybeSingle();
  const lat = typeof v.lat === 'number' ? v.lat : NaN, lng = typeof v.lng === 'number' ? v.lng : NaN;
  const accuracy = typeof v.accuracy === 'number' ? v.accuracy : NaN;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat)>90 || Math.abs(lng)>180 || !Number.isFinite(accuracy) || accuracy<0 || accuracy>150) {
    return reply({ error: 'A valid live location is required. Turn on location and try again.' }, 422);
  }
  let dist: number | null = null;
  if (loc?.latitude != null && loc?.longitude != null) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return reply({ ok: false, title: "Location Required", error: "Turn on location to punch." }, 422);
    dist = distanceMeters({ lat, lng }, { lat: Number(loc.latitude), lng: Number(loc.longitude) });
    const radius = Number(loc.radius_meters) || 100;
    if (dist > radius) {
      await audit("punch_blocked_outside", `Phone punch blocked: ${Math.round(dist)} m from ${st.location}`, { distance: Math.round(dist), kind: v.kind });
      return reply({ ok: false, title: "Outside Work Location", error: `You are ${Math.round(dist)} m from ${st.location} (allowed ${radius} m).` }, 403);
    }
  }

  const { data: rec } = await admin.from("attendance").select("*")
    .eq("tenant_id", tenant).eq("staff_id", String(st.id)).eq("date", date).eq("is_part_time", false).maybeSingle();
  const { data: lastEv } = await admin.from("punch_events").select("created_at")
    .eq("tenant_id", tenant).eq("staff_id", String(st.id)).order("created_at", { ascending: false }).limit(1).maybeSingle();

  const d = decideSelfPunch(rec ? {
    arrivalTime: rec.arrival_time, leavingTime: rec.leaving_time,
    breakTimeOut: rec.break_time_out, breakTimeIn: rec.break_time_in, status: rec.status,
  } : null, String(v.kind ?? ""), nowMs, lastEv ? Date.parse(lastEv.created_at) : undefined);
  if (!d.ok) return reply({ ok: false, title: d.title, error: d.reason }, 409);

  const trusted = await trustedPunchStatus(admin, st, rec, d.kind, time);
  const { data, error } = await admin.rpc('save_self_punch', {
    p_staff: st.id, p_kind: d.kind, p_status: trusted.status, p_value: trusted.value,
    p_rule_type: trusted.ruleType, p_rules: trusted.rules, p_date: date, p_time: time,
    p_label: `Staff phone · ${d.kind}${dist != null ? ` · ${Math.round(dist)}m` : ''}`,
  });
  if (error) return reply({ error: String(error.message || 'Could not save the punch. Try again.') }, 409);
  return reply({ data });
}
