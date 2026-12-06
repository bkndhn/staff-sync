import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { deviceTokenFor, tenantFromDeviceToken } from "./deviceToken.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

Deno.test("a company's device key resolves to that company only", async () => {
  const t = (await deviceTokenFor(A, "server-key"))!;
  assertEquals(await tenantFromDeviceToken(t, "server-key"), A);
  assertEquals(await tenantFromDeviceToken(t.replace(A, B), "server-key"), null);
});

Deno.test("the old shared key and forged keys are rejected", async () => {
  assertEquals(await tenantFromDeviceToken("essl_cloud_secure_push_token_2026", "server-key"), null);
  assertEquals(await tenantFromDeviceToken(`zh1_${A}_${"0".repeat(40)}`, "server-key"), null);
  assertEquals(await tenantFromDeviceToken((await deviceTokenFor(A, "other-key"))!, "server-key"), null);
  assertEquals(await tenantFromDeviceToken("", "server-key"), null);
});
