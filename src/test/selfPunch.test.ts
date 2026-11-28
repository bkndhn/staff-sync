import { readFileSync } from 'fs';
import { describe, it, expect } from 'vitest';
import { decideSelfPunch, cleanSelfStatus, minutesBetween, SELF_PUNCH_COOLDOWN_MS } from '../utils/selfPunch';

const NOW = 1_800_000_000_000;

describe('staff phone punch rules', () => {
  it('lets a staff member marked Absent clock in when they arrive', () => {
    const d = decideSelfPunch({ status: 'Absent' }, 'in', NOW);
    expect(d).toEqual({ ok: true, kind: 'in', wasAbsent: true });
  });
  it('a normal first Clock In is not flagged as absent', () => {
    expect(decideSelfPunch(null, 'in', NOW)).toEqual({ ok: true, kind: 'in', wasAbsent: false });
  });
  it('blocks a second Clock In', () => {
    expect(decideSelfPunch({ arrivalTime: '09:00:00', status: 'Present' }, 'in', NOW).ok).toBe(false);
  });
  it('blocks Clock Out before Clock In, even for an absent record', () => {
    expect(decideSelfPunch({ status: 'Absent' }, 'out', NOW).ok).toBe(false);
  });
  it('blocks Clock Out while on a break', () => {
    expect(decideSelfPunch({ arrivalTime: '09:00', breakTimeOut: '13:00' }, 'out', NOW).ok).toBe(false);
  });
  it('blocks ending a break that never started and taking a second break', () => {
    expect(decideSelfPunch({ arrivalTime: '09:00' }, 'break_in', NOW).ok).toBe(false);
    expect(decideSelfPunch({ arrivalTime: '09:00', breakTimeOut: '13:00', breakTimeIn: '13:30' }, 'break_out', NOW).ok).toBe(false);
  });
  it('blocks any punch after Clock In and Clock Out are both done', () => {
    expect(decideSelfPunch({ arrivalTime: '09:00', leavingTime: '18:00' }, 'out', NOW).ok).toBe(false);
  });
  it('treats two punches within one minute as a double tap', () => {
    expect(decideSelfPunch(null, 'in', NOW, NOW - 30_000).ok).toBe(false);
    expect(decideSelfPunch(null, 'in', NOW, NOW - SELF_PUNCH_COOLDOWN_MS).ok).toBe(true);
  });
  it('rejects unknown punch kinds', () => {
    expect(decideSelfPunch(null, 'delete', NOW).ok).toBe(false);
  });
});

describe('day value always matches the status', () => {
  it('cannot claim a full day with a Half Day status', () => {
    expect(cleanSelfStatus('Half Day', 1)).toEqual({ status: 'Half Day', value: 0.5 });
  });
  it('3/4 Day is worth 0.75 and Present is worth 1', () => {
    expect(cleanSelfStatus('3/4 Day', 1)).toEqual({ status: '3/4 Day', value: 0.75 });
    expect(cleanSelfStatus('Present', 0)).toEqual({ status: 'Present', value: 1 });
  });
  it('unknown statuses such as Manual Override fall back to Present', () => {
    expect(cleanSelfStatus('Manual Override', 1)).toEqual({ status: 'Present', value: 1 });
  });
  it('Pending Full Day value is kept between 0 and 1', () => {
    expect(cleanSelfStatus('Pending Full Day', 5).value).toBe(1);
  });
  it('break minutes are counted from the two times', () => {
    expect(minutesBetween('13:00:00', '13:45:10')).toBe(45);
  });
});

it('app punch rules match the server copy', () => {
  const strip = (s: string) => s.split('\n').filter(l => !l.startsWith('// Copy of')).join('\n');
  expect(strip(readFileSync('src/utils/selfPunch.ts', 'utf8'))).toBe(readFileSync('supabase/functions/_shared/selfPunch.ts', 'utf8'));
});
