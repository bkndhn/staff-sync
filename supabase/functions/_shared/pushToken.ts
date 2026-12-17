/**
 * Which FCM send failures mean "this device token is gone" — and nothing else.
 *
 * Deleting a token on a generic INVALID_ARGUMENT used to throw away healthy phones
 * whenever a message field was wrong: the table stayed empty and nobody got alerts.
 */
export const STALE_TOKEN_ERRORS = new Set(['UNREGISTERED', 'INVALID_REGISTRATION_TOKEN']);

/** Read the FCM error code out of the gateway's error payload. */
export function tokenErrorCode(error: unknown): string {
  const nested = (error as { error?: unknown })?.error;
  if (nested && nested !== error) return tokenErrorCode(nested);
  const details = (error as { details?: Array<{ errorCode?: string }> })?.details;
  const code = details?.find((d) => d?.errorCode)?.errorCode;
  if (code) return code.toUpperCase();
  const message = String((error as { message?: string })?.message || error || '').toUpperCase();
  for (const known of STALE_TOKEN_ERRORS) if (message.includes(known)) return known;
  return '';
}

/** True only when the token itself is dead and should be forgotten. */
export function isStaleTokenError(error: unknown): boolean {
  return STALE_TOKEN_ERRORS.has(tokenErrorCode(error));
}
