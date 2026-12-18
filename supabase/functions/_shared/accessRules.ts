// Pure access rules shared by edge functions (unit-tested in accessRules_test.ts).
// deno-lint-ignore-file no-explicit-any

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COL_RE = /^[a-z_][a-z0-9_]*$/i;

/** A suspended company's data is closed to everyone; only its own status row stays readable. */
export function tenantAccessAllowed(status: unknown, table?: string, op?: string): boolean {
  if (String(status ?? "").toUpperCase() === "ACTIVE") return true;
  return table === "tenants" && op === "select";
}

/** The column sets on which an upsert could land on an existing row. */
export function conflictTargets(onConflict: unknown, rows: Array<Record<string, unknown>>): string[][] {
  const targets: string[][] = [];
  if (onConflict !== undefined && onConflict !== null) {
    if (typeof onConflict !== "string") throw new Error("Invalid conflict target");
    const cols = onConflict.split(",").map((c) => c.trim()).filter(Boolean);
    if (!cols.length || cols.length > 8 || cols.some((c) => !COL_RE.test(c))) throw new Error("Invalid conflict target");
    targets.push(cols);
  }
  const hasId = rows.some((r) => r && r.id !== undefined && r.id !== null);
  if (hasId && !targets.some((t) => t.length === 1 && t[0] === "id")) targets.push(["id"]);
  return targets;
}

/**
 * True when an upsert would overwrite a row owned by another company.
 * The row's company is stamped by the server, so without this check a chosen
 * id (or other unique key) could replace someone else's record.
 */
export async function upsertHitsOtherTenant(
  admin: any, table: string, tenantCol: string, tenantId: string,
  rows: Array<Record<string, unknown>>, onConflict: unknown,
): Promise<boolean> {
  if (!UUID_RE.test(tenantId) || !COL_RE.test(tenantCol)) return true;
  for (const cols of conflictTargets(onConflict, rows)) {
    if (cols.includes(tenantCol)) continue; // the key itself is company-scoped
    const usable = rows.filter((r) => cols.every((c) => r[c] !== undefined && r[c] !== null));
    for (let i = 0; i < usable.length; i += 200) {
      const chunk = usable.slice(i, i + 200);
      let q = admin.from(table).select(tenantCol).limit(1);
      for (const c of cols) q = q.in(c, [...new Set(chunk.map((r) => r[c]))]);
      const { data, error } = await q.or(`${tenantCol}.is.null,${tenantCol}.neq.${tenantId}`);
      if (error || (data?.length ?? 0) > 0) return true; // fail closed
    }
  }
  return false;
}

interface Scoped { role?: string | null; location?: string | null; floor?: string | null }

/** Managers and supervisors may only alert people in their own branch (and floor). */
export function canNotifyRecipient(caller: Scoped, recipient: { location?: string | null; floor?: string | null }): boolean {
  const role = caller.role ?? "";
  if (role === "admin") return true;
  if (role === "manager") return !caller.location || caller.location === recipient.location;
  if (role === "supervisor" || role === "floor_supervisor") {
    if (!caller.location || caller.location !== recipient.location) return false;
    if (role === "floor_supervisor" && caller.floor) return caller.floor === recipient.floor;
    return true;
  }
  return false;
}

/** Which stored record an outgoing webhook event is about; the browser only names it. */
export function webhookSubject(event: string, payload: any, role: string):
  { kind: "ping" } | { kind: "run"; id: string; approved: boolean } | { kind: "payslip"; id: string } | { error: string; status: number } {
  if (event === "test.ping") return { kind: "ping" };
  const p = payload && typeof payload === "object" ? payload : {};
  if (event === "payroll.run.generated" || event === "payroll.run.approved" || event === "payslip.issued") {
    if (role !== "admin") return { error: "Only an administrator can send this event", status: 403 };
    const id = event === "payslip.issued" ? p.payslip_link_id : p.run_id;
    if (typeof id !== "string" || !UUID_RE.test(id)) return { error: "Unknown record", status: 400 };
    return event === "payslip.issued" ? { kind: "payslip", id } : { kind: "run", id, approved: event === "payroll.run.approved" };
  }
  return { error: "Unsupported event", status: 400 };
}
