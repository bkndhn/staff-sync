import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { isPastLocked } from "./attendanceEditWindow.ts";

const now = Date.parse("2026-12-06T08:00:00Z"); // 13:30 on 6 Dec in India

Deno.test("supervisors can change today and yesterday, not older days", () => {
  assertEquals(isPastLocked("2026-12-06", now, "Asia/Kolkata"), false);
  assertEquals(isPastLocked("2026-12-05", now, "Asia/Kolkata"), false);
  assertEquals(isPastLocked("2026-12-04", now, "Asia/Kolkata"), true);
  assertEquals(isPastLocked("2026-11-01", now, "Asia/Kolkata"), true);
  assertEquals(isPastLocked("2026-12-20", now, "Asia/Kolkata"), false);
});

Deno.test("a missing or malformed date is treated as locked", () => {
  assertEquals(isPastLocked(undefined, now, "Asia/Kolkata"), true);
  assertEquals(isPastLocked("yesterday", now, "Asia/Kolkata"), true);
});
