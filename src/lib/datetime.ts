const oneDayMs = 24 * 60 * 60 * 1000;

function formatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}

function localParts(format: Intl.DateTimeFormat, instant: Date) {
  const parts = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, value]));
  return {
    date: `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const instant = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === value;
}

export function todayInTimeZone(timeZone: string, now: Date = new Date()): string {
  return localParts(formatter(timeZone), now).date;
}

export function toLocalDateTime(instant: string, timeZone: string): { date: string; time: string } {
  return localParts(formatter(timeZone), new Date(instant));
}

export function toApiInstant(date: string, time: string, timeZone: string): string | null {
  if (!isCalendarDate(date)) return null;
  if (time === '24:00') {
    const nextDay = new Date(Date.parse(`${date}T00:00:00Z`) + oneDayMs).toISOString().slice(0, 10);
    return toApiInstant(nextDay, '00:00', timeZone);
  }
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;

  const desired = Date.parse(`${date}T${time}:00Z`);
  const format = formatter(timeZone);
  const candidates = [desired - oneDayMs, desired, desired + oneDayMs]
    .map((sample) => {
      const local = localParts(format, new Date(sample));
      const offset = Date.parse(`${local.date}T${local.time}:00Z`) - sample;
      return desired - offset;
    })
    .filter((candidate) => {
      if (!Number.isFinite(candidate)) return false;
      const local = localParts(format, new Date(candidate));
      return local.date === date && local.time === time;
    });

  // A repeated time during the autumn change maps to its earlier occurrence.
  const earliest = Math.min(...candidates);
  if (!Number.isFinite(earliest)) return null;
  const utc = new Date(earliest).toISOString();
  return isCalendarDate(utc.slice(0, 10)) ? utc : null;
}
