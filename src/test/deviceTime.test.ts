import { describe, expect, it } from 'vitest';
import { iclockDirection, wallClock } from '../../supabase/functions/_shared/deviceTime';

describe('attendance machine time and direction', () => {
  it('keeps the local wall time when a device also sends its offset', () => {
    expect(wallClock('2026-12-16T09:00:00+05:30', 'Asia/Kolkata'))
      .toEqual({ date: '2026-12-16', minutes: 540 });
    expect(wallClock('2026-12-16 18:05:22', 'Asia/Kolkata'))
      .toEqual({ date: '2026-12-16', minutes: 1085 });
  });

  it('rejects impossible times instead of saving a bad punch', () => {
    expect(wallClock('2026-12-16 28:90:00', 'Asia/Kolkata')).toBeNull();
    expect(wallClock('not-a-time', 'Asia/Kolkata')).toBeNull();
    expect(wallClock('2026-02-30 09:00:00', 'Asia/Kolkata')).toBeNull();
    expect(wallClock('2026-12-16 09:00:99', 'Asia/Kolkata')).toBeNull();
  });

  it('maps iClock state 0 to IN and 1 to OUT without guessing other states', () => {
    expect(iclockDirection('0')).toBe('in');
    expect(iclockDirection('1')).toBe('out');
    expect(iclockDirection('4')).toBeUndefined();
  });
});
