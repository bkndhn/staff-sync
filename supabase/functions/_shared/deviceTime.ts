/**
 * Time strings arriving from third-party attendance machines.
 *
 * Some machines send a local wall-clock time WITH an offset
 * ("2026-12-16T09:00:00+05:30") while the panel actually meant 09:00 at the site.
 * Treating it as UTC made every punch land 5½ hours early. Keep the wall-clock part.
 */
export function wallClock(value: string, timeZone: string): { date: string; minutes: number } | null {
  const match = String(value || '').match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/,
  );
  if (match) {
    const [, y, m, d, hh, mm, ss] = match;
    const hours = Number(hh);
    const minutes = Number(mm);
    const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
    if (hours > 23 || minutes > 59 || Number(ss || 0) > 59 ||
        date.getUTCFullYear() !== Number(y) || date.getUTCMonth() + 1 !== Number(m) || date.getUTCDate() !== Number(d)) return null;
    return { date: `${y}-${m}-${d}`, minutes: hours * 60 + minutes };
  }
  // No time part at all — interpret in the company timezone.
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(parsed);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

/** ZK iClock "State" codes → in/out. Unknown codes stay undefined, never guessed. */
export function iclockDirection(state: string | undefined | null): 'in' | 'out' | undefined {
  switch (String(state ?? '').trim()) {
    case '0':
    case 'I':
    case 'i':
      return 'in';
    case '1':
    case 'O':
    case 'o':
      return 'out';
    default:
      return undefined;
  }
}
