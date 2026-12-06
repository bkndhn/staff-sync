// Branch managers and supervisors may only change recent attendance.
// Older days need an administrator, or an approved correction request.
import { localStamp } from "./fingerprintPunch.ts";

export const LIMITED_ATTENDANCE_ROLES = ["manager", "supervisor", "floor_supervisor"];

/** Oldest day (company-local) these roles may still change: yesterday, so late offline punches still save. */
export function earliestEditableDate(nowMs: number, tz: string): string {
  return localStamp(nowMs - 24 * 60 * 60 * 1000, tz).date;
}

export function isPastLocked(date: unknown, nowMs: number, tz: string): boolean {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(date)) return true;
  return date.slice(0, 10) < earliestEditableDate(nowMs, tz);
}
