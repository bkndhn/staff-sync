import type { Role } from '@/types';

/**
 * Statutory (labour-inspector) sign-ins see a normal company admin app: no "statutory"
 * wording, no extra login choices, no special navigation. This is the ONE place that
 * decides what is different for them — every screen and every server filter uses it.
 */
export const STATUTORY_ROLES: Role[] = ['statutory_admin', 'statutory'];

export function isStatutoryRole(role?: string | null): boolean {
  return STATUTORY_ROLES.includes(role as Role);
}

/** The role the interface should present: an ordinary company admin. */
export function displayRole(role?: string | null): Role | string | undefined {
  return isStatutoryRole(role) ? 'admin' : role || undefined;
}

/** Table names used by the data API that carry staff rows scoped to statutory staff. */
export const STATUTORY_STAFF_TABLES = [
  'staff',
  'attendance',
  'salary_structures',
  'payroll_runs',
  'payroll_items',
  'leave_requests',
  'staff_documents',
  'tax_declarations',
  'payslip_links',
  'loans',
  'payout_batch_items',
  'fcm_tokens',
  'face_embeddings',
  'fingerprint_credentials',
  'accommodation_meals',
  'weekoff_swap_requests',
];
