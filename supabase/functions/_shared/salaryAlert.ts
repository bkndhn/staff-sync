/** Stable salary-month identity prevents different labels bypassing duplicate checks. */
export function salaryAlertMonth(input: { month?: unknown; year?: unknown; monthYear?: unknown }): { key: string; label: string } | null {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  let month = Number(input.month), year = Number(input.year);
  if (input.monthYear !== undefined) {
    if (typeof input.monthYear !== 'string') return null;
    const match = input.monthYear.trim().match(/^([A-Za-z]+)\s+(\d{4})$/);
    if (!match) return null;
    month = months.findIndex(m => m.toLowerCase() === match[1].toLowerCase() || m.slice(0, 3).toLowerCase() === match[1].toLowerCase()) + 1;
    year = Number(match[2]);
  }
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(year) || year < 2000 || year > 2100) return null;
  return { key: `${year}-${String(month).padStart(2, '0')}`, label: `${months[month - 1]} ${year}` };
}

export function salaryAlertRoleAllowed(role: string): boolean {
  return role === 'admin' || role === 'statutory_admin';
}