// Cloud-push endpoint for biometric devices (eSSL / ZKTeco cloud-enabled,
// Suprema, generic webhook). Accepts punches in a small, well-defined JSON
// shape and inserts them into punch_events, automatically auto-aggregating
// into attendance table with real-time IN/OUT times.
//
// Auth: the company's own device key in `Authorization: Bearer <key>`, `x-device-token`
//       or `?token=<key>`. The key is derived on the server per company (see _shared/deviceToken.ts),
//       shown only to that company's administrator, and limits every punch to that company's staff.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { mergeAttendance } from "../_shared/attendanceMerge.ts";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { deviceTokenFor, tenantFromDeviceToken } from "../_shared/deviceToken.ts";
import { resolveCaller } from "../_shared/caller.ts";
import { wallClock } from "../_shared/deviceTime.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
  auth: { persistSession: false, autoRefreshToken: false },
});

interface IncomingPunch {
  device_id?: string | number;
  deviceId?: string | number;
  employee_code?: string | number;
  enrollNumber?: string | number;
  timestamp?: string;
  time?: string;
  recordTime?: string;
  kind?: string;
  direction?: string;
  device_name?: string;
  deviceName?: string;
  location?: string;
}

function pickDeviceId(p: IncomingPunch): string | null {
  const v = p.device_id ?? p.deviceId ?? p.employee_code ?? p.enrollNumber;
  if (v === undefined || v === null || v === "") return null;
  return String(v).trim();
}

function pickTime(p: IncomingPunch): string | null {
  const v = p.timestamp ?? p.time ?? p.recordTime;
  return v ? String(v).trim() : null;
}

function normalizeKind(raw?: string): "in" | "out" | "break_in" | "break_out" | "unknown" {
  const v = (raw || "").toLowerCase().replace(/[\s-]/g, "");
  if (v === "in" || v === "checkin" || v === "0") return "in";
  if (v === "out" || v === "checkout" || v === "1") return "out";
  if (v === "breakin" || v === "breakstart" || v === "2" || v === "4") return "break_in";
  if (v === "breakout" || v === "breakend" || v === "3" || v === "5") return "break_out";
  return "unknown";
}

function pad(n: number) {
  return n.toString().padStart(2, "0");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const url = new URL(req.url);

    // Administrators fetch their company's device key here (signed-in session required).
    if (url.searchParams.get("action") === "issue_token") {
      const r = await resolveCaller(admin, req);
      if (!r.ok || !r.caller) return json({ error: r.error ?? "Unauthorized" }, r.status ?? 401);
      if (r.caller.role !== "admin" || !r.caller.tenant_id) return json({ error: "Only an administrator can view the device key" }, 403);
      return json({ token: await deviceTokenFor(r.caller.tenant_id) });
    }

    // --- Auth: per-company device key ---
    const headerToken = req.headers.get("x-device-token")
      ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    const tenantId = (await tenantFromDeviceToken(headerToken)) ?? (await tenantFromDeviceToken(url.searchParams.get("token")));
    if (!tenantId) {
      return json({ error: "Unauthorized" }, 401);
    }

    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    const { data: tzPref } = await admin.from("notification_preferences")
      .select("timezone").eq("tenant_id", tenantId).limit(1).maybeSingle();
    const deviceTimeZone = tzPref?.timezone || "Asia/Kolkata";

    let body: any;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }

    const list: IncomingPunch[] = Array.isArray(body)
      ? body
      : Array.isArray(body?.punches)
        ? body.punches
        : [body];

    if (list.length === 0) {
      return json({ ok: true, inserted: 0, skipped: 0, errors: [] });
    }

    // --- Map device_id -> staff ---
    const deviceIds = Array.from(new Set(
      list.map(pickDeviceId).filter((v): v is string => !!v),
    ));

    if (deviceIds.length === 0) {
      return json({ error: "No valid device_id in payload" }, 400);
    }

    // --- Update Device Status Heartbeats ---
    for (const devId of deviceIds) {
      const samplePunch = list.find(p => pickDeviceId(p) === devId);
      const devName = samplePunch?.device_name ?? samplePunch?.deviceName ?? `eSSL-Terminal-${devId}`;
      const loc = samplePunch?.location ?? 'Main';
      try {
        await admin.from("device_status").upsert({
          device_id: devId,
          device_name: devName,
          location: loc,
          last_seen_at: new Date().toISOString(),
          status: "online",
          tenant_id: tenantId,
        }, { onConflict: "device_id,tenant_id" });
      } catch (e) {
        console.warn("device_status heartbeat error:", e);
      }
    }

    const { data: staffRows, error: staffErr } = await admin
      .from("staff")
      .select("id, name, location, floor, device_id, tenant_id")
      .eq("tenant_id", tenantId)
      .in("device_id", deviceIds);

    if (staffErr) {
      return json({ error: "Staff lookup failed", details: staffErr.message }, 500);
    }

    const staffMap = new Map<string, { id: string; name: string; location: string; floor?: string; tenant_id?: string }>();
    for (const s of staffRows ?? []) {
      if (s.device_id) staffMap.set(String(s.device_id).trim(), {
        id: s.id, name: s.name, location: s.location, floor: s.floor, tenant_id: s.tenant_id,
      });
    }

    // --- Build inserts with deduplication ---
    const rows: any[] = [];
    const breakOps: Array<{ kind: "break_in" | "break_out"; staff: any; date: string; time: string; deviceLabel: string | null }> = [];
    const affectedStaffDates = new Set<string>(); // staffId|date
    const errors: any[] = [];
    let skipped = 0;

    for (const p of list) {
      const dev = pickDeviceId(p);
      const rawTime = pickTime(p);
      const clock = rawTime ? wallClock(rawTime, deviceTimeZone) : null;
      if (!dev || !clock) {
        skipped++;
        errors.push({ punch: p, reason: !dev ? "missing device_id" : "missing/invalid timestamp" });
        continue;
      }
      const s = staffMap.get(dev);
      if (!s) {
        skipped++;
        errors.push({ device_id: dev, reason: "unknown device_id (no matching staff)" });
        continue;
      }
      const kind = normalizeKind(p.kind ?? p.direction);
      const date = clock.date;
      const seconds = Number(rawTime?.match(/[T ]\d{2}:\d{2}:(\d{2})/)?.[1] || 0);
      const time = `${pad(Math.floor(clock.minutes / 60))}:${pad(clock.minutes % 60)}:${pad(seconds)}`;
      const deviceLabel = p.device_name ?? p.deviceName ?? null;

      // 120-second rapid double-punch check
      const { data: existing } = await admin.from("punch_events")
        .select("event_time")
        .eq("staff_id", s.id)
        .eq("date", date)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (existing && existing.event_time) {
        const [eh, em, es] = existing.event_time.split(":").map(Number);
        const prevSecs = eh * 3600 + em * 60 + (es || 0);
        const currSecs = clock.minutes * 60 + seconds;
        if (Math.abs(currSecs - prevSecs) < 120) {
          skipped++;
          errors.push({ staff: s.name, time, reason: "rapid double-tap within 120s (deduplicated)" });
          continue;
        }
      }

      rows.push({
        staff_id: s.id,
        staff_name: s.name,
        location: p.location || s.location,
        date,
        event_time: time,
        kind,
        source: "device-push",
        device_label: deviceLabel,
        tenant_id: s.tenant_id,
      });

      affectedStaffDates.add(`${s.id}|${date}|${s.name}|${p.location || s.location}|${s.floor || ''}|${s.tenant_id || ''}`);

      if (kind === "break_in" || kind === "break_out") {
        breakOps.push({ kind, staff: s, date, time, deviceLabel });
      }
    }

    let inserted = 0;
    if (rows.length > 0) {
      const { error: insErr } = await admin.from("punch_events").insert(rows);
      if (insErr) {
        return json({ error: "Insert failed", details: insErr.message, skipped, errors }, 500);
      }
      inserted = rows.length;
    }

    // --- Real-time Auto-Attendance Aggregation ---
    let attendanceUpdated = 0;
    for (const key of Array.from(affectedStaffDates)) {
      const [staffId, date, staffName, location, floor, tenantId] = key.split("|");
      try {
        if (await mergeAttendance(admin, { staffId, date, staffName, location, floor: floor || null, tenantId: tenantId || null })) attendanceUpdated++;
      } catch (ae) {
        console.error("Auto-attendance aggregation failed:", ae);
      }
    }

    // Apply break events
    let breaksOpened = 0, breaksClosed = 0;
    for (const op of breakOps) {
      try {
        if (op.kind === "break_in") {
          await admin.from("break_events").insert({
            staff_id: op.staff.id,
            staff_name: op.staff.name,
            location: op.staff.location,
            date: op.date,
            start_time: op.time,
            source: "biometric",
            device_label: op.deviceLabel,
          });
          breaksOpened++;
        } else {
          const { data: open } = await admin.from("break_events").select("*")
            .eq("staff_id", op.staff.id).is("end_time", null)
            .order("start_time", { ascending: false }).limit(1).maybeSingle();
          if (open) {
            const [sh, sm, ss] = open.start_time.split(":").map(Number);
            const [eh, em, es] = op.time.split(":").map(Number);
            const dur = Math.max(0, Math.round(((eh * 3600 + em * 60 + (es || 0)) - (sh * 3600 + sm * 60 + (ss || 0))) / 60));
            await admin.from("break_events").update({
              end_time: op.time,
              duration_minutes: dur,
            }).eq("id", open.id);
            breaksClosed++;
          }
        }
      } catch (be) {
        console.error("break op failed:", be);
      }
    }

    return json({ ok: true, inserted, skipped, errors, attendanceUpdated, breaksOpened, breaksClosed });
  } catch (e: any) {
    console.error("device-push error:", e);
    return json({ error: e?.message ?? "Internal error" }, 500);
  }
});

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
