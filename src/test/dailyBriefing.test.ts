import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildStaffBriefing, STAFF_BRIEFING_TIME } from '../utils/dailyBriefing';

describe('one daily staff briefing', () => {
  it('includes worked hours, monthly attendance and leave in one message', () => {
    const result = buildStaffBriefing({
      name: 'Asha Kumar',
      day: { checkIn: '09:00', checkOut: '18:15', workedMinutes: 555 },
      monthPresent: 18,
      monthAbsent: 2,
      pendingLeave: 1,
      approvedLeaveTomorrow: false,
    });
    expect(result.title).toContain('Asha');
    expect(result.body).toContain('09:00 – 18:15');
    expect(result.body).toContain('9h 15m');
    expect(result.body).toContain('18 present · 2 absent');
    expect(result.body).toContain('1 leave request(s) awaiting approval');
  });

  it('uses tomorrow’s approved leave instead of the pending count', () => {
    const result = buildStaffBriefing({
      name: 'Ravi', day: null, monthPresent: 0, monthAbsent: 1, pendingLeave: 2, approvedLeaveTomorrow: true,
    });
    expect(result.body).toContain('no working hours recorded');
    expect(result.body).toContain('approved leave tomorrow');
    expect(result.body).not.toContain('awaiting approval');
  });

  it('runs with the existing 7 PM digest and shares exact wording with the server', () => {
    expect(STAFF_BRIEFING_TIME).toBe('19:00');
    expect(readFileSync('src/utils/dailyBriefing.ts', 'utf8'))
      .toBe(readFileSync('supabase/functions/_shared/dailyBriefing.ts', 'utf8'));
  });
});
