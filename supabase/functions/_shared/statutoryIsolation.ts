/**
 * Server-side isolation for the statutory sign-in. It may read only rows belonging
 * to staff marked is_statutory, plus non-personal company configuration.
 */
export const STATUTORY_CONFIG_TABLES = new Set([
  'app_settings',
  'app_users', // separately restricted to the signed-in person's own row
  'tenants',   // separately restricted to their own tenant
  'locations',
  'designations',
  'floors',
  'salary_categories',
  'location_shift_config',
  'location_designation_shift_config',
  'break_types',
  'break_policies',
  'holidays',
  'feature_toggles',
  'announcements',
  'notification_preferences',
]);

export const STATUTORY_HIDDEN_SETTING_KEYS = ['statutory_login_details'];

export function statutoryTableAllowed(table: string, staffIdCol?: string): boolean {
  return Boolean(staffIdCol) || STATUTORY_CONFIG_TABLES.has(table);
}

/** Embedded selects bypass parent-row filters, so this role cannot use them. */
export function statutoryColumnsAllowed(columns?: string): boolean {
  return !columns?.includes('(');
}
