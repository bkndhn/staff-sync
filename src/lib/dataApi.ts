// Thin client for the `data-api` edge function. Provides a chainable,
// supabase-from()-like surface so existing services can migrate one method
// at a time:
//
//   await dataApi.from('staff').select('*').eq('id', x).single();
//   await dataApi.from('attendance').upsert(rows, { onConflict: 'staff_id,date,is_part_time' });
// The session token is read from Supabase Auth directly.

import { supabase } from './supabase';

type Filter = { col: string; op: string; val: unknown };

const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined) || "https://nsmppwnpdxomjmgrtqka.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5zbXBwd25wZHhvbWptZ3J0cWthIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTE1NDM3NjksImV4cCI6MjA2NzExOTc2OX0.gVzJ4uPAmFT5yngvdcFsHXHH1cUL-nIq0e71Gx8ALOk";
const FUNCTION_URL = `${SUPABASE_URL}/functions/v1/data-api`;
const SESSION_INVALID_EVENT = "app-session-invalid";
let sessionInvalidated = false;

const invalidateSession = (message: string) => {
  if (sessionInvalidated) return;
  sessionInvalidated = true;
  try {
    localStorage.removeItem("staffManagementLogin");
    localStorage.removeItem("staffManagementUser");
    localStorage.removeItem("sessionToken");
    localStorage.removeItem("activeTab");
    localStorage.removeItem("impersonateTenantId");
    localStorage.removeItem("impersonateTenantName");
    localStorage.setItem("authError", message);
  } catch { /* ignore storage failures */ }

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SESSION_INVALID_EVENT, { detail: { message } }));
  }
};

interface BuilderState {
  table: string;
  op: "select" | "insert" | "update" | "upsert" | "delete" | "qr_sign" | "qr_verify" | "self_punch";
  columns?: string;
  [extra: string]: unknown;
  filters: Filter[];
  values?: unknown;
  order?: { col: string; ascending?: boolean };
  limit?: number;
  onConflict?: string;
  single?: boolean;
}

class QueryBuilder<T = any> implements PromiseLike<{ data: T | null; error: Error | null }> {
  constructor(private state: BuilderState) {}

  private filter(col: string, op: string, val: unknown) {
    this.state.filters.push({ col, op, val });
    return this;
  }

  eq(col: string, val: unknown) { return this.filter(col, "eq", val); }
  neq(col: string, val: unknown) { return this.filter(col, "neq", val); }
  gt(col: string, val: unknown) { return this.filter(col, "gt", val); }
  gte(col: string, val: unknown) { return this.filter(col, "gte", val); }
  lt(col: string, val: unknown) { return this.filter(col, "lt", val); }
  lte(col: string, val: unknown) { return this.filter(col, "lte", val); }
  in(col: string, val: unknown[]) { return this.filter(col, "in", val); }
  like(col: string, val: string) { return this.filter(col, "like", val); }
  ilike(col: string, val: string) { return this.filter(col, "ilike", val); }
  is(col: string, val: unknown) { return this.filter(col, "is", val); }

  order(col: string, opts?: { ascending?: boolean }) {
    this.state.order = { col, ascending: opts?.ascending ?? true };
    return this;
  }

  limit(n: number) { this.state.limit = n; return this; }

  select(columns = "*") {
    // Allow chaining `.select()` after insert/update/delete/upsert (PostgREST style)
    if (this.state.op === "select") this.state.columns = columns;
    return this;
  }

  single() { this.state.single = true; return this; }
  maybeSingle() { this.state.single = true; return this; }

  async then<TR1 = { data: T | null; error: Error | null }, TR2 = never>(
    onFulfilled?: ((v: { data: T | null; error: Error | null }) => TR1 | PromiseLike<TR1>) | null,
    onRejected?: ((reason: unknown) => TR2 | PromiseLike<TR2>) | null,
  ): Promise<TR1 | TR2> {
    try {
      let token: string | null = null;
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (session) {
          token = session.access_token;
        }
      } catch { /* ignore */ }

      // Staff portal sessions are not Supabase Auth sessions: they are rows in
      // app_sessions and the token is stored in localStorage at sign-in.
      if (!token) {
        try {
          token = localStorage.getItem("sessionToken");
          if (!token) {
            const saved = localStorage.getItem("staffManagementLogin");
            token = saved ? (JSON.parse(saved)?.sessionToken || JSON.parse(saved)?.user?.token || null) : null;
          }
        } catch { /* ignore */ }
      }

      if (!token) {
        const empty = { data: (this.state.single ? null : []) as unknown as T, error: null };
        return onFulfilled ? onFulfilled(empty) : (empty as unknown as TR1);
      }

      // A Supabase JWT has three dot-separated segments; legacy app_sessions
      // tokens are opaque UUIDs and must only travel in x-session-token,
      // otherwise the server tries (and fails) to validate them as a JWT.
      const isJwt = token.split(".").length === 3;

      // Super admin "view as client" support: scopes every request to a client.
      const impersonated = (() => {
        try { return sessionStorage.getItem('impersonateTenantId') || ''; } catch { return ''; }
      })();
      const res = await fetch(FUNCTION_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: SUPABASE_PUBLISHABLE_KEY,
          "x-session-token": token,
          ...(isJwt ? { Authorization: `Bearer ${token}` } : {}),
          ...(impersonated ? { "x-tenant-id": impersonated } : {}),
        },
        body: JSON.stringify(this.state),
      });
      const json = await res.json();
      // Session no longer valid (expired, deleted or account deactivated):
      // clear the cached login and bounce to the login screen instead of
      // leaving every screen blank on a repeated 401/403.
      if (res.status === 401 || (res.status === 403 && /deactivated|profile not found/i.test(json?.error || ""))) {
        const message = json?.error || "Your session has ended. Please sign in again.";
        invalidateSession(message);
        // Resolve in-flight reads harmlessly. The App event listener immediately
        // removes the protected UI, so parallel startup queries cannot create an
        // unhandled rejection or leave the authenticated shell blank.
        const empty = { data: (this.state.single ? null : []) as unknown as T, error: null };
        return onFulfilled ? onFulfilled(empty) : (empty as unknown as TR1);
      }
      if (res.ok) sessionInvalidated = false;
      const result = res.ok
        ? { data: json.data as T, error: null }
        : { data: null, error: new Error(json.error || `HTTP ${res.status}`) };
      return onFulfilled ? onFulfilled(result) : (result as unknown as TR1);
    } catch (err) {
      const result = { data: null, error: err as Error };
      if (onRejected) return onRejected(err);
      return onFulfilled ? onFulfilled(result) : (result as unknown as TR1);
    }
  }
}

class TableRef {
  constructor(private table: string) {}

  select(columns = "*") {
    return new QueryBuilder({ table: this.table, op: "select", columns, filters: [] });
  }

  insert(values: unknown) {
    return new QueryBuilder({ table: this.table, op: "insert", values, filters: [] });
  }

  update(values: unknown) {
    return new QueryBuilder({ table: this.table, op: "update", values, filters: [] });
  }

  upsert(values: unknown, opts?: { onConflict?: string }) {
    return new QueryBuilder({
      table: this.table, op: "upsert", values, filters: [],
      onConflict: opts?.onConflict,
    });
  }

  delete() {
    return new QueryBuilder({ table: this.table, op: "delete", filters: [] });
  }
}

export const dataApi = {
  from(table: string) { return new TableRef(table); },
  /** Server-side action (e.g. QR signing) that is not tied to a table. */
  action<T = any>(op: "qr_sign" | "qr_verify" | "self_punch", extra: Record<string, unknown>) {
    return new QueryBuilder<T>({ table: "", op, filters: [], ...extra });
  },
};

/** Headers for calling other server functions with the current sign-in (Supabase or staff session). */
export async function functionAuthHeaders(): Promise<Record<string, string> | null> {
  let token: string | null = null;
  try { token = (await supabase.auth.getSession()).data.session?.access_token ?? null; } catch { /* ignore */ }
  if (!token) {
    try {
      token = localStorage.getItem("sessionToken");
      if (!token) {
        const saved = localStorage.getItem("staffManagementLogin");
        token = saved ? (JSON.parse(saved)?.sessionToken || JSON.parse(saved)?.user?.token || null) : null;
      }
    } catch { /* ignore */ }
  }
  if (!token) return null;
  return {
    "Content-Type": "application/json",
    apikey: SUPABASE_PUBLISHABLE_KEY,
    "x-session-token": token,
    ...(token.split(".").length === 3 ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export const FUNCTIONS_BASE = `${SUPABASE_URL}/functions/v1`;
