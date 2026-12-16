// Firebase phone alerts: registers this browser with Firebase and saves its alert address
// on the server (notifications edge function, action "register_fcm"). The address table is
// server-only, so the browser never reads or writes it directly.
import { FUNCTIONS_BASE, functionAuthHeaders } from '../lib/dataApi';
import { FIREBASE_WEB } from '../config/firebaseWeb';

const env = import.meta.env;
const appId = (env.VITE_LOVABLE_CONNECTOR_FIREBASE_MESSAGING_APP_ID as string | undefined) || FIREBASE_WEB.appId;
const vapidKey = (env.VITE_LOVABLE_CONNECTOR_FIREBASE_MESSAGING_VAPID_KEY as string | undefined) || FIREBASE_WEB.vapidKey;
const firebaseConfig = {
  apiKey: (env.VITE_LOVABLE_CONNECTOR_FIREBASE_MESSAGING_WEB_API_KEY as string | undefined) || FIREBASE_WEB.apiKey,
  projectId: (env.VITE_LOVABLE_CONNECTOR_FIREBASE_MESSAGING_PROJECT_ID as string | undefined) || FIREBASE_WEB.projectId,
  appId: appId || '',
  messagingSenderId: appId?.split(':')[1] ?? '',
};

/** Separate scope so it never clashes with the app's main offline worker. */
const SW_SCOPE = '/firebase-cloud-messaging-push-scope';
const SYNC_INTERVAL_MS = 12 * 60 * 60 * 1000;

export type PushResult =
  | { status: 'registered' }
  | { status: 'not-configured' | 'unsupported' | 'open-in-new-tab' | 'denied' | 'not-signed-in' | 'failed' | 'not-due'; detail?: string };

export const fcmConfigured = () =>
  Boolean(firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId && vapidKey && firebaseConfig.messagingSenderId);

export const PUSH_MESSAGES: Record<PushResult['status'], string> = {
  registered: 'Phone alerts are on for this device.',
  'not-configured': 'Phone alerts are not set up yet. Ask your admin to finish the Firebase setup.',
  unsupported: 'This browser cannot receive phone alerts. Try Chrome on Android, or add the app to your iPhone home screen.',
  'open-in-new-tab': 'Open the app in its own tab (or the installed app) to turn on alerts.',
  denied: 'Alerts are blocked. Allow notifications for this site in your browser settings, then try again.',
  'not-signed-in': 'Please sign in again, then turn on alerts.',
  failed: 'Could not turn on alerts. Please try again.',
  'not-due': 'Phone alerts are already on for this device.',
};

async function identityKey(headers: Record<string, string>): Promise<string> {
  const token = headers['x-session-token'] || headers.Authorization || '';
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    return Array.from(new Uint8Array(digest)).slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return 'this-device';
  }
}

async function registerThisDevice(requestPermission: boolean, force = false): Promise<PushResult> {
  if (!fcmConfigured()) return { status: 'not-configured' };
  if (typeof window === 'undefined' || !('Notification' in window) || !('serviceWorker' in navigator)) {
    return { status: 'unsupported' };
  }
  if (window.top !== window.self) return { status: 'open-in-new-tab' };
  // Silent repair never asks for permission; the visible Turn on button does.
  if (!requestPermission && Notification.permission !== 'granted') return { status: 'denied' };

  const { isSupported, getMessaging, getToken } = await import('firebase/messaging');
  if (!(await isSupported().catch(() => false))) return { status: 'unsupported' };

  const permission = Notification.permission === 'granted'
    ? 'granted'
    : requestPermission ? await Notification.requestPermission() : Notification.permission;
  if (permission !== 'granted') return { status: 'denied' };

  const headers = await functionAuthHeaders();
  if (!headers) return { status: 'not-signed-in' };
  const syncKey = `fcm:last-sync:${await identityKey(headers)}`;
  if (!force && !requestPermission) {
    try {
      if (Date.now() - Number(localStorage.getItem(syncKey) || 0) < SYNC_INTERVAL_MS) return { status: 'not-due' };
    } catch { /* private browsing: still try */ }
  }

  try {
    const { initializeApp, getApps } = await import('firebase/app');
    const app = getApps()[0] || initializeApp(firebaseConfig);
    const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js', { scope: SW_SCOPE });
    const token = await getToken(getMessaging(app), { vapidKey, serviceWorkerRegistration: registration });
    if (!token) return { status: 'failed', detail: 'Firebase returned no device token' };

    const res = await fetch(`${FUNCTIONS_BASE}/notifications`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'register_fcm',
        token,
        platform: 'web',
        deviceName: navigator.userAgent.slice(0, 200),
      }),
    });
    if (res.status === 401) return { status: 'not-signed-in' };
    if (!res.ok) return { status: 'failed', detail: await res.text().catch(() => '') };
    try {
      localStorage.setItem('fcm:registered', '1');
      localStorage.setItem(syncKey, String(Date.now()));
    } catch { /* ignore */ }
    return { status: 'registered' };
  } catch (e) {
    console.error('Phone alert setup failed:', e);
    return { status: 'failed', detail: (e as Error).message };
  }
}

// Call from a click handler: browsers ignore permission requests without a user gesture.
export async function enableFcmPush(): Promise<PushResult> {
  return registerThisDevice(true, true);
}

let syncInFlight: Promise<PushResult> | null = null;
/**
 * Re-save this phone's alert address after sign-in, app start and returning to the tab.
 * A token deleted by Firebase or by an earlier server error therefore heals automatically.
 * No prompt, no staff notification, and at most one registration per person every 12 hours.
 */
export function syncFcmRegistration(force = false): Promise<PushResult> {
  if (!syncInFlight || force) {
    syncInFlight = registerThisDevice(false, force).finally(() => { syncInFlight = null; });
  }
  return syncInFlight;
}

export const isFcmRegisteredHere = () => {
  try { return localStorage.getItem('fcm:registered') === '1' && Notification.permission === 'granted'; } catch { return false; }
};

/** Ask the server to send a "punch recorded" alert. The server builds it from the saved punch only. */
export async function requestPunchConfirmation(staffId: string): Promise<void> {
  try {
    const headers = await functionAuthHeaders();
    if (!headers) return;
    await fetch(`${FUNCTIONS_BASE}/notifications`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'punch_confirm', staffId }),
    });
  } catch { /* alerts never block a punch */ }
}

export type MuteKind = 'punch' | 'reminder' | 'report';

async function muteCall(payload: Record<string, unknown>): Promise<{ muted: MuteKind[]; devices: number } | null> {
  try {
    const headers = await functionAuthHeaders();
    if (!headers) return null;
    const res = await fetch(`${FUNCTIONS_BASE}/notifications`, { method: 'POST', headers, body: JSON.stringify(payload) });
    if (!res.ok) return null;
    const j = await res.json();
    return { muted: (j.muted || []) as MuteKind[], devices: Number(j.devices) || 0 };
  } catch { return null; }
}

/** Which alert groups this person has turned off on their phones. */
export const getAlertMutes = () => muteCall({ action: 'get_alert_mutes' });
export const setAlertMute = (kind: MuteKind, muted: boolean) => muteCall({ action: 'set_alert_mute', kind, muted });
