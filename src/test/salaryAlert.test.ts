import { describe, expect, it } from 'vitest';
import { salaryAlertMonth, salaryAlertRoleAllowed } from '../../supabase/functions/_shared/salaryAlert';

describe('salary credited alerts', () => {
  it('uses one duplicate key for every spelling of the same salary month', () => {
    const result = { key: '2026-12', label: 'December 2026' };
    expect(salaryAlertMonth({ month: 12, year: 2026 })).toEqual(result);
    expect(salaryAlertMonth({ monthYear: 'Dec 2026' })).toEqual(result);
    expect(salaryAlertMonth({ monthYear: 'December 2026' })).toEqual(result);
  });
  it('rejects invalid months instead of sending an ambiguous salary claim', () => {
    expect(salaryAlertMonth({ month: 13, year: 2026 })).toBeNull();
    expect(salaryAlertMonth({})).toBeNull();
    expect(salaryAlertMonth({ monthYear: 'Salary 2026' })).toBeNull();
  });
  it('allows both administrator sign-ins but never a staff or manager broadcast', () => {
    expect(salaryAlertRoleAllowed('admin')).toBe(true);
    expect(salaryAlertRoleAllowed('statutory_admin')).toBe(true);
    expect(salaryAlertRoleAllowed('staff')).toBe(false);
    expect(salaryAlertRoleAllowed('manager')).toBe(false);
  });
});