import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Loader2, Check, Send, History, AlertTriangle, Clock } from 'lucide-react';
import {
  notificationAlertsService,
  type NotificationPreferences,
  type NotificationLogEntry,
} from '../services/notificationAlertsService';
import { enableFcmPush, fcmConfigured, isFcmRegisteredHere, PUSH_MESSAGES } from '../services/fcmPushService';
import AlertSchedulesPanel from './AlertSchedulesPanel';
import PhoneAlertSwitches from './PhoneAlertSwitches';

const TIMEZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'UTC'];

const Toggle: React.FC<{ checked: boolean; onChange: (v: boolean) => void; label: string; hint: string }> = ({
  checked,
  onChange,
  label,
  hint,
}) => (
  <div className="flex items-center justify-between p-3 rounded-lg bg-[var(--bg-card)] border border-[var(--glass-border)] gap-3">
    <div className="flex-1">
      <p className="text-sm font-medium text-[var(--text-primary)]">{label}</p>
      <p className="text-xs text-[var(--text-muted)]">{hint}</p>
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${checked ? 'bg-blue-500' : 'bg-gray-400/40'}`}
    >
      <span
        className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-5' : ''
        }`}
      />
    </button>
  </div>
);

export const NotificationSettingsPanel: React.FC<{ hideAdvanced?: boolean }> = ({ hideAdvanced = false }) => {
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [logs, setLogs] = useState<NotificationLogEntry[]>([]);
  const [showLog, setShowLog] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [salaryMonth, setSalaryMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [deviceMsg, setDeviceMsg] = useState<string | null>(isFcmRegisteredHere() ? PUSH_MESSAGES.registered : null);

  const enableThisDevice = async () => {
    setBusy('device');
    const r = await enableFcmPush();
    setDeviceMsg(PUSH_MESSAGES[r.status]);
    setBusy(null);
  };

  useEffect(() => {
    notificationAlertsService.getPreferences().then((p) => {
      setPrefs(p);
      setLoading(false);
    });
  }, []);

  const loadLogs = useCallback(async () => {
    setLogs(await notificationAlertsService.getLog(30));
  }, []);

  useEffect(() => {
    if (showLog) loadLogs();
  }, [showLog, loadLogs]);

  const update = async (patch: Partial<NotificationPreferences>) => {
    if (!prefs) return;
    const next = { ...prefs, ...patch };
    setPrefs(next);
    const ok = await notificationAlertsService.savePreferences(next);
    if (ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      if (!next.id) {
        setPrefs(await notificationAlertsService.getPreferences());
      }
    } else {
      setError('Could not save notification settings.');
    }
  };

  const runNow = async (kind: 'summary' | 'salary') => {
    setBusy(kind);
    setError(null);
    setActionMessage(null);
    try {
      if (kind === 'summary') {
        const result = await notificationAlertsService.sendDailySummaryNow();
        setActionMessage(`Attendance summary sent to ${result?.pushed ?? 0} phone(s).`);
      } else {
        const [year, month] = salaryMonth.split('-').map(Number);
        const result = await notificationAlertsService.broadcastSalaryCredit({ month, year });
        setActionMessage(
          result?.skipped
            ? 'Salary credit notifications are switched off.'
            : result?.recipients
            ? `Salary credited alert sent to ${result.recipients} staff (${result.pushed ?? 0} phone(s)).`
            : `Already sent for this month${result?.duplicatesSkipped ? ` to ${result.duplicatesSkipped} staff` : ''}; no duplicate alerts were sent.`,
        );
      }
      if (showLog) loadLogs();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (loading || !prefs) {
    return (
      <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
        <Loader2 size={14} className="animate-spin" /> Loading notification settings…
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between p-3 rounded-lg bg-[var(--bg-card)] border border-[var(--glass-border)] gap-3">
        <div className="flex-1">
          <p className="text-sm font-medium text-[var(--text-primary)]">Phone alerts on this device</p>
          <p className="text-xs text-[var(--text-muted)]">
            {deviceMsg || (fcmConfigured() ? 'Get absence and summary alerts on this phone.' : PUSH_MESSAGES['not-configured'])}
          </p>
        </div>
        <button
          type="button"
          onClick={enableThisDevice}
          disabled={busy === 'device'}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-500/15 text-blue-500 hover:bg-blue-500/25 disabled:opacity-50 shrink-0"
        >
          {busy === 'device' ? <Loader2 size={14} className="animate-spin" /> : <Bell size={14} />}
          Turn on
        </button>
      </div>
      <PhoneAlertSwitches kinds={['report']} />
      {!hideAdvanced && <>
      <Toggle
        label="Punch IN / OUT alerts to staff"
        hint="Each staff member gets a phone alert when their punch is saved. Staff can also turn it off on their own phone."
        checked={prefs.punchAlertsEnabled}
        onChange={(v) => update({ punchAlertsEnabled: v })}
      />
      <Toggle
        label="Daily attendance summary"
        hint="Send a push summary of today's attendance to admins and managers."
        checked={prefs.dailyAttendanceEnabled}
        onChange={(v) => update({ dailyAttendanceEnabled: v })}
      />

      {prefs.dailyAttendanceEnabled && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-lg bg-[var(--bg-card)] border border-[var(--glass-border)]">
          <label className="text-xs text-[var(--text-muted)] space-y-1">
            <span className="flex items-center gap-1"><Clock size={12} /> Preferred time</span>
            <input
              type="time"
              value={prefs.dailyAttendanceTime}
              onChange={(e) => update({ dailyAttendanceTime: e.target.value })}
              className="input-premium w-full"
            />
          </label>
          <label className="text-xs text-[var(--text-muted)] space-y-1">
            <span>Time zone</span>
            <select
              value={prefs.timezone}
              onChange={(e) => update({ timezone: e.target.value })}
              className="input-premium w-full"
            >
              {TIMEZONES.map((tz) => (
                <option key={tz} value={tz}>{tz}</option>
              ))}
            </select>
          </label>
        </div>
      )}

      <Toggle
        label="Uninformed absence alerts"
        hint="Notify admins immediately when any location marks a staff member uninformed absent."
        checked={prefs.uninformedLeaveEnabled}
        onChange={(v) => update({ uninformedLeaveEnabled: v })}
      />

      <Toggle
        label="Salary credit notifications"
        hint="Notify every available staff member when their salary is credited."
        checked={prefs.salaryCreditEnabled}
        onChange={(v) => update({ salaryCreditEnabled: v })}
      />
      </>}
      <div className="p-3 rounded-lg bg-[var(--bg-card)] border border-[var(--glass-border)]">
        <p className="text-sm font-medium text-[var(--text-primary)]">One daily staff briefing</p>
        <p className="text-xs text-[var(--text-muted)]">At 7 PM each staff member receives today’s hours, this month’s attendance and leave status — once only.</p>
      </div>
      <label className="flex items-center justify-between gap-3 p-3 rounded-lg bg-[var(--bg-card)] border border-[var(--glass-border)]">
        <span>
          <span className="block text-sm font-medium text-[var(--text-primary)]">Salary month</span>
          <span className="block text-xs text-[var(--text-muted)]">A second click for the same month will not resend it.</span>
        </span>
        <input
          type="month"
          aria-label="Salary month"
          value={salaryMonth}
          onChange={(e) => setSalaryMonth(e.target.value)}
          className="input-premium w-36"
        />
      </label>

      <div className="flex flex-wrap gap-2">
        {!hideAdvanced && <button
          type="button"
          onClick={() => runNow('summary')}
          disabled={busy !== null}
          className="btn-secondary text-xs flex items-center gap-1.5 disabled:opacity-50"
        >
          {busy === 'summary' ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
          Send attendance summary now
        </button>}
        <button
          type="button"
          onClick={() => runNow('salary')}
          disabled={busy !== null || !prefs.salaryCreditEnabled || !salaryMonth}
          className="btn-secondary text-xs flex items-center gap-1.5 disabled:opacity-50"
        >
          {busy === 'salary' ? <Loader2 size={12} className="animate-spin" /> : <Bell size={12} />}
          Send salary credited alert
        </button>
        {!hideAdvanced && (
          <button
            type="button"
            onClick={() => setShowLog((v) => !v)}
            className="btn-secondary text-xs flex items-center gap-1.5"
          >
            <History size={12} /> {showLog ? 'Hide' : 'View'} notification log
          </button>
        )}
      </div>

      {!hideAdvanced && (
        <div className="pt-2 border-t border-[var(--glass-border)]">
          <AlertSchedulesPanel />
        </div>
      )}

      {saved && (
        <p className="text-xs text-emerald-500 flex items-center gap-1"><Check size={12} /> Saved</p>
      )}
      {actionMessage && (
        <p className="text-xs text-emerald-500 flex items-center gap-1"><Check size={12} /> {actionMessage}</p>
      )}
      {error && (
        <p className="text-xs text-red-500 flex items-center gap-1"><AlertTriangle size={12} /> {error}</p>
      )}

      {!hideAdvanced && showLog && (
        <div className="rounded-lg border border-[var(--glass-border)] divide-y divide-[var(--glass-border)] max-h-72 overflow-y-auto">
          {logs.length === 0 ? (
            <p className="p-3 text-xs text-[var(--text-muted)]">No notifications sent yet.</p>
          ) : (
            logs.map((l) => (
              <div key={l.id} className="p-3 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-[var(--text-primary)] truncate">{l.title}</p>
                  <p className="text-[11px] text-[var(--text-muted)] line-clamp-2">{l.body}</p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-[10px] text-[var(--text-muted)]">{new Date(l.createdAt).toLocaleString()}</p>
                  <p className="text-[10px] text-blue-500">{l.pushCount} device(s) · {l.category}</p>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};

export default NotificationSettingsPanel;
