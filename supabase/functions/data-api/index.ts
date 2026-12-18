// Phase 3: Session-validated data API.
// Acts as a secure proxy in front of PostgREST so the frontend can call
// data operations using the app_sessions token instead of the anon key.
// Enforces role + location scoping server-side.
//
// Request shape:
//   POST /functions/v1/data-api
//   Headers: { 'x-session-token': '<token from app_sessions>' }
//   Body: { table, op, filters?, values?, columns?, order?, limit?, onConflict? }
//
// op ∈ 'select' | 'insert' | 'update' | 'upsert' | 'delete'

import { tenantAccessAllowed, upsertHitsOtherTenant } from "../_shared/accessRules.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleSelfPunch } from "./selfPunch.ts";
import { isPastLocked, LIMITED_ATTENDANCE_ROLES } from "../_shared/attendanceEditWindow.ts";
import {
  evaluateLoanDelete,
  evaluateLoanUpdate,
  parseThresholds,
  sanitizeLoanInsert,
} from "./loanPolicy.ts";
import { restrictToAllowlist } from "./writableFields.ts";
import {
  statutoryTableAllowed,
  statutoryColumnsAllowed,
  STATUTORY_HIDDEN_SETTING_KEYS,
} from "../_shared/statutoryIsolation.ts";


const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-session-token, x-tenant-id",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// ---------------------------------------------------------------------------
// Access Control List
//   read:  roles allowed to SELECT
//   write: roles allowed to INSERT/UPDATE/UPSERT/DELETE
//   locationScoped: when true, managers are auto-restricted to their location
//                    (using the column name supplied — usually 'location' or
//                    'location_id')
// ---------------------------------------------------------------------------
type Role = "admin" | "manager" | "staff" | "statutory_admin" | "supervisor" | "floor_supervisor" | "super_admin" | "petty_cash_manager" | "kitchen_incharge";
type Op = "select" | "insert" | "update" | "upsert" | "delete" | "qr_sign" | "qr_verify" | "server_time" | "self_punch";

interface TableAcl {
  read: Role[];
  write: Role[];
  locationCol?: string; // column to use for manager location-scoping
  floorCol?: string;    // column to use for supervisor floor-scoping
  staffIdCol?: string;  // column to use for staff user scoping
  tenantIdCol?: string; // override column for tenant scoping (default: 'tenant_id')
}

const ACL: Record<string, TableAcl> = {
  // ── Staff & Attendance ─────────────────────────────────────────────────────
  staff:                             { read: ["petty_cash_manager","kitchen_incharge","admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin","manager"],           locationCol: "location", floorCol: "floor", staffIdCol: "id" },
  attendance:                        { read: ["petty_cash_manager","kitchen_incharge","admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin","manager","statutory_admin","supervisor","floor_supervisor"], locationCol: "location", floorCol: "floor", staffIdCol: "staff_id" },
  punch_events:                      { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin","manager","supervisor","floor_supervisor"], locationCol: "location", staffIdCol: "staff_id" },
  push_subscriptions:                { read: ["admin","manager","staff","supervisor","floor_supervisor"],                                 write: ["admin","manager","staff","supervisor","floor_supervisor"], staffIdCol: "staff_id" },
  // ── Breaks ──────────────────────────────────────────────────────────────────
  break_events:                      { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin","manager","staff","supervisor","floor_supervisor"], locationCol: "location", staffIdCol: "staff_id" },
  break_types:                       { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin"] },
  break_policies:                    { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin"] },
  // ── Leave ───────────────────────────────────────────────────────────────────
  leave_requests:                    { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor"], locationCol: "location", staffIdCol: "staff_id" },
  // ── Loans ───────────────────────────────────────────────────────────────────
  loan_requests:                     { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin","manager","staff","statutory_admin"], locationCol: "location", staffIdCol: "staff_id" },
  // ── Advances / Payroll ──────────────────────────────────────────────────────
  advances:                          { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"],                               write: ["admin","manager"],           staffIdCol: "staff_id" },
  advance_entries:                   { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"],                               write: ["admin","manager"],           staffIdCol: "staff_id" },
  payroll_runs:                      { read: ["admin","staff","super_admin"],                                         write: ["admin"] },
  payroll_snapshots:                 { read: ["admin","staff","super_admin"],                                         write: ["admin"], staffIdCol: "staff_id" },
  salary_hikes:                      { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"],                               write: ["admin"],                     staffIdCol: "staff_id" },
  salary_manual_overrides:           { read: ["admin","super_admin"],                                                 write: ["admin"] },
  salary_disbursements:              { read: ["admin","staff","super_admin"],                                         write: ["admin"], staffIdCol: "staff_id" },
  payslip_links:                     { read: ["admin","super_admin"],                                                 write: ["admin"] },
  payout_batches:                    { read: ["admin","super_admin"],                                                 write: ["admin"] },
  payout_batch_items:                { read: ["admin","super_admin"],                                                 write: ["admin"] },
  // ── Face / Biometric ────────────────────────────────────────────────────────
  face_embeddings:                   { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"],                               write: ["admin","manager","staff"],   staffIdCol: "staff_id" },
  staff_fingerprints:                { read: ["admin","manager","supervisor","floor_supervisor","super_admin"], write: ["admin","manager"], },
  face_registration_logs:            { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"],                               write: ["admin","manager","staff"],   staffIdCol: "staff_id" },
  // ── Archive ─────────────────────────────────────────────────────────────────
  old_staff_records:                 { read: ["admin","staff","statutory_admin","supervisor","floor_supervisor","super_admin"],                                         write: ["admin"],                     staffIdCol: "original_staff_id" },
  // ── Part-Time ───────────────────────────────────────────────────────────────
  part_time_advance_tracking:        { read: ["admin","manager","supervisor","floor_supervisor","super_admin"],                          write: ["admin","manager","supervisor","floor_supervisor"], locationCol: "location" },
  part_time_settlements:             { read: ["admin","manager","supervisor","floor_supervisor","super_admin"],                          write: ["admin","manager","supervisor","floor_supervisor"], locationCol: "location" },

  // ── Config / Settings ───────────────────────────────────────────────────────
  app_settings:                      { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin"] },
  locations:                         { read: ["petty_cash_manager","kitchen_incharge","admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin"] },
  designations:                      { read: ["petty_cash_manager","kitchen_incharge","admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin"] },
  floors:                            { read: ["petty_cash_manager","kitchen_incharge","admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin"] },
  salary_categories:                 { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin"] },
  location_shift_config:             { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin"] },
  location_designation_shift_config: { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin"] },
  statutory_portal_config:           { read: ["admin","manager","staff","statutory_admin","super_admin"],              write: ["admin"] },
  statutory_policies:                { read: ["admin","manager","staff","statutory_admin","super_admin"],              write: ["admin"] },
  shift_rosters:                     { read: ["admin","manager","supervisor","floor_supervisor","super_admin"],                           write: ["admin","manager"], locationCol: "location", staffIdCol: "staff_id" },
  workflow_configs:                  { read: ["admin","manager","staff","supervisor","floor_supervisor","super_admin"], write: ["admin"] },
  staff_grievances:                  { read: ["admin","manager","staff","super_admin"],                                 write: ["admin","manager","staff"], staffIdCol: "staff_id" },
  device_status:                     { read: ["admin","manager","supervisor","floor_supervisor","super_admin"], write: ["admin","super_admin"] },
  loan_repayments:                   { read: ["admin","manager","staff","supervisor","floor_supervisor","super_admin"],                   write: ["admin","manager"], staffIdCol: "staff_id" },
  feature_toggles:                   { read: ["admin","manager","staff","supervisor","floor_supervisor","super_admin","statutory_admin"], write: ["admin","super_admin"], tenantIdCol: "tenant_id" },
  ai_insights:                       { read: ["admin","manager","super_admin","statutory_admin"], write: ["admin","manager"] },
  announcements:                     { read: ["admin","manager","staff","supervisor","floor_supervisor","super_admin","statutory_admin"], write: ["admin","manager"] },
  // ── Platform-level ──────────────────────────────────────────────────────────
  app_users:                         { read: ["petty_cash_manager","kitchen_incharge","admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["super_admin","admin"] },
  blacklisted_devices:               { read: ["admin","super_admin"], write: ["admin","super_admin"] },
  payroll_rules:                     { read: ["admin","manager","super_admin","statutory_admin"], write: ["admin","super_admin"] },
  // ── Tenants (self-scoped: the tenant's own PK is 'id', not 'tenant_id') ─
  tenants:                           { read: ["admin","statutory_admin","super_admin"], write: ["admin","super_admin"], tenantIdCol: "id" },
  tenant_subscriptions:              { read: ["admin","super_admin"], write: ["super_admin"] },

  // ── ESS Portal ────────────────────────────────────────────────────────
  profile_change_requests:      { read: ["admin","manager","staff","super_admin"], write: ["admin","manager","staff"], staffIdCol: "staff_id" },
  attendance_regularizations:   { read: ["admin","manager","staff","super_admin"], write: ["admin","manager","staff"], locationCol: "location", staffIdCol: "staff_id" },
  letter_requests:              { read: ["admin","manager","staff","super_admin"], write: ["admin","manager","staff"], staffIdCol: "staff_id" },
  holidays:                     { read: ["admin","manager","staff","statutory_admin","supervisor","floor_supervisor","super_admin"], write: ["admin"] },
  staff_notifications:          { read: ["admin","manager","staff","super_admin"], write: ["admin","manager","staff"], staffIdCol: "staff_id" },
  expense_claims:               { read: ["admin","manager","staff","supervisor","floor_supervisor","super_admin"], write: ["admin","manager","staff"], locationCol: "location", staffIdCol: "staff_id" },
  tax_declarations:             { read: ["admin","manager","staff","statutory_admin","super_admin"], write: ["admin","manager","staff","statutory_admin"], staffIdCol: "staff_id" },
  petty_cash_sheets:            { read: ["admin","super_admin","petty_cash_manager","manager"], write: ["admin","super_admin","petty_cash_manager","manager"], locationCol: "location" },
  petty_cash_staff_meals:       { read: ["admin","super_admin","petty_cash_manager","manager"], write: ["admin","super_admin","petty_cash_manager","manager"] },
  petty_cash_expenses:          { read: ["admin","super_admin","petty_cash_manager","manager"], write: ["admin","super_admin","petty_cash_manager","manager"] },
  // Kitchen in-charge (and managers) record who eats each meal at the staff room.
  accommodation_meals:          { read: ["admin","super_admin","manager","supervisor","floor_supervisor","kitchen_incharge"], write: ["admin","super_admin","manager","supervisor","floor_supervisor","kitchen_incharge"], locationCol: "location" },
  weekoff_swap_requests:        { read: ["admin","super_admin","manager","supervisor","floor_supervisor","staff"], write: ["admin","super_admin","manager","staff"], locationCol: "location", staffIdCol: "staff_id" },
  audit_logs:                   { read: ["admin","super_admin"], write: [] },
  staff_documents:              { read: ["admin","super_admin","manager"], write: ["admin","super_admin","manager"], locationCol: "location" },
  petty_cash_transports:        { read: ["admin","super_admin","petty_cash_manager","manager"], write: ["admin","super_admin","petty_cash_manager","manager"] },

  // ── Public API & webhooks (client admins only) ────────────────────────
  api_keys:                     { read: ["admin","super_admin"], write: ["admin","super_admin"] },
  webhook_endpoints:            { read: ["admin","super_admin"], write: ["admin","super_admin"] },
  webhook_deliveries:           { read: ["admin","super_admin"], write: ["admin","super_admin"] },

  // ── Notification alerts ───────────────────────────────────────────────
  notification_preferences:     { read: ["admin","manager","super_admin","statutory_admin"], write: ["admin","manager","super_admin"] },
  alert_schedules:              { read: ["admin","manager","super_admin"], write: ["admin","manager","super_admin"] },
  notification_log:             { read: ["admin","manager","super_admin"], write: ["admin","super_admin"] },
};


interface Filter { col: string; op: string; val: unknown }

interface Body {
  table: string;
  op: Op;
  columns?: string;
  filters?: Filter[];
  values?: Record<string, unknown> | Record<string, unknown>[];
  order?: { col: string; ascending?: boolean };
  limit?: number;
  onConflict?: string;
  single?: boolean;
}

// Only plain comparison filters may be invoked on the query builder.
const ALLOWED_FILTER_OPS = new Set([
  "eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "is", "in",
  "contains", "containedBy", "overlaps",
]);
const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)?$/;

class ClientError extends Error {}

function applyFilters(query: any, filters: Filter[] | undefined) {
  if (!filters) return query;
  if (!Array.isArray(filters)) throw new ClientError("Invalid filters");
  for (const f of filters) {
    if (!f || typeof f.op !== "string" || !ALLOWED_FILTER_OPS.has(f.op)) {
      throw new ClientError(`Unsupported filter op`);
    }
    if (typeof f.col !== "string" || !IDENT_RE.test(f.col)) {
      throw new ClientError("Invalid filter column");
    }
    const method = (query as any)[f.op];
    query = method.call(query, f.col, f.val);
  }
  return query;
}

// Columns that must never be returned to any client.
const SECRET_COLUMNS = new Set([
  "password_hash", "reset_pin", "reset_pin_hash", "pin_hash", "key_hash", "secret", "secret_hash",
  "reset_request_hash", "reset_request_code_hash",
]);

function stripSecrets(v: any): any {
  if (Array.isArray(v)) return v.map(stripSecrets);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      if (SECRET_COLUMNS.has(k)) continue;
      out[k] = val && typeof val === "object" ? stripSecrets(val) : val;
    }
    return out;
  }
  return v;
}

// Strict projection grammar: plain columns, "*", optional "alias:col", and
// one level of embedded resources "alias:target(col, col)" whose target maps to
// a table the caller's role may read. No casts, hints, JSON paths or nesting.
const PLAIN_COL_RE = /^(?:[a-z_][a-z0-9_]*:)?(?:\*|[a-z_][a-z0-9_]*)$/;
const EMBED_RE = /^(?:([a-z_][a-z0-9_]*):)?([a-z_][a-z0-9_]*)\(([^()]*)\)$/;
function splitTopLevel(s: string): string[] {
  const out: string[] = []; let depth = 0; let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth < 0) throw new ClientError("Invalid columns");
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  if (depth !== 0) throw new ClientError("Invalid columns");
  out.push(cur);
  return out.map((t) => t.trim()).filter(Boolean);
}
function assertSafeColumns(columns: string | undefined, role?: string) {
  if (!columns) return;
  if (typeof columns !== "string" || columns.length > 2000) throw new ClientError("Invalid columns");
  const lower = columns.toLowerCase();
  const tokens = lower.match(/[a-z_][a-z0-9_]*/g) ?? [];
  if (tokens.some((t) => SECRET_COLUMNS.has(t))) throw new ClientError("Requested column is not available");
  for (const part of splitTopLevel(lower)) {
    if (PLAIN_COL_RE.test(part)) continue;
    const m = part.match(EMBED_RE);
    if (!m) throw new ClientError("Invalid columns");
    const target = m[2];
    const table = ACL[target] ? target : (target.endsWith("_id") && ACL[target.slice(0, -3)] ? target.slice(0, -3) : null);
    if (!table || !role || !(ACL[table].read as string[]).includes(role)) throw new ClientError("Requested relation is not available");
    for (const inner of splitTopLevel(m[3])) {
      if (!/^(?:\*|[a-z_][a-z0-9_]*)$/.test(inner)) throw new ClientError("Invalid columns");
    }
  }
}

// Fields a non-super-admin may never set, per table.
const PROTECTED_WRITE_FIELDS: Record<string, string[]> = {
  app_users: ["auth_id", "tenant_id", "password_hash", "email_verified", "super_admin_role"],
  tenants: ["id", "staff_limit", "location_limit", "sub_user_limit", "plan", "status", "is_active", "slug", "expires_at", "trial_ends_at", "subscription_status"],
};
// Fields nobody but super_admin may set on any table (tenant is server-stamped).
const GLOBAL_PROTECTED_FIELDS = ["tenant_id", "created_at", "updated_at"];
// Compensation fields on staff that only admins may change.
const STAFF_COMPENSATION_FIELDS = [
  "basic_salary", "total_salary", "incentive", "hra", "meal_allowance", "meal_allowance_threshold",
  "salary_supplements", "initial_salary", "sunday_penalty", "salary_calculation_days",
  "allowance_calc_modes", "statutory_deductions", "is_statutory", "next_hike_date", "hike_interval_months",
  "exempt_from_late_deduction",
];
// Approval/decision fields a staff member can never set on their own requests.
const STAFF_DECISION_FIELDS = [
  "approved_by", "approved_at", "rejected_by", "rejected_at", "reviewed_by", "reviewed_at",
  "resolved_by", "resolved_at", "resolution", "resolution_note", "manager_comment", "admin_comment",
  "current_level", "approval_history", "paid_at", "paid_by", "approved_amount", "disbursed_at",
  "resolution_notes", "review_notes", "document_url",
];
const STAFF_ALLOWED_STATUS = new Set(["pending", "withdrawn", "cancelled", "Pending", "Withdrawn", "Cancelled"]);

function sanitizeWriteRows(
  table: string,
  rows: Array<Record<string, unknown>>,
  role: string,
): string | null {
  const isSuper = role === "super_admin";
  const protectedFields = isSuper ? [] : [...GLOBAL_PROTECTED_FIELDS, ...(PROTECTED_WRITE_FIELDS[table] ?? [])];
  for (const r of rows) {
    if (!r || typeof r !== "object" || Array.isArray(r)) return "Invalid row";
    for (const k of Object.keys(r)) {
      if (!IDENT_RE.test(k) || k.includes(".")) return "Invalid field name";
      if (protectedFields.includes(k)) delete r[k];
      if (SECRET_COLUMNS.has(k) && k !== "password_hash") delete r[k];
    }
    // password hashes may only be cleared, never set, through this API
    if ("password_hash" in r && r.password_hash !== null) delete r.password_hash;
    if (!isSuper && table === "app_users" && "role" in r) {
      const allowedRoles = ["admin", "manager", "staff", "statutory_admin", "supervisor", "floor_supervisor", "petty_cash_manager", "kitchen_incharge"];
      if (!allowedRoles.includes(String(r.role))) return "Role not permitted";
    }
    if (table === "staff" && role !== "admin" && !isSuper) {
      if (STAFF_COMPENSATION_FIELDS.some((f) => f in r)) return "Only administrators can change salary details";
    }
    if (role === "staff") {
      for (const f of STAFF_DECISION_FIELDS) delete r[f];
      if ("status" in r && table !== "attendance" && table !== "break_events" && table !== "push_subscriptions"
          && table !== "face_embeddings" && table !== "face_registration_logs" && table !== "staff_notifications"
          && !STAFF_ALLOWED_STATUS.has(String(r.status))) {
        return "Status change not permitted";
      }
    }
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const legacyToken = req.headers.get("x-session-token");
    const authHeader = req.headers.get("authorization");
    let jwt = "";
    if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
      jwt = authHeader.substring(7);
    }
    
    if (!legacyToken && !jwt) {
      return new Response(JSON.stringify({ error: "Missing session token or authorization header" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const body = (await req.json()) as Body;

    // Server-authoritative clock. Clients use this to correct a tampered
    // device clock before recording a punch. No table access involved.
    if (body?.op === "server_time") {
      return new Response(JSON.stringify({ data: { now: new Date().toISOString() } }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const isQrOp = body?.op === ("qr_sign" as Op) || body?.op === ("qr_verify" as Op) || body?.op === ("self_punch" as Op);
    if (!isQrOp && (!body?.table || !body?.op)) {
      return new Response(JSON.stringify({ error: "table and op are required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }


    const acl = ACL[body.table] ?? (isQrOp ? { read: [], write: [] } as TableAcl : undefined);
    if (!acl) {
      return new Response(JSON.stringify({ error: `Table not exposed: ${body.table}` }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    let user: any = null;

    if (jwt) {
      // Validate Supabase Auth JWT
      const { data: { user: authUser }, error: authErr } = await admin.auth.getUser(jwt);
      if (authErr || !authUser) {
        return new Response(JSON.stringify({ error: "Invalid or expired authorization token" }),
          { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }


      // Find user in app_users by auth_id first, then email fallback
      let { data: uRow, error: uErr } = await admin
        .from("app_users")
        .select("id, role, location, location_id, floor, floor_id, is_active, tenant_id, auth_id, email")
        .eq("auth_id", authUser.id)
        .maybeSingle();

      // Fallback: link by email only when the sign-in email is confirmed and the
      // profile is not yet linked to another sign-in account.
      if (!uRow && authUser.email && authUser.email_confirmed_at) {
        const { data: uRowByEmail, error: eErr } = await admin
          .from("app_users")
          .select("id, role, location, location_id, floor, floor_id, is_active, tenant_id, auth_id, email")
          .eq("email", authUser.email)
          .is("auth_id", null)
          .maybeSingle();
        if (eErr) console.error("[data-api] email fallback error:", eErr.message);
        if (uRowByEmail) {
          const { data: linked } = await admin.from("app_users").update({ auth_id: authUser.id })
            .eq("id", uRowByEmail.id).is("auth_id", null).select("id").maybeSingle();
          uRow = linked ? { ...uRowByEmail, auth_id: authUser.id } : null;
        }
      }

      if (uErr) console.error("[data-api] app_users auth_id lookup error:", uErr.message);
      
      user = uRow;

    } else if (legacyToken) {
      // Validate legacy session
      const { data: session, error: sErr } = await admin
        .from("app_sessions")
        .select("user_id, role, expires_at, is_valid")
        .eq("token", legacyToken)
        .eq("is_valid", true)
        .maybeSingle();

      if (sErr || !session || new Date(session.expires_at).getTime() < Date.now()) {
        return new Response(JSON.stringify({ error: "Invalid or expired legacy session" }),
          { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      if (session.role === "staff") {
        const { data: sRow } = await admin
          .from("staff")
          .select("id, location, floor, is_active, tenant_id")
          .eq("id", session.user_id)
          .maybeSingle();
        if (sRow) {
          user = { ...sRow, role: "staff", is_active: sRow.is_active ?? true };
        }
      } else {
        const { data: uRow } = await admin
          .from("app_users")
          .select("id, role, location, location_id, floor, floor_id, is_active, tenant_id")
          .eq("id", session.user_id)
          .maybeSingle();
        user = uRow;
      }
    }

    if (!user) {
      console.error("[data-api] No app_users row found — user not in app_users table");
      return new Response(JSON.stringify({ error: "User profile not found. Please contact your administrator." }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    if (!user.is_active) {
      console.error("[data-api] User is_active=false for user:", user.id);
      return new Response(JSON.stringify({ error: "User account is deactivated." }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const role = (user.role as Role) ?? "staff";

    // A suspended company's records are closed, even to sessions issued earlier.
    if (user.tenant_id && role !== "super_admin") {
      const { data: tenantRow } = await admin.from("tenants").select("status").eq("id", user.tenant_id).maybeSingle();
      if (!tenantAccessAllowed(tenantRow?.status, body.table, body.op)) {
        return new Response(JSON.stringify({ error: "This client account is suspended. Contact your provider." }),
          { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
    }

    // ── Attendance QR codes: signed and verified server-side only ─────────────
    // ── Staff phone punch: time, order and identity decided on the server ──────
    if (body.op === "self_punch") {
      return await handleSelfPunch(admin, user, role, body, corsHeaders);
    }

    if (body.op === "qr_sign" || body.op === "qr_verify") {
      const qrKey = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode("attendance-qr:" + Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")),
        { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
      );
      const sign = async (data: string) => {
        const buf = await crypto.subtle.sign("HMAC", qrKey, new TextEncoder().encode(data));
        return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
      };
      const reply = (d: unknown, status = 200) => new Response(JSON.stringify(d),
        { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      const qb = body as unknown as { location?: string; payload?: string; window?: number };
      if (body.op === "qr_sign") {
        if (!["admin", "manager", "supervisor", "floor_supervisor", "super_admin"].includes(role)) {
          return reply({ error: "Not permitted" }, 403);
        }
        const loc = String(qb.location ?? "").slice(0, 200);
        if (!loc) return reply({ error: "location required" }, 400);
        const ts = Math.floor(Date.now() / 1000);
        const sig = await sign(`${user.tenant_id ?? ""}:${loc}:${ts}`);
        return reply({ data: { payload: JSON.stringify({ loc, ts, sig }) } });
      }
      try {
        const p = JSON.parse(String(qb.payload ?? ""));
        if (!p?.loc || !p?.ts || !p?.sig) return reply({ data: { valid: false, reason: "Invalid QR format" } });
        if (user.location && p.loc !== user.location) {
          return reply({ data: { valid: false, reason: "QR code is for a different branch/location" } });
        }
        const win = Math.min(Math.max(Number(qb.window) || 7, 3), 60) + 45;
        if (Math.abs(Math.floor(Date.now() / 1000) - Number(p.ts)) > win) {
          return reply({ data: { valid: false, reason: "QR code has expired. Please scan the current one." } });
        }
        const expected = await sign(`${user.tenant_id ?? ""}:${p.loc}:${p.ts}`);
        if (expected !== p.sig) return reply({ data: { valid: false, reason: "Invalid signature. Fake QR code detected." } });
        return reply({ data: { valid: true } });
      } catch {
        return reply({ data: { valid: false, reason: "Malformed QR data" } });
      }
    }
    const isSuper = role === "super_admin";
    const isRead = body.op === "select";
    const allowed = isRead ? acl.read : acl.write;
    if ((body.table === "audit_logs" && !isRead) || (!isSuper && !allowed.includes(role))) {
      console.error(`[data-api] Role '${role}' not permitted for ${body.op} on ${body.table}`);
      return new Response(JSON.stringify({ error: `Role '${role}' not permitted to ${body.op} ${body.table}` }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // ---- Tenant isolation -------------------------------------------------
    // Every tenant-scoped table is filtered by the caller's tenant_id.
    // A super_admin may target a specific client with the x-tenant-id header;
    // without it they operate across all clients (read-only dashboards).
    const headerTenant = req.headers.get("x-tenant-id");
    const tenantId = isSuper ? (headerTenant || null) : (user.tenant_id as string | null);

    console.log(`[data-api] role=${role}, tenantId=${tenantId}, table=${body.table}, op=${body.op}`);

    if (!isSuper && !tenantId) {
      console.error("[data-api] Non-super user has no tenant_id. User:", user.id, "role:", role);
      return new Response(JSON.stringify({ error: "User is not assigned to a client. Please run the setup SQL to assign tenant_id." }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    if (isSuper && !tenantId && body.op !== "select") {
      return new Response(JSON.stringify({ error: "Select a client (x-tenant-id) before writing data" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Location + floor scoping
    const scopeFilters: Filter[] = [];
    const tenantCol = acl.tenantIdCol || "tenant_id";
    if (tenantId) scopeFilters.push({ col: tenantCol, op: "eq", val: tenantId });

    // Statutory sign-in: server-enforced staff isolation, not just a filtered screen.
    // No embedded relations: PostgREST would otherwise return unscoped child rows.
    let statutoryStaffIds: Set<string> | null = null;
    if (role === "statutory_admin") {
      const denyS = (msg: string) => new Response(JSON.stringify({ error: msg }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      if (!statutoryTableAllowed(body.table, acl.staffIdCol)) return denyS("This record is not available");
      if (!statutoryColumnsAllowed(body.columns)) return denyS("Embedded records are not available");
      const { data: scopedStaff, error: scopedError } = await admin.from("staff").select("id")
        .eq("tenant_id", tenantId).eq("is_statutory", true).limit(10000);
      if (scopedError) return denyS("Staff access could not be verified");
      statutoryStaffIds = new Set((scopedStaff || []).map((s) => String(s.id)));
      if (acl.staffIdCol) {
        scopeFilters.push({
          col: acl.staffIdCol,
          op: "in",
          val: statutoryStaffIds.size ? [...statutoryStaffIds] : ["00000000-0000-0000-0000-000000000000"],
        });
      }
      if (body.table === "app_settings") {
        for (const key of STATUTORY_HIDDEN_SETTING_KEYS) scopeFilters.push({ col: "key", op: "neq", val: key });
      }
    }
    if (role === "manager" && acl.locationCol && user.location) {
      scopeFilters.push({ col: acl.locationCol, op: "eq", val: user.location });
    }
    if (role === "supervisor" || role === "floor_supervisor") {
      if (!user.location) {
        return new Response(JSON.stringify({ error: "Supervisor is not assigned to a location" }),
          { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      // Only enforce floor requirement for floor_supervisor on tables that have a floor column
      if (role === "floor_supervisor" && acl.floorCol && !user.floor) {
        // floor_supervisor without a floor: floor scope skipped
      }
      if (acl.locationCol && user.location) {
        scopeFilters.push({ col: acl.locationCol, op: "eq", val: user.location });
      }
      if (acl.floorCol && user.floor) {
        scopeFilters.push({ col: acl.floorCol, op: "eq", val: user.floor });
      }
    }
    if (role === "staff" && acl.staffIdCol && user.id) {
      scopeFilters.push({ col: acl.staffIdCol, op: "eq", val: user.id });
    }

    // Login profiles: only administrators see other people's accounts; everyone else sees only their own.
    if (body.table === "app_users" && role !== "admin" && !isSuper) {
      scopeFilters.push({ col: "id", op: "eq", val: user.id });
    }

    // Petty Cash Handler: hard-locked to their assigned zone (location)
    // Kitchen in-charge: locked to their branch, and to their own login row.
    if (role === "kitchen_incharge") {
      if (!user.location) return new Response(JSON.stringify({ error: "Kitchen in-charge is not assigned to a branch" }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      if (acl.locationCol) scopeFilters.push({ col: acl.locationCol, op: "eq", val: user.location });
      if (body.table === "app_users") scopeFilters.push({ col: "id", op: "eq", val: user.id });
    }

    if (role === "petty_cash_manager") {
      const deny = (msg: string) => new Response(JSON.stringify({ error: msg }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      if (!user.location) return deny("Petty Cash Handler is not assigned to a zone");
      if (acl.locationCol) {
        scopeFilters.push({ col: acl.locationCol, op: "eq", val: user.location });
      }
      if (body.table === "app_users") scopeFilters.push({ col: "id", op: "eq", val: user.id });
      const PC_CHILD = ["petty_cash_staff_meals", "petty_cash_expenses", "petty_cash_transports"];
      if (PC_CHILD.includes(body.table)) {
        const ids = new Set<string>();
        const fSheet = body.filters?.find((f) => f.col === "sheet_id" && f.op === "eq")?.val;
        if (body.op === "select" || body.op === "update" || body.op === "delete") {
          if (!fSheet) return deny("sheet_id filter required");
          ids.add(String(fSheet));
        } else {
          const rows = (Array.isArray(body.values) ? body.values : [body.values]) as Array<Record<string, unknown>>;
          for (const r of rows) { if (!r?.sheet_id) return deny("sheet_id required"); ids.add(String(r.sheet_id)); }
        }
        let chk: any = admin.from("petty_cash_sheets").select("id").in("id", [...ids]).eq("location", user.location);
        if (tenantId) chk = chk.eq("tenant_id", tenantId);
        const { data: okRows } = await chk;
        if ((okRows?.length ?? 0) !== ids.size) return deny("Sheet belongs to another zone");
      }
    }


    const forceScope = (rows: Array<Record<string, unknown>>) => {
      if (tenantId) for (const r of rows) r[tenantCol] = tenantId;
      if (role === "manager" && acl.locationCol && user.location) {
        for (const r of rows) r[acl.locationCol!] = user.location;
      }
      if (role === "supervisor" || role === "floor_supervisor") {
        if (acl.locationCol && user.location) for (const r of rows) r[acl.locationCol!] = user.location;
        if (acl.floorCol && user.floor) for (const r of rows) r[acl.floorCol!] = user.floor;
      }
      if (role === "staff" && acl.staffIdCol && user.id) {
        for (const r of rows) r[acl.staffIdCol!] = user.id;
      }
      if ((role === "petty_cash_manager" || role === "kitchen_incharge") && acl.locationCol && user.location) {
        for (const r of rows) r[acl.locationCol!] = user.location;
      }
    };

    assertSafeColumns(body.columns);
    if (body.op !== "select" && body.op !== "delete" && body.values !== undefined) {
      const rows = (Array.isArray(body.values) ? body.values : [body.values]) as Array<Record<string, unknown>>;
      const err = sanitizeWriteRows(body.table, rows, role) ?? restrictToAllowlist(body.table, role, rows);
      if (role === "statutory_admin" && acl.staffIdCol) {
        for (const r of rows) {
          if (body.op === "update" && !(acl.staffIdCol in r)) continue;
          const staffId = r[acl.staffIdCol];
          if (typeof staffId !== "string" || !statutoryStaffIds?.has(staffId)) {
            return new Response(JSON.stringify({ error: "This staff member is outside your allowed records" }),
              { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
        }
      }
      // Payout batches: who created/approved/exported/completed is always the signed-in
      // person (never client-supplied), so the "approver ≠ creator" DB rule can't be faked.
      if (!err && body.table === "payout_batches") {
        const who = String(user.id); // same key for app-session and Supabase sign-ins, so self-approval cannot slip through
        for (const r of rows) {
          delete r.created_by; delete r.approved_by; delete r.exported_by; delete r.completed_by;
          if (body.op === "insert") r.created_by = who;
          if (r.status === "Approved") r.approved_by = who;
          if (r.status === "Exported") r.exported_by = who;
          if (r.status === "Completed") r.completed_by = who;
        }
      }
      if (err) {
        return new Response(JSON.stringify({ error: err }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      // A face a staff member adds for themself never counts until a manager approves it.
      if (body.table === "face_embeddings" && role === "staff") {
        for (const r of rows) r.is_approved = false;
      }
      const denyW = (msg: string) => new Response(JSON.stringify({ error: msg }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      if (body.table === "weekoff_swap_requests") {
        if (body.op === "upsert") return denyW("Swap requests cannot be overwritten");
        if (body.op === "update") {
          for (const r of rows) {
            if (Object.keys(r).some(k => !["status", "manager_comment"].includes(k))) return denyW("Request details cannot be changed");
            if (role === "staff" && r.status !== "cancelled") return denyW("Staff may only cancel pending requests");
          }
        }
      }
      const who = String(user.id);
      const selfIds = new Set([who, String((user as any).staff_id ?? who)]);
      // Review tables: decisions are server-stamped, only reviewers may decide, and nobody reviews their own row.
      const REVIEW: Record<string, { initial: string; decided: string[]; reviewers: string[]; locked: string[] }> = {
        expense_claims: { initial: "pending", decided: ["approved", "rejected", "paid"], reviewers: ["admin", "manager", "super_admin"], locked: ["amount", "staff_id", "claim_date", "category"] },
        leave_requests: { initial: "pending", decided: ["approved", "rejected", "postponed"], reviewers: ["admin", "manager", "statutory_admin", "supervisor", "floor_supervisor", "super_admin"], locked: ["staff_id", "leave_date", "leave_end_date", "leave_type"] },
        weekoff_swap_requests: { initial: "pending", decided: ["approved", "rejected"], reviewers: ["admin", "manager", "super_admin"], locked: ["staff_id", "work_date", "off_date", "reason"] },
        tax_declarations: { initial: "Submitted", decided: ["Approved", "Rejected"], reviewers: ["admin", "manager", "super_admin"], locked: ["staff_id", "fy"] },
      };
      const rv = REVIEW[body.table];
      if (rv && role !== "staff") {
        for (const r of rows) { delete r.reviewed_by; delete r.reviewed_at; }
        if (body.op === "insert" || body.op === "upsert") {
          for (const r of rows) {
            if ("status" in r && r.status !== rv.initial) r.status = rv.initial;
            if (r.staff_id != null && selfIds.has(String(r.staff_id))) return denyW("You cannot file this on your own record");
          }
        } else if (body.op === "update") {
          const r = rows[0] ?? {};
          const deciding = "status" in r && rv.decided.includes(String(r.status));
          let tq: any = admin.from(body.table).select("id, staff_id, status");
          tq = applyFilters(tq, [...scopeFilters, ...(body.filters ?? [])]);
          if (tenantId) tq = tq.eq(tenantCol, tenantId);
          const { data: targets } = await tq;
          for (const t of (targets ?? []) as any[]) {
            if (selfIds.has(String(t.staff_id))) return denyW("You cannot change your own request");
            if (String(t.status) !== rv.initial && rv.locked.some((f) => f in r)) return denyW("Reviewed requests cannot be edited");
          }
          if (deciding) {
            if (!rv.reviewers.includes(role)) return denyW("Your role cannot approve or reject this");
            if (!(body.table === "expense_claims" && r.status === "paid")) {
              for (const x of rows) { x.reviewed_by = who; x.reviewed_at = new Date().toISOString(); }
            }
          }
        }
      }
      // Face records: non-admins may only register/approve faces for staff in their own location.
      if (body.table === "face_embeddings" && role !== "staff" && role !== "admin" && !isSuper) {
        const ids = new Set<string>();
        if (body.op === "update") {
          let fq: any = admin.from("face_embeddings").select("staff_id");
          fq = applyFilters(fq, body.filters ?? []);
          if (tenantId) fq = fq.eq(tenantCol, tenantId);
          const { data: fr } = await fq;
          for (const x of (fr ?? []) as any[]) ids.add(String(x.staff_id));
        }
        for (const r of rows) if (r.staff_id != null) ids.add(String(r.staff_id));
        if (ids.size) {
          if (!user.location) return denyW("You are not assigned to a location");
          let sq: any = admin.from("staff").select("id").in("id", [...ids]).eq("location", user.location);
          if (tenantId) sq = sq.eq("tenant_id", tenantId);
          const { data: ok } = await sq;
          if ((ok?.length ?? 0) !== ids.size) return denyW("Staff member is outside your location");
        }
      }
      // Fingerprint keys: branch managers may only relabel keys of staff in their own location.
      if (body.table === "staff_fingerprints" && role !== "admin" && !isSuper) {
        if (body.op !== "update") return denyW("Fingerprint keys are enrolled by the fingerprint station");
      }
      // Petty cash: totals are recomputed on the server after every write; who verified is server-stamped.
      if (body.table === "petty_cash_sheets") {
        for (const r of rows) {
          delete r.verified_by; delete r.verified_at;
          if (r.status === "verified") {
            if (!["admin", "super_admin"].includes(role)) return denyW("Only administrators can verify petty cash");
            r.verified_by = who; r.verified_at = new Date().toISOString();
          }
        }
      }
    }
    if (!isSuper && body.table === "app_users" && (body.op === "upsert")) {
      return new Response(JSON.stringify({ error: "Upsert is not permitted on users" }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Managers and supervisors cannot rewrite older attendance: only today and yesterday,
    // unless an approved correction request exists for that person and day.
    if (body.table === "attendance" && body.op !== "select" && LIMITED_ATTENDANCE_ROLES.includes(role)) {
      const denyA = (msg: string, status = 403) => new Response(JSON.stringify({ error: msg }),
        { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      const { data: tzPref } = await admin.from("notification_preferences").select("timezone").eq("tenant_id", tenantId).maybeSingle();
      const tz = tzPref?.timezone || "Asia/Kolkata";
      const touched: Array<{ staff_id: unknown; date: unknown }> = [];
      if (body.op === "update" || body.op === "delete") {
        let tq: any = admin.from("attendance").select("staff_id, date");
        tq = applyFilters(tq, [...scopeFilters, ...(body.filters ?? [])]);
        const { data: t, error: tErr } = await tq;
        if (tErr) return denyA("Attendance could not be checked", 400);
        touched.push(...((t ?? []) as any[]));
      }
      if (body.op !== "delete") {
        const vals = (Array.isArray(body.values) ? body.values : [body.values ?? {}]) as Array<Record<string, unknown>>;
        for (const r of vals) if (body.op !== "update" || "date" in r) touched.push({ staff_id: r.staff_id, date: r.date });
        const ids = vals.map((r) => r.id).filter((x): x is string => typeof x === "string" && x.length > 0);
        if (ids.length && body.op !== "update") {
          const { data: ex } = await admin.from("attendance").select("staff_id, date").in("id", ids).eq("tenant_id", tenantId);
          touched.push(...((ex ?? []) as any[]));
        }
      }
      const nowMs = Date.now();
      const seen = new Set<string>();
      for (const t of touched) {
        if (!isPastLocked(t.date, nowMs, tz)) continue;
        const key = `${t.staff_id}|${t.date}`;
        if (seen.has(key)) continue;
        seen.add(key);
        let okFix = false;
        if (typeof t.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(t.date) && t.staff_id != null) {
          const { data: fix } = await admin.from("attendance_regularizations").select("id")
            .eq("tenant_id", tenantId).eq("staff_id", String(t.staff_id)).eq("target_date", t.date.slice(0, 10))
            .eq("status", "approved").limit(1);
          okFix = (fix?.length ?? 0) > 0;
        }
        if (!okFix) return denyA("Only an administrator can change attendance older than yesterday");
      }
    }

    let query: any = admin.from(body.table);
    let beforeData: any = null;

    if (body.op === "update" || body.op === "delete") {
      try {
        let fetchBefore = admin.from(body.table).select("*");
        fetchBefore = applyFilters(fetchBefore, [...scopeFilters, ...(body.filters ?? [])]);
        if (body.single) fetchBefore = fetchBefore.order("id", { ascending: true }).limit(1);
        const res = await fetchBefore;
        beforeData = res.data;
      } catch (e) {
        console.error("Failed to fetch before data for audit log", e);
      }
    }

    // ── Loan requests: threshold-aware approval rules ─────────────────────────
    if (body.table === "loan_requests") {
      const { data: thrRow } = await admin.from("app_settings")
        .select("value").eq("key", "loan_approval_thresholds")
        .eq("tenant_id", tenantId).maybeSingle();
      const thresholds = parseThresholds(thrRow?.value);

      if (body.op === "insert" || body.op === "upsert") {
        const rows = (Array.isArray(body.values) ? body.values : [body.values ?? {}]) as Array<Record<string, unknown>>;
        const res = sanitizeLoanInsert(rows, { role, userId: String(user.id), thresholds });
        if (!res.ok) {
          return new Response(JSON.stringify({ error: res.error }),
            { status: res.status ?? 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        body.values = Array.isArray(body.values) ? res.rows : res.rows[0];
      }

      if (body.op === "delete") {
        const targetId = body.filters?.find((f) => f.col === "id" && f.op === "eq")?.val;
        let loanRow = null;
        if (typeof targetId === "string") {
          let q = admin.from("loan_requests")
            .select("id, staff_id, amount, status, current_approval_level, required_approval_levels")
            .eq("id", targetId);
          if (tenantId) q = q.eq("tenant_id", tenantId);
          loanRow = (await q.maybeSingle()).data;
        }
        const res = evaluateLoanDelete(role, { loan: loanRow, userId: String(user.id) });
        if (!res.ok) {
          return new Response(JSON.stringify({ error: res.error }),
            { status: res.status ?? 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }

      if (body.op === "update") {
        const targetId = body.filters?.find((f) => f.col === "id" && f.op === "eq")?.val;
        if (typeof targetId !== "string") {
          return new Response(JSON.stringify({ error: "A single loan request must be selected" }),
            { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        let loanQuery = admin.from("loan_requests")
          .select("id, staff_id, amount, status, current_approval_level, required_approval_levels")
          .eq("id", targetId);
        if (tenantId) loanQuery = loanQuery.eq("tenant_id", tenantId);
        const { data: loanRow } = await loanQuery.maybeSingle();
        const values = (body.values && !Array.isArray(body.values) ? body.values : {}) as Record<string, unknown>;
        const res = evaluateLoanUpdate({ role, loan: loanRow, values, thresholds, userId: String(user.id) });
        if (!res.ok) {
          return new Response(JSON.stringify({ error: res.error }),
            { status: res.status ?? 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        body.values = values;
      }
    }

    // ── Payroll runs: maker–checker approval workflow ─────────────────────────
    // Lifecycle: Generated → PendingApproval → Approved → Locked
    //                                   ↘ Rejected → (regenerate) → Generated
    // The approver must be a different user than the submitter, and must be an admin.
    if (body.table === "payroll_runs" && body.op !== "select") {
      const stampFields = [
        "submitted_by", "submitted_at", "approved_by", "approved_at",
        "rejected_by", "rejected_at", "locked_at", "reopened_by", "reopened_at", "reopen_count",
      ];
      const values = (body.values && !Array.isArray(body.values) ? body.values : {}) as Record<string, unknown>;

      if (body.op === "insert" || body.op === "upsert") {
        // A freshly generated run always starts unapproved.
        const rows = (Array.isArray(body.values) ? body.values : [body.values ?? {}]) as Array<Record<string, unknown>>;
        for (const r of rows) {
          for (const f of stampFields) delete r[f];
          r.status = "Generated";
        }
        body.values = Array.isArray(body.values) ? rows : rows[0];
      }

      if (body.op === "update" || body.op === "delete") {
        const targetId = body.filters?.find((f) => f.col === "id" && f.op === "eq")?.val;
        if (typeof targetId !== "string") {
          return new Response(JSON.stringify({ error: "A single payroll run must be selected" }),
            { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        let runQuery = admin.from("payroll_runs")
          .select("id, status, submitted_by, approved_by").eq("id", targetId);
        if (tenantId) runQuery = runQuery.eq("tenant_id", tenantId);
        const { data: runRow } = await runQuery.maybeSingle();
        if (!runRow) {
          return new Response(JSON.stringify({ error: "Payroll run not found" }),
            { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }

        if (body.op === "delete") {
          if (runRow.status === "Approved" || runRow.status === "Locked") {
            return new Response(JSON.stringify({ error: "An approved or locked payroll run cannot be deleted or regenerated" }),
              { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
        } else {
          for (const f of stampFields) delete values[f];
          const next = String(values.status ?? "");
          const nowIso = new Date().toISOString();
          const actor = String(user.id);

          if (next === "PendingApproval") {
            if (!["Generated", "Rejected"].includes(runRow.status)) {
              return new Response(JSON.stringify({ error: `Cannot submit a run in status ${runRow.status}` }),
                { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } });
            }
            values.submitted_by = actor;
            values.submitted_at = nowIso;
            values.rejection_reason = null;
          } else if (next === "Approved" || (next === "Rejected" && runRow.status !== "Locked")) {
            if (role !== "admin") {
              return new Response(JSON.stringify({ error: "Only an admin can approve or reject payroll" }),
                { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
            }
            if (runRow.status !== "PendingApproval") {
              return new Response(JSON.stringify({ error: "Only a run pending approval can be approved or rejected" }),
                { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } });
            }
            if (runRow.submitted_by && String(runRow.submitted_by) === actor) {
              return new Response(JSON.stringify({ error: "Maker–checker: the payroll you submitted must be reviewed by another admin" }),
                { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
            }
            if (next === "Approved") {
              values.approved_by = actor;
              values.approved_at = nowIso;
            } else {
              values.rejected_by = actor;
              values.rejected_at = nowIso;
            }
          } else if (next === "Locked") {
            if (role !== "admin") {
              return new Response(JSON.stringify({ error: "Only an admin can lock payroll" }),
                { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
            }
            if (runRow.status !== "Approved") {
              return new Response(JSON.stringify({ error: "Only an approved run can be locked for disbursement" }),
                { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } });
            }
            values.locked_at = nowIso;
          } else if (next === "Rejected" && runRow.status === "Locked") {
            // Authorised reopening of a closed period (admin only, reason required).
            if (role !== "admin" && role !== "super_admin") {
              return new Response(JSON.stringify({ error: "Only an admin can reopen a locked payroll" }),
                { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
            }
            const reason = String(values.reopen_reason ?? "").trim();
            if (reason.length < 10) {
              return new Response(JSON.stringify({ error: "Give a reason of at least 10 characters to reopen payroll" }),
                { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
            }
            for (const k of Object.keys(values)) if (!["status", "reopen_reason"].includes(k)) delete values[k];
            values.reopen_reason = reason.slice(0, 480);
            values.reopened_by = actor;
          } else if (runRow.status === "Approved" || runRow.status === "Locked") {
            return new Response(JSON.stringify({ error: "An approved or locked payroll run is read-only" }),
              { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          body.values = values;
        }
      }
    }

    // Snapshots follow the state of their run — never editable once approved.
    if (body.table === "payroll_snapshots" && (body.op === "delete" || body.op === "update")) {
      const runId = body.filters?.find((f) => f.col === "run_id" && f.op === "eq")?.val;
      if (typeof runId === "string") {
        const { data: parentRun } = await admin.from("payroll_runs")
          .select("status").eq("id", runId).maybeSingle();
        if (parentRun && ["Approved", "Locked"].includes(parentRun.status)) {
          return new Response(JSON.stringify({ error: "Payroll for this period is approved and locked" }),
            { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }
    }

    // Plan/seat limits for locations, staff and sub-users are enforced in the
    // "insert" case below (single source of truth).



    if (body.table === "app_users" && body.op === "update" && role === "admin") {
      const targetId = body.filters?.find((f) => f.col === "id" && f.op === "eq")?.val;
      if (typeof targetId !== "string") {
        return new Response(JSON.stringify({ error: "A single user must be selected" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      const { data: target } = await admin.from("app_users")
        .select("id, role, tenant_id, is_active").eq("id", targetId).eq("tenant_id", tenantId).maybeSingle();
      if (!target || target.role === "super_admin") {
        return new Response(JSON.stringify({ error: "User not found in your client" }),
          { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      const deactivating = body.values && !Array.isArray(body.values) && body.values.is_active === false;
      if (deactivating && target.id === user.id) {
        return new Response(JSON.stringify({ error: "You cannot deactivate your own account" }),
          { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      if (deactivating && target.role === "admin") {
        const { count } = await admin.from("app_users").select("id", { count: "exact", head: true })
          .eq("tenant_id", tenantId).eq("role", "admin").eq("is_active", true).neq("id", target.id);
        if ((count ?? 0) < 1) {
          return new Response(JSON.stringify({ error: "At least one active client admin must remain" }),
            { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }
    }

    switch (body.op) {
      case "select": {
        query = query.select(body.columns ?? "*");
        query = applyFilters(query, [...scopeFilters, ...(body.filters ?? [])]);
        if (body.order) query = query.order(body.order.col, { ascending: body.order.ascending ?? true });
        if (body.limit) {
          // Keep limited queries deterministic and compatible with PostgREST's
          // max-affected safeguards, which reject a limit without an order.
          if (!body.order) query = query.order("id", { ascending: true });
          query = query.limit(body.limit);
        }
        break;
      }
      case "insert": {
        const rows = Array.isArray(body.values) ? body.values : [body.values ?? {}];
        forceScope(rows as any);

        // ── Limit enforcement ─────────────────────────────────────────────────
        // Only enforce for non-super-admin, tenant-scoped inserts
        if (!isSuper && tenantId && rows.length > 0) {

          // Fetch tenant limits once
          const { data: tenantRow } = await admin
            .from("tenants")
            .select("staff_limit, location_limit, sub_user_limit")
            .eq("id", tenantId)
            .maybeSingle();

          if (tenantRow) {
            // Location limit
            if (body.table === "locations") {
              const { count: locCount } = await admin
                .from("locations").select("id", { count: "exact", head: true })
                .eq("tenant_id", tenantId);
              const limit = tenantRow.location_limit ?? 10;
              if ((locCount ?? 0) + rows.length > limit) {
                return new Response(JSON.stringify({ error: `Location limit reached (${limit} max). Contact your administrator to increase the limit.` }),
                  { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } });
              }
            }

            // Staff limit
            if (body.table === "staff") {
              const { count: staffCount } = await admin
                .from("staff").select("id", { count: "exact", head: true })
                .eq("tenant_id", tenantId);
              const limit = tenantRow.staff_limit ?? 50;
              if ((staffCount ?? 0) + rows.length > limit) {
                return new Response(JSON.stringify({ error: `Staff limit reached (${limit} max). Contact your administrator to increase the limit.` }),
                  { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } });
              }
            }

            // Sub-user limit (managers, supervisors, statutory_admin — not admin role)
            if (body.table === "app_users") {
              const newRoles = rows.map((r: any) => r.role).filter((r: string) => r && r !== "admin" && r !== "super_admin");
              if (newRoles.length > 0) {
                const { count: subCount } = await admin
                  .from("app_users").select("id", { count: "exact", head: true })
                  .eq("tenant_id", tenantId)
                  .not("role", "in", '("admin","super_admin")');
                const limit = tenantRow.sub_user_limit ?? 5;
                if ((subCount ?? 0) + newRoles.length > limit) {
                  return new Response(JSON.stringify({ error: `Sub-user limit reached (${limit} max for managers/supervisors). Contact your administrator to increase the limit.` }),
                    { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } });
                }
              }
            }
          }
        }
        // ─────────────────────────────────────────────────────────────────────

        query = query.insert(rows).select();
        break;
      }

      case "upsert": {
        const rows = Array.isArray(body.values) ? body.values : [body.values ?? {}];
        forceScope(rows as any);
        // The chosen id / unique key must not belong to another company's row.
        if (tenantId) {
          let foreign = true;
          try { foreign = await upsertHitsOtherTenant(admin, body.table, tenantCol, tenantId, rows as any, body.onConflict); }
          catch { throw new ClientError("Invalid conflict target"); }
          if (foreign) {
            return new Response(JSON.stringify({ error: "This record belongs to another client and cannot be changed." }),
              { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
        }
        query = query.upsert(rows, body.onConflict ? { onConflict: body.onConflict } : undefined).select();
        break;
      }
      case "update": {
        // Protect admin users from deactivation
        if (body.table === "app_users" && (body.values as any)?.is_active === false && !isSuper) {
          const targets = Array.isArray(beforeData) ? beforeData : [beforeData].filter(Boolean);
          if (targets.some((t: any) => t?.role === "admin")) {
            return new Response(JSON.stringify({ error: "Administrator accounts cannot be deactivated." }),
              { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
        }
        query = query.update(body.values ?? {});
        query = applyFilters(query, [...scopeFilters, ...(body.filters ?? [])]);
        query = query.select();
        break;
      }
      case "delete": {
        if (body.table === "staff_fingerprints" && role !== "admin" && !isSuper) {
          const keys = (Array.isArray(beforeData) ? beforeData : [beforeData].filter(Boolean)) as any[];
          const sids = [...new Set(keys.map((k) => String(k.staff_id)))];
          if (sids.length) {
            if (!user.location) return new Response(JSON.stringify({ error: "You are not assigned to a location" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
            const { data: okS } = await admin.from("staff").select("id").in("id", sids).eq("tenant_id", tenantId).eq("location", user.location);
            if ((okS?.length ?? 0) !== sids.length) return new Response(JSON.stringify({ error: "Staff member is outside your location" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
        }
        // Protect admin users from deletion
        if (body.table === "app_users" && !isSuper) {
          const targets = Array.isArray(beforeData) ? beforeData : [beforeData].filter(Boolean);
          if (targets.some((t: any) => t?.role === "admin")) {
            return new Response(JSON.stringify({ error: "Administrator accounts cannot be deleted." }),
              { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
        }
        query = query.delete();
        query = applyFilters(query, [...scopeFilters, ...(body.filters ?? [])]);
        query = query.select();
        break;
      }
    }

    // Tolerant "single": never throw when 0 or >1 rows match — return the
    // first row (or null). PostgREST's single/maybeSingle 400s on duplicates,
    // which blanked screens for tables with legacy duplicate rows.
    const wantSingle = !!body.single;
    // PostgREST rejects `limit` on update/delete unless an explicit order is set,
    // so only narrow selects here; mutations are narrowed client-side below.
    if (wantSingle && body.op === "select") {
      if (!body.order) query = query.order("id", { ascending: true });
      query = query.limit(1);
    }

    const { data, error } = await query;
    if (error) {
      return new Response(JSON.stringify({ error: error.message }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    // Recompute petty cash totals from the itemised rows so nobody can inflate a balance.
    const PC_TABLES = ["petty_cash_sheets", "petty_cash_staff_meals", "petty_cash_expenses", "petty_cash_transports"];
    if (body.op !== "select" && PC_TABLES.includes(body.table)) {
      const sheetIds = new Set<string>();
      const rowsOut = (Array.isArray(data) ? data : data ? [data] : []) as any[];
      const prev = (Array.isArray(beforeData) ? beforeData : []) as any[];
      for (const x of [...rowsOut, ...prev]) {
        const sid = body.table === "petty_cash_sheets" ? x?.id : x?.sheet_id;
        if (sid) sheetIds.add(String(sid));
      }
      if (body.table !== "petty_cash_sheets") {
        const vals = (Array.isArray(body.values) ? body.values : body.values ? [body.values] : []) as any[];
        for (const v of vals) if (v?.sheet_id) sheetIds.add(String(v.sheet_id));
        const f = body.filters?.find((x) => x.col === "sheet_id" && x.op === "eq")?.val;
        if (f) sheetIds.add(String(f));
      }
      for (const sid of sheetIds) {
        try {
          const n = (v: unknown) => Number(v) || 0;
          const [{ data: sh }, { data: meals }, { data: exps }, { data: trs }] = await Promise.all([
            admin.from("petty_cash_sheets").select("received_amount").eq("id", sid).maybeSingle(),
            admin.from("petty_cash_staff_meals").select("staff_type, amount").eq("sheet_id", sid),
            admin.from("petty_cash_expenses").select("amount").eq("sheet_id", sid),
            admin.from("petty_cash_transports").select("total").eq("sheet_id", sid),
          ]);
          if (!sh) continue;
          const ft = (meals ?? []).filter((m: any) => m.staff_type === "full-time").reduce((a: number, m: any) => a + n(m.amount), 0);
          const pt = (meals ?? []).filter((m: any) => m.staff_type === "part-time").reduce((a: number, m: any) => a + n(m.amount), 0);
          const ex = (exps ?? []).reduce((a: number, m: any) => a + n(m.amount), 0);
          const tr = (trs ?? []).reduce((a: number, m: any) => a + n(m.total), 0);
          const total = ex + tr;
          const fix = { full_time_meal_total: ft, part_time_meal_total: pt, meal_total: ft + pt, expenses_total: ex, transport_total: tr, total_expense: total, balance: n((sh as any).received_amount) - total };
          await admin.from("petty_cash_sheets").update(fix).eq("id", sid);
          for (const x of rowsOut) if (body.table === "petty_cash_sheets" && String(x?.id) === sid) Object.assign(x, fix);
        } catch (e) { console.error("petty cash recompute failed", e); }
      }
    }
    let payloadData = stripSecrets(wantSingle
      ? (Array.isArray(data) ? (data[0] ?? null) : (data ?? null))
      : data);

    // Petty Cash Handler sees only name/designation/type of staff — never pay or ID details.
    if ((role === "petty_cash_manager" || role === "kitchen_incharge") && body.table === "staff" && body.op === "select") {
      const keep = ["id","name","staff_accommodation","room_number","designation","location","floor","type","staff_type","is_active","display_order","employee_code","tenant_id"];
      const pick = (r: any) => (!r || typeof r !== "object") ? r : Object.fromEntries(Object.entries(r).filter(([k]) => keep.includes(k)));
      payloadData = Array.isArray(payloadData) ? payloadData.map(pick) : pick(payloadData);
    }

    // Staff may read payroll_runs only to know which months are published;
    // company-wide totals are stripped so nobody sees the whole payroll.
    if (role === "staff" && body.table === "payroll_runs" && body.op === "select") {
      const redact = (r: any) => {
        if (!r || typeof r !== "object") return r;
        const { total_net, headcount, generated_by, submitted_by, approved_by, rejected_by, rejection_reason, ...rest } = r;
        return rest;
      };
      payloadData = Array.isArray(payloadData) ? payloadData.map(redact) : redact(payloadData);
    }

    if (body.op !== "select" && body.table !== "audit_logs") {
      try {
        const afterData = (body.op === "delete") ? null : data;
        const details = `${body.op.toUpperCase()} on ${body.table}`;
        await admin.from("audit_logs").insert([{
          id: `audit_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
          tenant_id: tenantId,
          action: `${body.table}_${body.op}`,
          details,
          performed_by: user.email ?? "Unknown",
          before: stripSecrets(beforeData),
          after: stripSecrets(afterData),
          timestamp: new Date().toISOString()
        }]);
      } catch (err) {
        console.error("Failed to write audit log in data-api:", err);
      }
    }

    return new Response(JSON.stringify({ data: payloadData }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (err) {
    if (err instanceof ClientError) {
      return new Response(JSON.stringify({ error: err.message }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    console.error("data-api error:", (err as Error)?.message);
    return new Response(JSON.stringify({ error: "Internal error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
