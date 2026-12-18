// Signs and delivers webhook events to a tenant's configured endpoints.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { findAppUserForAuth } from "../_shared/caller.ts";
import { dispatchWebhook } from "../_shared/webhooks.ts";
import { webhookSubject } from "../_shared/accessRules.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-session-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // caller must be an active admin/manager of the tenant
  const legacyToken = req.headers.get("x-session-token");
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let caller: any = null;

  if (bearer) {
    const { data: { user } } = await admin.auth.getUser(bearer);
    if (user) {
      caller = await findAppUserForAuth(admin, user, "id, role, tenant_id, is_active");
    }
  } else if (legacyToken) {
    const { data: session } = await admin.from("app_sessions")
      .select("user_id, expires_at, is_valid").eq("token", legacyToken).eq("is_valid", true).maybeSingle();
    if (session && new Date(session.expires_at).getTime() > Date.now()) {
      const { data } = await admin.from("app_users").select("id, role, tenant_id, is_active").eq("id", session.user_id).maybeSingle();
      caller = data;
    }
  }

  if (!caller?.is_active || !["admin", "manager"].includes(caller.role)) return json({ error: "Unauthorized" }, 401);

  const body = await req.json().catch(() => ({}));
  const event = String(body?.event || "");
  // The browser only names a stored record; the details sent out are read
  // from the database, so nobody can push invented or private text to a webhook.
  const subject = webhookSubject(event, body?.payload, caller.role);
  if ("error" in subject) return json({ error: subject.error }, subject.status);
  if (!caller.tenant_id) return json({ error: "Unauthorized" }, 401);
  let payload: Record<string, unknown> = { message: "Test event" };
  if (subject.kind === "run") {
    const { data: run } = await admin.from("payroll_runs")
      .select("id, month, year, status, headcount, total_net")
      .eq("id", subject.id).eq("tenant_id", caller.tenant_id).maybeSingle();
    if (!run || (subject.approved && !["Approved", "Locked"].includes(run.status))) return json({ error: "Unknown record" }, 404);
    payload = { run_id: run.id, month: run.month, year: run.year, status: run.status, headcount: run.headcount, total_net: run.total_net };
  } else if (subject.kind === "payslip") {
    const { data: link } = await admin.from("payslip_links")
      .select("id, staff_id, month, year, expires_at, revoked_at")
      .eq("id", subject.id).eq("tenant_id", caller.tenant_id).maybeSingle();
    if (!link || link.revoked_at) return json({ error: "Unknown record" }, 404);
    payload = { payslip_link_id: link.id, staff_id: link.staff_id, month: link.month, year: link.year, expires_at: link.expires_at };
  }

  try {
    const results = await dispatchWebhook(admin, caller.tenant_id, event, payload);
    return json({ delivered: results.filter(r => r.ok).length, attempted: results.length, results });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Dispatch failed" }, 500);
  }
});
