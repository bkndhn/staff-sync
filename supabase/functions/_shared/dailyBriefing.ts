/**
 * One overall evening briefing per staff member: hours worked, this month's
 * attendance, and leave. Shared wording rules live here so they can be tested
 * without sending a single notification.
 */
export const STAFF_BRIEFING_TIME = '19:00';

export interface BriefingDay {
  status?: string | null;
  checkIn?: string | null;
  checkOut?: string | null;
  workedMinutes?: number | null;
}

export interface BriefingInput {
  name: string;
  day: BriefingDay | null;
  monthPresent: number;
  monthAbsent: number;
  pendingLeave: number;
  approvedLeaveTomorrow: boolean;
}

export function formatWorkedHours(minutes: number | null | undefined): string {
  const total = Math.max(0, Math.round(minutes || 0));
  return `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, '0')}m`;
}

export function buildStaffBriefing(input: BriefingInput): { title: string; body: string } {
  const firstName = input.name.split(' ')[0] || 'there';
  const lines: string[] = [];
  if (input.day?.checkIn) {
    lines.push(
      `Today: ${input.day.checkIn}${input.day.checkOut ? ` – ${input.day.checkOut}` : ' – still working'} · ${formatWorkedHours(input.day.workedMinutes)}`,
    );
  } else {
    lines.push('Today: no working hours recorded');
  }
  lines.push(`This month: ${input.monthPresent} present · ${input.monthAbsent} absent`);
  if (input.approvedLeaveTomorrow) lines.push('You are on approved leave tomorrow');
  else if (input.pendingLeave > 0) lines.push(`${input.pendingLeave} leave request(s) awaiting approval`);
  else lines.push('Leave: nothing pending');
  return { title: `Your day at a glance, ${firstName}`, body: lines.join(' · ') };
}
