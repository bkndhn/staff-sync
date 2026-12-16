import { describe, expect, it } from 'vitest';
import { displayRole, isStatutoryRole } from '../utils/statutoryScope';
import {
  statutoryColumnsAllowed,
  statutoryTableAllowed,
  STATUTORY_HIDDEN_SETTING_KEYS,
} from '../../supabase/functions/_shared/statutoryIsolation';

describe('statutory sign-in isolation and wording', () => {
  it('looks like a normal administrator without exposing the underlying role', () => {
    expect(isStatutoryRole('statutory_admin')).toBe(true);
    expect(displayRole('statutory_admin')).toBe('admin');
    expect(displayRole('manager')).toBe('manager');
  });

  it('allows staff-linked tables only through a server staff-id scope', () => {
    expect(statutoryTableAllowed('attendance', 'staff_id')).toBe(true);
    expect(statutoryTableAllowed('staff', 'id')).toBe(true);
    expect(statutoryTableAllowed('payroll_runs')).toBe(false);
    expect(statutoryTableAllowed('ai_insights')).toBe(false);
    expect(statutoryTableAllowed('statutory_portal_config')).toBe(false);
  });

  it('blocks embedded side channels and hides statutory login settings', () => {
    expect(statutoryColumnsAllowed('id,staff(name,location)')).toBe(false);
    expect(statutoryColumnsAllowed('id,staff_id,status')).toBe(true);
    expect(STATUTORY_HIDDEN_SETTING_KEYS).toContain('statutory_login_details');
  });
});
