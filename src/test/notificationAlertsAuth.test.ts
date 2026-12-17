import { afterEach, describe, expect, it, vi } from 'vitest';
const { authHeaders } = vi.hoisted(() => ({ authHeaders: vi.fn() }));
vi.mock('../lib/dataApi', () => ({ dataApi: {}, FUNCTIONS_BASE: 'https://example.test/functions/v1', functionAuthHeaders: authHeaders }));
import { notificationAlertsService } from '../services/notificationAlertsService';

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
describe('Settings alert authentication', () => {
  it('sends using the current authenticated session without a legacy browser token', async () => {
    authHeaders.mockResolvedValue({ Authorization: 'Bearer test-session', 'Content-Type': 'application/json' });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ recipients: 1, pushed: 1 }) });
    vi.stubGlobal('fetch', fetchMock);
    await notificationAlertsService.broadcastSalaryCredit({ month: 12, year: 2026 });
    expect(fetchMock).toHaveBeenCalledWith('https://example.test/functions/v1/notifications', expect.objectContaining({
      headers: { Authorization: 'Bearer test-session', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'salary_credit', month: 12, year: 2026 }),
    }));
  });
  it('never sends a salary alert when no signed-in session exists', async () => {
    authHeaders.mockResolvedValue(null);
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    await expect(notificationAlertsService.broadcastSalaryCredit({ month: 12, year: 2026 })).rejects.toThrow('Please sign in again');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});