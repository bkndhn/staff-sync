// Staff phone punch, decided and written only on the server.
// The phone never chooses the time, the staff member or the order of punches.
// deno-lint-ignore-file no-explicit-any
import { decideSelfPunch, cleanSelfStatus, minutesBetween } from "../_shared/selfPunch.ts";
import { distanceMeters, localStamp } from "../_shared/fingerprintPunch.ts";

export async function handleSelfPunch(admin: any, user: any, role: string, body: any, headers: Record<string, string>): Promise<Response> {
  const reply = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...headers, "Content-Type": "application/json" } });
  if (role !== "staff") return reply({ error: "Only staff can punch for themselves here." }, 403);
  const v = (body?.values && typeof body.values === "object") ? body.values : {};

  const { data: st } = await admin.from("staff").select("id, name, location, floor, is_active, tenant_id").eq("id", user.id).maybeSingle();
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
  let dist: number | null = null;
  if (loc?.latitude != null && loc?.longitude != null) {
    const lat = Number(v.lat), lng = Number(v.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return reply({ ok: false, title: "Location Required", error: "Turn on location to punch." }, 422);
    dist = distanceMeters({ lat, lng }, { lat: Number(loc.latitude), lng: Number(loc.longitude) });
    const acc = Math.min(Math.max(Number(v.accuracy) || 0, 0), 100);
    const radius = Number(loc.radius_meters) || 100;
    if (dist - acc > radius) {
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

  const sug = cleanSelfStatus(v.status, v.attendance_value);
  const ruleType = typeof v.applied_rule_type === "string" ? v.applied_rule_type.slice(0, 40) : null;
  let ruleDetails: unknown = null;
  try { if (v.applied_rule_details && typeof v.applied_rule_details === "object" && JSON.stringify(v.applied_rule_details).length < 4000) ruleDetails = v.applied_rule_details; } catch { /* ignore */ }
  const statusFields = { status: sug.status, attendance_value: sug.value, applied_rule_type: ruleType, applied_rule_details: ruleDetails };

  // Every write only lands if the slot is still empty, so a double tap or two phones
  // can never create two Clock Ins or overwrite an earlier time.
  let saved: any[] | null = null;
  let err: any = null;
  if (d.kind === "in" && !rec) {
    const isSun = new Date(`${date}T00:00:00Z`).getUTCDay() === 0;
    ({ data: saved, error: err } = await admin.from("attendance").upsert({
      tenant_id: tenant, staff_id: String(st.id), staff_name: st.name, location: st.location, floor: st.floor ?? null, date,
      is_sunday: isSun, is_part_time: false, arrival_time: time, is_uninformed: false, ...statusFields,
    }, { onConflict: "staff_id,date,is_part_time", ignoreDuplicates: true }).select("*"));
  } else if (d.kind === "in") {
    ({ data: saved, error: err } = await admin.from("attendance").update({ arrival_time: time, is_uninformed: false, ...statusFields })
      .eq("id", rec.id).is("arrival_time", null).select("*"));
  } else if (d.kind === "break_out") {
    ({ data: saved, error: err } = await admin.from("attendance").update({ break_time_out: time, ...statusFields })
      .eq("id", rec.id).is("break_time_out", null).select("*"));
  } else if (d.kind === "break_in") {
    ({ data: saved, error: err } = await admin.from("attendance").update({ break_time_in: time, break_minutes: minutesBetween(rec.break_time_out, time), ...statusFields })
      .eq("id", rec.id).is("break_time_in", null).select("*"));
  } else {
    ({ data: saved, error: err } = await admin.from("attendance").update({ leaving_time: time, ...statusFields })
      .eq("id", rec.id).is("leaving_time", null).select("*"));
  }
  if (err) {
    console.error("[self_punch] write failed:", err.message);
    const locked = /locked/i.test(String(err.message));
    return reply({ ok: false, title: "Could not save", error: locked ? String(err.message) : "Could not save the punch. Try again." }, locked ? 409 : 500);
  }
  if (!saved || saved.length === 0) return reply({ ok: false, title: "Already punched", error: "This punch was already saved a moment ago." }, 409);

  await admin.from("punch_events").insert({
    tenant_id: tenant, staff_id: String(st.id), staff_name: st.name, location: st.location, date, event_time: time,
    kind: d.kind === "in" || d.kind === "break_in" ? "in" : "out", source: "web_portal",
    device_label: `Staff phone · ${d.kind}${dist != null ? ` · ${Math.round(dist)}m` : ""}`.slice(0, 120),
  });
  if (d.wasAbsent) await audit("absent_then_arrived", `${st.name} was marked Absent and clocked in at ${time.slice(0, 5)}`, { date });

  return reply({ data: { ok: true, kind: d.kind, time, date, wasAbsent: d.wasAbsent, record: saved[0] } });
}
