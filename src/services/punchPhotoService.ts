// Kiosk punch photos: stored privately on the server; managers load each one through a signed-in check (no shareable links).
import { FUNCTIONS_BASE, functionAuthHeaders } from '../lib/dataApi';

const call = async (body: unknown): Promise<any | null> => {
  const headers = await functionAuthHeaders();
  if (!headers) return null;
  try {
    const res = await fetch(`${FUNCTIONS_BASE}/punch-photo`, { method: 'POST', headers, body: JSON.stringify(body) });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
};

const isServerId = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

export const punchPhotoService = {
  /** Upload a punch photo for a saved (server) punch. Safe to retry: the server ignores repeats. */
  async upload(eventId: string, photo?: string): Promise<boolean> {
    if (!photo || !isServerId(eventId) || !photo.startsWith('data:image/jpeg;base64,')) return false;
    const r = await call({ action: 'upload', eventId, image: photo });
    return !!r?.ok;
  },
  /** Photos keyed by punch id, as in-page addresses that only work in this tab. Empty for non-managers. */
  async viewLinks(eventIds: string[]): Promise<Record<string, string>> {
    const ids = eventIds.filter(isServerId).slice(0, 100);
    const out: Record<string, string> = {};
    if (!ids.length) return out;
    const headers = await functionAuthHeaders();
    if (!headers) return out;
    const queue = [...ids];
    const worker = async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        try {
          const res = await fetch(`${FUNCTIONS_BASE}/punch-photo`, { method: 'POST', headers, body: JSON.stringify({ action: 'view', eventId: id }) });
          if (res.status === 401 || res.status === 403) { queue.length = 0; return; }
          if (res.ok) out[id] = URL.createObjectURL(await res.blob());
        } catch { /* skip this photo */ }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    return out;
  },
};
