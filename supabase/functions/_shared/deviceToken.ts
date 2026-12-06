// Per-company key for attendance machines (device-push / iclock).
// Derived on the server from the company id, so it never ships in the app
// bundle and a key for one company can never write punches for another.
const enc = new TextEncoder();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function sign(tenantId: string, key: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode("device-key:" + key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const buf = await crypto.subtle.sign("HMAC", k, enc.encode(tenantId.toLowerCase()));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
}

const serverKey = () => Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

export async function deviceTokenFor(tenantId: string, key = serverKey()): Promise<string | null> {
  if (!key || !UUID.test(tenantId)) return null;
  return `zh1_${tenantId.toLowerCase()}_${await sign(tenantId, key)}`;
}

/** Company id the key belongs to, or null when the key is not genuine. */
export async function tenantFromDeviceToken(token: string | null | undefined, key = serverKey()): Promise<string | null> {
  const m = /^zh1_([0-9a-f-]{36})_([0-9a-f]{40})$/i.exec(String(token ?? "").trim());
  if (!m || !key || !UUID.test(m[1])) return null;
  return (await sign(m[1], key)) === m[2].toLowerCase() ? m[1].toLowerCase() : null;
}
