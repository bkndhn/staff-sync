/**
 * Public Firebase web-push settings. These identify the Firebase project in the
 * browser; they are not secret. The service-account key stays server-side.
 *
 * Committed so the published/Vercel build can register phones even when connector
 * environment variables are not injected there. Environment values still win.
 */
const env = import.meta.env;

export const FIREBASE_WEB = {
  apiKey: env.VITE_LOVABLE_CONNECTOR_FIREBASE_MESSAGING_WEB_API_KEY || "AIzaSyC_oFj3ouNN7d5aclt31gEWuNScr3_dmss",
  projectId: env.VITE_LOVABLE_CONNECTOR_FIREBASE_MESSAGING_PROJECT_ID || "zenhr-18c3e",
  appId: env.VITE_LOVABLE_CONNECTOR_FIREBASE_MESSAGING_APP_ID || "1:369089036726:web:3c082e208faa8a2dc68117",
  vapidKey: env.VITE_LOVABLE_CONNECTOR_FIREBASE_MESSAGING_VAPID_KEY || "BCSLY2pc8kzZMsJJf2lYJritahgAWOmJTCnh-FKTtofG7B-W3nKj0_tcuU6KBl6y3331IDxF1Z8PSnRhbqakdlQ",
};
