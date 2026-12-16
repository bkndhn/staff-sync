/**
 * Firebase web values are PUBLIC: they identify the Firebase project and are shipped
 * to every browser anyway (the service worker needs them too). The private key stays
 * with the connector and is used only by the edge functions.
 *
 * These defaults are committed because the connector never synced the VITE_ vars into
 * the build, and without them the app silently never registers a single device for
 * alerts. Set the VITE_FIREBASE_* values to override them for another project.
 */
export const firebaseWebConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyCMZcQ0F0FNKBMldjIC6JdEGtuKVpErQEg',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'zenhr-a2e5e.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'zenhr-a2e5e',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'zenhr-a2e5e.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '789717775828',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:789717775828:web:356b0a1a1fe4ea38cc2d05',
};

export const firebaseVapidKey =
  import.meta.env.VITE_FIREBASE_VAPID_KEY ||
  'BNoGvDbMXVh-GLRGp3u8U5u3-KfdJ38QqyZuklRT3jySdrFtPITZ5G0kJjC_Ba9t0jmn5hV9FFz1zMyGad0';
