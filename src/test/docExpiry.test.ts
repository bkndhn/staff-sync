import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { daysLeft, expiryState, shouldAlert } from '../utils/docExpiry';

describe('document expiry rules', () => {
  it('counts days left', () => { expect(daysLeft('2026-12-22', '2026-11-22')).toBe(30); });
  it('alerts 30 days before', () => { expect(shouldAlert('2026-12-22', '2026-11-22')).toBe(true); });
  it('alerts 7 days before and on the day', () => {
    expect(shouldAlert('2026-11-29', '2026-11-22')).toBe(true);
    expect(shouldAlert('2026-11-22', '2026-11-22')).toBe(true);
  });
  it('does not alert on other days', () => { expect(shouldAlert('2026-12-10', '2026-11-22')).toBe(false); });
  it('repeats weekly on Monday after expiry', () => {
    expect(shouldAlert('2026-11-01', '2026-11-23')).toBe(true); // Monday
    expect(shouldAlert('2026-11-01', '2026-11-24')).toBe(false);
  });
  it('labels states', () => {
    expect(expiryState('2026-11-20', '2026-11-22')).toBe('expired');
    expect(expiryState('2026-11-27', '2026-11-22')).toBe('soon');
    expect(expiryState('2026-12-15', '2026-11-22')).toBe('upcoming');
  });
  it('server copy matches app copy', () => {
    const strip = (p: string) => readFileSync(p, 'utf8').split('\n').slice(1).join('\n');
    expect(strip('supabase/functions/_shared/docExpiry.ts')).toBe(strip('src/utils/docExpiry.ts'));
  });
});
