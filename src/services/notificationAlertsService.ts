import { dataApi, FUNCTIONS_BASE, functionAuthHeaders } from '../lib/dataApi';

export interface NotificationPreferences {
  id?: string;
  tenantId?: string;
  dailyAttendanceEnabled: boolean;
  dailyAttendanceTime: string; // HH:MM
  timezone: string;
  uninformedLeaveEnabled: boolean;
  salaryCreditEnabled: boolean;
  punchAlertsEnabled: boolean;
  lastDailySentDate?: string | null;
}

export interface NotificationLogEntry {
  id: string;
  category: string;
  audience: string;
  title: string;
  body?: string | null;
  status: string;
  pushCount: number;
  createdAt: string;
}

const DEFAULT_PREFS: NotificationPreferences = {
  dailyAttendanceEnabled: false,
  dailyAttendanceTime: '19:00',
  timezone: 'Asia/Kolkata',
  uninformedLeaveEnabled: true,
  salaryCreditEnabled: true,
  punchAlertsEnabled: true,
};

async function callFunction(payload: Record<string, unknown>): Promise<any> {
  const headers = await functionAuthHeaders();
  if (!headers) throw new Error('Please sign in again before sending alerts.');
  const res = await fetch(`${FUNCTIONS_BASE}/notifications`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error || 'Notification request failed');
  return json;
}

export const notificationAlertsService = {
  async getPreferences(): Promise<NotificationPreferences> {
    const { data, error } = await dataApi
      .from('notification_preferences')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(1);

    if (error || !data || data.length === 0) return { ...DEFAULT_PREFS };
    const row: any = data[0];
    return {
      id: row.id,
      tenantId: row.tenant_id,
      dailyAttendanceEnabled: !!row.daily_attendance_enabled,
      dailyAttendanceTime: String(row.daily_attendance_time || '19:00').slice(0, 5),
      timezone: row.timezone || 'Asia/Kolkata',
      uninformedLeaveEnabled: row.uninformed_leave_enabled !== false,
      salaryCreditEnabled: row.salary_credit_enabled !== false,
      punchAlertsEnabled: row.punch_alerts_enabled !== false,
      lastDailySentDate: row.last_daily_sent_date,
    };
  },

  async savePreferences(prefs: NotificationPreferences): Promise<boolean> {
    const values: Record<string, unknown> = {
      daily_attendance_enabled: prefs.dailyAttendanceEnabled,
      daily_attendance_time: `${prefs.dailyAttendanceTime}:00`,
      timezone: prefs.timezone,
      uninformed_leave_enabled: prefs.uninformedLeaveEnabled,
      salary_credit_enabled: prefs.salaryCreditEnabled,
      punch_alerts_enabled: prefs.punchAlertsEnabled,
    };

    if (prefs.id) {
      const { error } = await dataApi.from('notification_preferences').update(values).eq('id', prefs.id);
      return !error;
    }
    const { error } = await dataApi.from('notification_preferences').insert(values);
    return !error;
  },

  async getLog(limit = 50): Promise<NotificationLogEntry[]> {
    const { data, error } = await dataApi
      .from('notification_log')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error || !data) return [];
    return data.map((row: any) => ({
      id: row.id,
      category: row.category,
      audience: row.audience,
      title: row.title,
      body: row.body,
      status: row.status,
      pushCount: row.push_count ?? 0,
      createdAt: row.created_at,
    }));
  },

  async broadcastSalaryCredit(input: { monthYear?: string; month?: number; year?: number; message?: string }) {
    return callFunction({ action: 'salary_credit', ...input });
  },

  async notifyUninformedLeave(input: { staffName?: string; location?: string; floor?: string; date: string }) {
    try {
      return await callFunction({ action: 'uninformed_leave', ...input });
    } catch (err) {
      console.warn('Uninformed leave alert failed', err);
      return null;
    }
  },

  async sendDailySummaryNow(date?: string) {
    return callFunction({ action: 'daily_attendance_test', date });
  },

  async notifyPunctuality(input: { staffId: string; kind: 'late_arrival' | 'early_leave'; minutes: number; time: string; date: string }) {
    try {
      return await callFunction({ action: 'punctuality', ...input });
    } catch (err) {
      console.warn('Punctuality alert failed', err);
      return null;
    }
  },
};

export default notificationAlertsService;
