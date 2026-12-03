import { defaultRoutineMeta } from './metadata';
import {
  base32hexDecode, base32hexEncode, describeRoutine, expandRoutine, isStructuralChange, isValidEventId, occurrenceId,
  parseOccurrenceId, randomId,
} from './routines';
import type { RoutineMeta } from './types';

const NOW = new Date(2026, 11, 1, 10, 0); // Tuesday
const routine = (o: Partial<RoutineMeta> = {}): RoutineMeta => ({ ...defaultRoutineMeta(new Date(2026, 11, 1), 45), ...o });
const opts = (o: Partial<Parameters<typeof expandRoutine>[1]> = {}) => ({
  seriesId: 'abc123', gen: 0, now: NOW, horizonEnd: new Date(2027, 0, 5), weekStartsOn: 1, ...o,
});

describe('ids', () => {
  it('base32hex round trip', () => {
    for (const s of ['', 'a', 'hello world', 'o|abc|1|W20261130|0', 'ünïcødé']) {
      expect(base32hexDecode(base32hexEncode(s))).toBe(s);
    }
    expect(base32hexDecode('xyz!')).toBeNull();
  });

  it('occurrence ids are valid Google event ids and decodable', () => {
    const k = { seriesId: 'q3v0abc', gen: 2, periodKey: 'W20261130', index: 1 };
    const id = occurrenceId(k);
    expect(isValidEventId(id)).toBe(true);
    expect(parseOccurrenceId(id)).toEqual(k);
    expect(parseOccurrenceId(randomId())).toBeNull();
  });

  it('random ids are valid and unique', () => {
    const ids = new Set(Array.from({ length: 500 }, () => randomId()));
    expect(ids.size).toBe(500);
    for (const id of ids) expect(isValidEventId(id)).toBe(true);
  });
});

describe('expandRoutine', () => {
  it('weekly 2x: one demand pair per week inside the horizon', () => {
    const d = expandRoutine(routine({ repeat: 'weekly', timesPerPeriod: 2 }), opts());
    // weeks starting Nov 30, Dec 7, 14, 21, 28 and Jan 4 (starts before horizon end Jan 5)
    expect(d.map((x) => x.periodKey)).toEqual(
      ['W20261130', 'W20261130', 'W20261207', 'W20261207', 'W20261214', 'W20261214', 'W20261221', 'W20261221', 'W20261228', 'W20261228', 'W20270104', 'W20270104'],
    );
    expect(d[0].index).toBe(0);
    expect(d[1].index).toBe(1);
    // first week is clipped to the routine start (Dec 1)
    expect(d[0].domainStart).toEqual(new Date(2026, 11, 1));
    expect(d[0].domainEnd).toEqual(new Date(2026, 11, 7));
    expect(d[2].domainStart).toEqual(new Date(2026, 11, 7));
    expect(d.every((x) => !x.locked && x.fixedDay === null)).toBe(true);
    expect(new Set(d.map((x) => x.id)).size).toBe(d.length);
  });

  it('weekly with as many days as sessions -> each session on its own fixed day', () => {
    const d = expandRoutine(routine({ timesPerPeriod: 2, days: [4, 1] }), opts({ horizonEnd: new Date(2026, 11, 14) }));
    // Monday Nov 30 is before the routine starts -> skipped; Thu Dec 3, then Mon Dec 7 + Thu Dec 10
    expect(d.map((x) => [x.fixedDay && x.fixedDay.getDate(), x.index])).toEqual([[3, 1], [7, 0], [10, 1]]);
    expect(d.every((x) => !x.locked)).toBe(true);
  });

  it('fixed day + fixed time -> locked', () => {
    const d = expandRoutine(routine({ timesPerPeriod: 1, days: [3], fixedTimes: [1080] }), opts({ horizonEnd: new Date(2026, 11, 14) }));
    expect(d).toHaveLength(2);
    expect(d.every((x) => x.locked && x.fixedTime === 1080)).toBe(true);
    expect(d[0].fixedDay).toEqual(new Date(2026, 11, 2));
  });

  it('weekly with more allowed days than sessions -> flexible within those days', () => {
    const d = expandRoutine(routine({ timesPerPeriod: 2, days: [1, 3, 5] }), opts({ horizonEnd: new Date(2026, 11, 7) }));
    expect(d).toHaveLength(2);
    expect(d[0].allowedDays).toEqual([1, 3, 5]);
    expect(d[0].fixedDay).toBeNull();
  });

  it('daily: one period per day, filtered by weekdays, fixed times per index', () => {
    const d = expandRoutine(routine({ repeat: 'daily', timesPerPeriod: 2, fixedTimes: [480, 1200], days: [1, 2, 3, 4, 5] }), opts({ horizonEnd: new Date(2026, 11, 8) }));
    // Tue..Fri, Mon Dec 7 (weekend skipped) x 2
    expect(d.map((x) => x.fixedDay!.getDate())).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 7, 7]);
    expect(d.map((x) => x.fixedTime)).toEqual([480, 1200, 480, 1200, 480, 1200, 480, 1200, 480, 1200]);
    expect(d.every((x) => x.locked)).toBe(true);
  });

  it('daily without fixed time is flexible on its day', () => {
    const d = expandRoutine(routine({ repeat: 'daily', window: { start: 420, end: 540 } }), opts({ horizonEnd: new Date(2026, 11, 3) }));
    expect(d).toHaveLength(2);
    expect(d[0].locked).toBe(false);
    expect(d[0].window).toEqual({ start: 420, end: 540 });
  });

  it('monthly', () => {
    const d = expandRoutine(routine({ repeat: 'monthly', timesPerPeriod: 3 }), opts({ horizonEnd: new Date(2027, 1, 1) }));
    expect(d.map((x) => x.periodKey)).toEqual(['M202612', 'M202612', 'M202612', 'M202701', 'M202701', 'M202701']);
    expect(d[0].domainEnd).toEqual(new Date(2027, 0, 1));
  });

  it('interval: blocks of N days anchored at the start date', () => {
    const r = routine({ repeat: 'interval', intervalDays: 3, from: new Date(2026, 10, 27) });
    const d = expandRoutine(r, opts({ horizonEnd: new Date(2026, 11, 10) }));
    // blocks: Nov27-29 (past), Nov30-Dec2, Dec3-5, Dec6-8, Dec9-11
    expect(d.map((x) => x.periodKey)).toEqual(['I20261130', 'I20261203', 'I20261206', 'I20261209']);
    expect(d[0].domainEnd).toEqual(new Date(2026, 11, 3));
  });

  it('respects until (inclusive) and from in the future', () => {
    const d = expandRoutine(routine({ from: new Date(2026, 11, 10), until: new Date(2026, 11, 16) }), opts());
    expect(d.map((x) => x.periodKey)).toEqual(['W20261207', 'W20261214']);
    expect(d[0].domainStart).toEqual(new Date(2026, 11, 10));
    expect(d[1].domainEnd).toEqual(new Date(2026, 11, 17));
  });

  it('paused routines generate nothing', () => {
    expect(expandRoutine(routine({ paused: true }), opts())).toEqual([]);
  });

  it('Sunday-based weeks', () => {
    const d = expandRoutine(routine(), opts({ weekStartsOn: 0, horizonEnd: new Date(2026, 11, 7) }));
    expect(d.map((x) => x.periodKey)).toEqual(['W20261129', 'W20261206']);
  });

  it('ids depend on generation', () => {
    const a = expandRoutine(routine(), opts({ gen: 0 }));
    const b = expandRoutine(routine(), opts({ gen: 1 }));
    expect(a[0].id).not.toBe(b[0].id);
    expect(expandRoutine(routine(), opts({ gen: 0 }))[0].id).toBe(a[0].id);
  });
});

describe('routine helpers', () => {
  it('structural vs cosmetic changes', () => {
    const a = routine();
    expect(isStructuralChange(a, { ...a, durationMin: 90, labels: ['x'], window: { start: 1, end: 100 }, minRestDays: 2 })).toBe(false);
    expect(isStructuralChange(a, { ...a, timesPerPeriod: 3 })).toBe(true);
    expect(isStructuralChange(a, { ...a, days: [1] })).toBe(true);
    expect(isStructuralChange(a, { ...a, fixedTimes: [600] })).toBe(true);
    expect(isStructuralChange(a, { ...a, paused: true })).toBe(true);
    expect(isStructuralChange(a, { ...a, from: new Date(2026, 11, 2) })).toBe(true);
  });

  it('describes routines', () => {
    expect(describeRoutine(routine({ timesPerPeriod: 2, days: [1, 3, 5], window: { start: 390, end: 540 }, minRestDays: 1 }))).toBe(
      '2× per week · Mon, Wed, Fri · 06:30–09:00 · ≥1 rest day',
    );
    expect(describeRoutine(routine({ repeat: 'daily', fixedTimes: [420] }))).toBe('1× per day · at 07:00');
    expect(describeRoutine(routine({ repeat: 'interval', intervalDays: 3 }))).toBe('1× every 3 days');
  });
});
