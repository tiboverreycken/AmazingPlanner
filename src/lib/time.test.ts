import {
  addDays, atMinutes, ceilTo, dateKey, dayNumber, floorTo, formatDateTime, formatDuration, formatHM, fromDayNumber,
  humanDateTime, parseDateKey, parseDuration, parseHM, parseLocalDateTime, startOfDay, startOfMonth, startOfWeek, toRfc3339,
} from './time';

describe('timezone of the test-suite', () => {
  it('runs in Europe/Luxembourg (CET/CEST)', () => {
    expect(new Date(2026, 0, 15).getTimezoneOffset()).toBe(-60);
    expect(new Date(2026, 6, 15).getTimezoneOffset()).toBe(-120);
  });
});

describe('parseHM / formatHM', () => {
  it.each([
    ['8:30', 510], ['08:30', 510], ['0:00', 0], ['23:59', 1439], ['24:00', 1440], ['7', 420], ['7am', 420],
    ['12am', 0], ['12pm', 720], ['7:30pm', 1170], ['7.30', 450], ['7h30', 450], [' 9:05 ', 545],
  ])('%s -> %i', (s, v) => expect(parseHM(s)).toBe(v));

  it.each(['', 'abc', '25:00', '24:01', '7:60', '13pm', '0am', '7:5'])('rejects %s', (s) => expect(parseHM(s)).toBeNull());

  it('formats', () => {
    expect(formatHM(510)).toBe('08:30');
    expect(formatHM(0)).toBe('00:00');
    expect(formatHM(1380)).toBe('23:00');
  });
});

describe('parseDuration / formatDuration', () => {
  it.each([
    ['90', 90], ['90m', 90], ['90 min', 90], ['45 minutes', 45], ['1h', 60], ['2 hours', 120], ['1h30', 90],
    ['1h 30m', 90], ['1.5h', 90], ['1,5h', 90], ['1:30', 90], ['0:45', 45],
  ])('%s -> %i', (s, v) => expect(parseDuration(s)).toBe(v));

  it.each(['', 'x', '0', '-5', '1h-30', 'h'])('rejects %s', (s) => expect(parseDuration(s)).toBeNull());

  it('accepts numbers', () => {
    expect(parseDuration(30)).toBe(30);
    expect(parseDuration(0)).toBeNull();
  });

  it('formats', () => {
    expect(formatDuration(90)).toBe('1h 30m');
    expect(formatDuration(60)).toBe('1h');
    expect(formatDuration(15)).toBe('15m');
  });
});

describe('dates', () => {
  it('parses local date/times', () => {
    expect(parseLocalDateTime('2026-12-05 17:00')).toEqual(new Date(2026, 11, 5, 17, 0));
    expect(parseLocalDateTime('2026-12-05T17:00')).toEqual(new Date(2026, 11, 5, 17, 0));
    expect(parseLocalDateTime('2026-12-05T17:00:00')).toEqual(new Date(2026, 11, 5, 17, 0));
    expect(parseLocalDateTime('2026-12-05')).toEqual(new Date(2026, 11, 5));
    expect(parseLocalDateTime('2026-12-05', { dateOnlyMinutes: 23 * 60 + 59 })).toEqual(new Date(2026, 11, 5, 23, 59));
    expect(parseLocalDateTime('2026-2-5 9:00')).toEqual(new Date(2026, 1, 5, 9, 0));
  });

  it('understands today / tomorrow', () => {
    const now = new Date(2026, 11, 1, 10, 0);
    expect(parseLocalDateTime('today 17:00', { now })).toEqual(new Date(2026, 11, 1, 17, 0));
    expect(parseLocalDateTime('tomorrow', { now, dateOnlyMinutes: 60 })).toEqual(new Date(2026, 11, 2, 1, 0));
  });

  it.each(['', 'none', '2026-13-01', '2026-02-30', '05.12.2026', '2026-12-05 25:00'])('rejects %s', (s) => {
    expect(parseLocalDateTime(s)).toBeNull();
  });

  it('dateKey / parseDateKey round trip', () => {
    const d = new Date(2026, 0, 9);
    expect(dateKey(d)).toBe('2026-01-09');
    expect(parseDateKey('2026-01-09')).toEqual(d);
    expect(parseDateKey('2026-02-29')).toBeNull();
  });

  it('formats date times', () => {
    expect(formatDateTime(new Date(2026, 11, 5, 7, 5))).toBe('2026-12-05 07:05');
  });

  it('toRfc3339 includes the local offset', () => {
    expect(toRfc3339(new Date(2026, 11, 1, 8, 30))).toBe('2026-12-01T08:30:00+01:00');
    expect(toRfc3339(new Date(2026, 6, 1, 8, 30))).toBe('2026-07-01T08:30:00+02:00');
  });
});

describe('DST safety', () => {
  // Europe: clocks go forward on 2026-03-29 and back on 2026-10-25
  it('addDays keeps the wall-clock time across DST', () => {
    const before = new Date(2026, 2, 28, 9, 0);
    const after = addDays(before, 1);
    expect(after.getHours()).toBe(9);
    expect(after.getTime() - before.getTime()).toBe(23 * 3600_000);
    const autumn = addDays(new Date(2026, 9, 24, 9, 0), 1);
    expect(autumn.getHours()).toBe(9);
  });

  it('atMinutes builds wall-clock times on DST days', () => {
    expect(atMinutes(new Date(2026, 2, 29), 510).getHours()).toBe(8);
    expect(atMinutes(new Date(2026, 9, 25), 1380)).toEqual(new Date(2026, 9, 25, 23, 0));
  });

  it('dayNumber is consecutive across DST', () => {
    const a = dayNumber(new Date(2026, 2, 28, 23, 30));
    const b = dayNumber(new Date(2026, 2, 29, 0, 30));
    const c = dayNumber(new Date(2026, 2, 30, 0, 30));
    expect(b - a).toBe(1);
    expect(c - b).toBe(1);
    expect(fromDayNumber(b)).toEqual(new Date(2026, 2, 29));
  });

  it('ceil/floor to the slot grid in local time', () => {
    expect(ceilTo(new Date(2026, 11, 1, 10, 7).getTime(), 15)).toBe(new Date(2026, 11, 1, 10, 15).getTime());
    expect(ceilTo(new Date(2026, 11, 1, 10, 15).getTime(), 15)).toBe(new Date(2026, 11, 1, 10, 15).getTime());
    expect(floorTo(new Date(2026, 11, 1, 10, 14).getTime(), 15)).toBe(new Date(2026, 11, 1, 10, 0).getTime());
    expect(ceilTo(new Date(2026, 6, 1, 10, 1).getTime(), 60)).toBe(new Date(2026, 6, 1, 11, 0).getTime());
  });
});

describe('week / month helpers', () => {
  it('startOfWeek with Monday and Sunday weeks', () => {
    const tue = new Date(2026, 11, 1, 15, 0);
    expect(startOfWeek(tue, 1)).toEqual(new Date(2026, 10, 30));
    expect(startOfWeek(tue, 0)).toEqual(new Date(2026, 10, 29));
    expect(startOfWeek(new Date(2026, 10, 29), 1)).toEqual(new Date(2026, 10, 23));
  });
  it('startOfMonth / startOfDay', () => {
    expect(startOfMonth(new Date(2026, 11, 31, 10))).toEqual(new Date(2026, 11, 1));
    expect(startOfDay(new Date(2026, 11, 31, 10))).toEqual(new Date(2026, 11, 31));
  });
  it('humanDateTime', () => {
    const now = new Date(2026, 11, 1, 10);
    expect(humanDateTime(new Date(2026, 11, 1, 14, 0), now)).toBe('Today 14:00');
    expect(humanDateTime(new Date(2026, 11, 2, 9, 5), now)).toBe('Tomorrow 09:05');
    expect(humanDateTime(new Date(2026, 11, 4, 9, 0), now)).toBe('Fri 4 Dec 09:00');
  });
});
