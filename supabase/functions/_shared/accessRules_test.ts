import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { canNotifyRecipient, conflictTargets, tenantAccessAllowed, upsertHitsOtherTenant, webhookSubject } from "./accessRules.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

Deno.test("a suspended company can read only its own status", () => {
  assertEquals(tenantAccessAllowed("ACTIVE", "staff", "select"), true);
  assertEquals(tenantAccessAllowed("SUSPENDED", "staff", "select"), false);
  assertEquals(tenantAccessAllowed(null, "attendance", "update"), false);
  assertEquals(tenantAccessAllowed("SUSPENDED", "tenants", "select"), true);
  assertEquals(tenantAccessAllowed("SUSPENDED", "tenants", "update"), false);
});

Deno.test("conflict targets always include a supplied id and reject odd input", () => {
  assertEquals(conflictTargets(undefined, [{ id: "x" }]), [["id"]]);
  assertEquals(conflictTargets("staff_id, date", [{ id: "x" }]), [["staff_id", "date"], ["id"]]);
  assertEquals(conflictTargets("key", [{ key: "k" }]), [["key"]]);
  assertThrows(() => conflictTargets("id);drop", [{}]));
  assertThrows(() => conflictTargets(5, [{}]));
});

// Fake table: rows keyed by id with an owning company.
const fakeAdmin = (stored: Array<Record<string, unknown>>) => ({
  from: () => {
    let rows = stored;
    const q: any = {
      select: () => q, limit: () => q,
      in: (c: string, vals: unknown[]) => { rows = rows.filter((r) => vals.includes(r[c])); return q; },
      or: (expr: string) => {
        const mine = expr.split("neq.")[1];
        return Promise.resolve({ data: rows.filter((r) => r.tenant_id == null || r.tenant_id !== mine), error: null });
      },
    };
    return q;
  },
});

Deno.test("an upsert cannot land on another company's record", async () => {
  const admin = fakeAdmin([{ id: "s1", tenant_id: A, key: "theme" }, { id: "s2", tenant_id: B, key: "logo" }]);
  assertEquals(await upsertHitsOtherTenant(admin, "staff", "tenant_id", A, [{ id: "s2", name: "x" }], undefined), true);
  assertEquals(await upsertHitsOtherTenant(admin, "staff", "tenant_id", A, [{ id: "s1", name: "x" }], undefined), false);
  assertEquals(await upsertHitsOtherTenant(admin, "staff", "tenant_id", A, [{ id: "new", name: "x" }], undefined), false);
  assertEquals(await upsertHitsOtherTenant(admin, "app_settings", "tenant_id", A, [{ key: "logo" }], "key"), true);
  assertEquals(await upsertHitsOtherTenant(admin, "app_settings", "tenant_id", A, [{ key: "theme" }], "key"), false);
  assertEquals(await upsertHitsOtherTenant(admin, "staff", "tenant_id", "not-a-uuid", [{ id: "s1" }], undefined), true);
});

Deno.test("supervisors and managers can alert only their own branch", () => {
  const sup = { role: "supervisor", location: "North" };
  assertEquals(canNotifyRecipient(sup, { location: "North" }), true);
  assertEquals(canNotifyRecipient(sup, { location: "South" }), false);
  assertEquals(canNotifyRecipient({ role: "supervisor", location: null }, { location: "North" }), false);
  assertEquals(canNotifyRecipient({ role: "floor_supervisor", location: "North", floor: "1" }, { location: "North", floor: "2" }), false);
  assertEquals(canNotifyRecipient({ role: "manager", location: "North" }, { location: "South" }), false);
  assertEquals(canNotifyRecipient({ role: "admin" }, { location: "South" }), true);
  assertEquals(canNotifyRecipient({ role: "staff", location: "North" }, { location: "North" }), false);
});

Deno.test("webhook events only name a stored record", () => {
  assertEquals(webhookSubject("test.ping", { message: "anything" }, "manager"), { kind: "ping" });
  assertEquals(webhookSubject("payroll.run.approved", { run_id: A, total_net: 1 }, "admin"), { kind: "run", id: A, approved: true });
  assertEquals("error" in webhookSubject("payroll.run.approved", { run_id: A }, "manager"), true);
  assertEquals("error" in webhookSubject("payslip.issued", { payslip_link_id: "x" }, "admin"), true);
  assertEquals("error" in webhookSubject("compliance.export.generated", {}, "admin"), true);
});
