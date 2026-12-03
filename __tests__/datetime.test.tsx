import { isCalendarDate, toApiInstant, todayInTimeZone, toLocalDateTime } from '../src/lib/datetime';

it('validates actual calendar dates', () => {
  expect(isCalendarDate('2028-02-29')).toBe(true);
  expect(isCalendarDate('2026-02-29')).toBe(false);
  expect(isCalendarDate('2026-2-01')).toBe(false);
  expect(isCalendarDate('0000-01-01')).toBe(false);
});

it('takes the current calendar date in the account timezone', () => {
  const instant = new Date('2026-12-03T10:30:00Z');
  expect(todayInTimeZone('Pacific/Kiritimati', instant)).toBe('2026-12-04');
  expect(todayInTimeZone('Pacific/Honolulu', new Date('2026-12-03T02:30:00Z'))).toBe('2026-12-02');
});

it('round trips a local deadline and represents the end of day as the next midnight', () => {
  const instant = toApiInstant('2026-12-03', '09:30', 'Europe/Berlin');
  expect(instant).toBe('2026-12-03T08:30:00.000Z');
  expect(toLocalDateTime(instant!, 'Europe/Berlin')).toEqual({ date: '2026-12-03', time: '09:30' });
  expect(toApiInstant('2026-12-03', '24:00', 'Europe/Berlin')).toBe('2026-12-03T23:00:00.000Z');
  expect(toApiInstant('2026-12-03', '24:01', 'Europe/Berlin')).toBeNull();
  expect(toApiInstant('9999-12-31', '23:59', 'UTC')).toBe('9999-12-31T23:59:00.000Z');
});

it('rejects a missing spring hour and resolves a repeated fall hour to its earlier instant', () => {
  expect(toApiInstant('2026-03-29', '02:30', 'Europe/Berlin')).toBeNull();
  expect(toApiInstant('2026-10-25', '02:30', 'Europe/Berlin')).toBe('2026-10-25T00:30:00.000Z');
});
