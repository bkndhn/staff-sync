// Keep in sync with supabase/functions/_shared/docExpiry.ts (guarded by docExpirySync test).
export const DOC_TYPES = ['Aadhaar / ID card', 'PAN card', 'Passport', 'Visa / Work permit', 'Employment contract', 'Food safety certificate', 'Medical fitness certificate', 'Driving licence', 'Police verification', 'Other'] as const;
/** Days before expiry when an alert is sent; 0 = expiry day. */
export const ALERT_DAYS = [30, 15, 7, 1, 0] as const;

export function daysLeft(expiry: string, today: string): number {
  const a = Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10));
  const b = Date.UTC(+expiry.slice(0, 4), +expiry.slice(5, 7) - 1, +expiry.slice(8, 10));
  return Math.round((b - a) / 86400000);
}

export type ExpiryState = 'expired' | 'soon' | 'upcoming' | 'ok';
export function expiryState(expiry: string, today: string): ExpiryState {
  const d = daysLeft(expiry, today);
  if (d < 0) return 'expired';
  if (d <= 7) return 'soon';
  if (d <= 30) return 'upcoming';
  return 'ok';
}

/** True on the days an alert should go out: 30/15/7/1/0 days before, then every Monday while expired. */
export function shouldAlert(expiry: string, today: string): boolean {
  const d = daysLeft(expiry, today);
  if ((ALERT_DAYS as readonly number[]).includes(d)) return true;
  if (d < 0) return new Date(today + 'T00:00:00Z').getUTCDay() === 1;
  return false;
}
