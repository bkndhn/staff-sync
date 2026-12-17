import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { isStaleTokenError, tokenErrorCode } from '../utils/pushToken';

describe('FCM token recovery', () => {
  it('forgets only tokens Firebase says are unregistered', () => {
    expect(isStaleTokenError({ details: [{ errorCode: 'UNREGISTERED' }] })).toBe(true);
    expect(isStaleTokenError({ message: 'The registration token is not a valid FCM registration token' })).toBe(false);
    expect(tokenErrorCode({ details: [{ errorCode: 'UNREGISTERED' }] })).toBe('UNREGISTERED');
  });

  it('keeps healthy phones when a message argument is invalid', () => {
    expect(isStaleTokenError({ details: [{ errorCode: 'INVALID_ARGUMENT' }], message: 'Invalid notification payload' })).toBe(false);
    expect(isStaleTokenError({ details: [{ errorCode: 'QUOTA_EXCEEDED' }] })).toBe(false);
  });

  it('reads the real Firebase error envelope without deleting tokens for other errors', () => {
    expect(isStaleTokenError({ error: { details: [{ errorCode: 'UNREGISTERED' }] } })).toBe(true);
    expect(isStaleTokenError({ error: { status: 'NOT_FOUND', message: 'Project not found' } })).toBe(false);
    expect(isStaleTokenError({ error: { details: [{ errorCode: 'INVALID_ARGUMENT' }] } })).toBe(false);
  });

  it('keeps browser and server stale-token rules identical', () => {
    expect(readFileSync('src/utils/pushToken.ts', 'utf8'))
      .toBe(readFileSync('supabase/functions/_shared/pushToken.ts', 'utf8'));
  });
});
