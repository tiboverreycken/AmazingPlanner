import { normalize, overlaps, type Interval } from './intervals';
import { compareItems, solve, type FixedBlock, type Problem, type SchedItem } from './scheduler';
import { dayNumber, MINUTE } from './time';

// Monday 7 Dec 2026 is day 0
const at = (day: number, hm: string) => {
  const [h, m] = hm.split(':').map(Number);
  return new Date(2026, 11, 7 + day, h, m).getTime();
};
/** Working hours 08:30-23:00 for `days` days starting at day `from`. */
const work = (from = 0, days = 7, start = '08:30', end = '23:00'): Interval[] =>
  normalize(Array.from({ length: days }, (_, i) => ({ start: at(from + i, start), end: at(from + i, end) })));

let order = 0;
const item = (id: string, minutes: number, o: Partial<SchedItem> = {}): SchedItem => ({
  id,
  durationMs: minutes * MINUTE,
  rank: 3,
  allowed: work(),
  hardDeadline: null,
  softDeadline: null,
  order: order++,
  ...o,
});
const problem = (items: SchedItem[], fixed: FixedBlock[] = [], o: Partial<Problem> = {}): Problem => ({ slotMinutes: 15, bufferMinutes: 0, fixed, items, ...o });
const startOf = (s: ReturnType<typeof solve>, id: string) => s.placements.get(id)?.start;

describe('scheduler – basics', () => {
  it('places a single item at the earliest allowed time', () => {
    const s = solve(problem([item('a', 60)]));
    expect(s.placements.get('a')).toEqual({ start: at(0, '08:30'), end: at(0, '09:30'), late: false, softLate: false });
  });

  it('places items back to back in priority order', () => {
    const s = solve(problem([item('other', 60, { rank: 3 }), item('ui', 60, { rank: 0 }), item('imp', 60, { rank: 2 }), item('urg', 60, { rank: 1 })]));
    expect(startOf(s, 'ui')).toBe(at(0, '08:30'));
    expect(startOf(s, 'urg')).toBe(at(0, '09:30'));
    expect(startOf(s, 'imp')).toBe(at(0, '10:30'));
    expect(startOf(s, 'other')).toBe(at(0, '11:30'));
  });

  it('within the same priority the earlier deadline goes first', () => {
    const s = solve(problem([item('late', 60, { softDeadline: at(5, '12:00') }), item('soon', 60, { hardDeadline: at(2, '12:00') }), item('none', 60)]));
    expect(startOf(s, 'soon')).toBe(at(0, '08:30'));
    expect(startOf(s, 'late')).toBe(at(0, '09:30'));
    expect(startOf(s, 'none')).toBe(at(0, '10:30'));
  });

  it('avoids fixed blocks and fills gaps that are big enough', () => {
    const fixed = [{ start: at(0, '09:00'), end: at(0, '10:00') }, { start: at(0, '10:30'), end: at(0, '12:00') }];
    const s = solve(problem([item('long', 60), item('short', 30, { rank: 3 })], fixed));
    expect(startOf(s, 'long')).toBe(at(0, '12:00'));
    // short fits before the first block (08:30-09:00)
    expect(startOf(s, 'short')).toBe(at(0, '08:30'));
  });

  it('aligns starts to the slot grid after odd-ending blocks', () => {
    const s = solve(problem([item('a', 30)], [{ start: at(0, '08:30'), end: at(0, '09:07') }]));
    expect(startOf(s, 'a')).toBe(at(0, '09:15'));
  });

  it('respects a buffer between items and blocks', () => {
    const s = solve(problem([item('a', 60), item('b', 60)], [{ start: at(0, '08:30'), end: at(0, '09:00') }], { bufferMinutes: 10 }));
    expect(startOf(s, 'a')).toBe(at(0, '09:15')); // 09:00 + 10 min buffer -> next grid slot
    expect(startOf(s, 'b')).toBe(at(0, '10:30')); // 10:15 end + 10 -> 10:25 -> 10:30
  });

  it('never splits an item over the end of the working day', () => {
    const s = solve(problem([item('a', 120)], [], {}), );
    expect(startOf(s, 'a')).toBe(at(0, '08:30'));
    const late = solve(problem([item('b', 90, { allowed: normalize([{ start: at(0, '22:00'), end: at(0, '23:00') }, ...work(1, 1)]) })]));
    expect(startOf(late, 'b')).toBe(at(1, '08:30'));
  });

  it('reports items that cannot be placed anywhere', () => {
    const s = solve(problem([item('huge', 15 * 60)])); // 15h > 14.5h day
    expect(s.unplaced).toEqual(['huge']);
    expect(s.placements.has('huge')).toBe(false);
  });

  it('is deterministic', () => {
    const items = () => [item('a', 45, { rank: 2 }), item('b', 30, { rank: 2, order: 1 }), item('c', 90, { rank: 0, hardDeadline: at(1, '12:00') })];
    const one = solve(problem(items()));
    const two = solve(problem(items()));
    expect([...one.placements.entries()]).toEqual([...two.placements.entries()]);
  });

  it('honours exact (off-grid) starts for fixed-time windows', () => {
    const s = solve(problem([item('a', 45, { allowed: [{ start: at(0, '07:05'), end: at(0, '07:50') }], exactStarts: [at(0, '07:05')] })]));
    expect(startOf(s, 'a')).toBe(at(0, '07:05'));
  });
});

describe('scheduler – deadlines', () => {
  it('flags soft deadline misses but still places the item', () => {
    const s = solve(problem([item('a', 60, { softDeadline: at(0, '09:00') })]));
    expect(s.placements.get('a')).toMatchObject({ start: at(0, '08:30'), softLate: true, late: false });
  });

  it('lets a low-priority task with a hard deadline jump ahead only as much as needed', () => {
    // Day 0 has room for 3 hours only. Three important tasks (no deadline) and one
    // unimportant task that must be done by 11:30 on day 0.
    const allowed = normalize([{ start: at(0, '08:30'), end: at(0, '11:30') }, ...work(1, 3)]);
    const s = solve(problem([
      item('imp1', 60, { rank: 2, allowed }),
      item('imp2', 60, { rank: 2, allowed }),
      item('imp3', 60, { rank: 2, allowed }),
      item('due', 60, { rank: 3, allowed, hardDeadline: at(0, '11:30') }),
    ]));
    expect(s.late).toEqual([]);
    const due = s.placements.get('due')!;
    expect(due.end).toBeLessThanOrEqual(at(0, '11:30'));
    // the important ones still get the earliest remaining slots
    expect(startOf(s, 'imp1')).toBe(at(0, '08:30'));
    expect(startOf(s, 'imp2')).toBe(at(0, '09:30'));
    expect(due.start).toBe(at(0, '10:30'));
    expect(startOf(s, 'imp3')).toBe(at(1, '08:30'));
    expect(s.passes).toBeGreaterThan(1);
  });

  it('meets several competing hard deadlines (EDF-like)', () => {
    const allowed = normalize([{ start: at(0, '08:30'), end: at(0, '12:30') }, ...work(1, 3)]);
    const s = solve(problem([
      item('x', 60, { rank: 0, allowed }),
      item('d1', 60, { rank: 3, allowed, hardDeadline: at(0, '10:30') }),
      item('d2', 60, { rank: 3, allowed, hardDeadline: at(0, '11:30') }),
      item('d3', 60, { rank: 3, allowed, hardDeadline: at(0, '12:30') }),
    ]));
    expect(s.late).toEqual([]);
    for (const id of ['d1', 'd2', 'd3']) expect(s.placements.get(id)!.late).toBe(false);
    // the day is exactly full: x keeps the earliest slot and the deadlines are met back to back
    expect(startOf(s, 'x')).toBe(at(0, '08:30'));
    expect(startOf(s, 'd1')).toBe(at(0, '09:30'));
    expect(startOf(s, 'd2')).toBe(at(0, '10:30'));
    expect(startOf(s, 'd3')).toBe(at(0, '11:30'));
  });

  it('pushes the top priority item away when the deadlines need the whole window', () => {
    const allowed = normalize([{ start: at(0, '08:30'), end: at(0, '11:30') }, ...work(1, 3)]);
    const s = solve(problem([
      item('x', 60, { rank: 0, allowed }),
      item('d1', 60, { rank: 3, allowed, hardDeadline: at(0, '10:30') }),
      item('d2', 60, { rank: 3, allowed, hardDeadline: at(0, '11:30') }),
      item('d3', 60, { rank: 3, allowed, hardDeadline: at(0, '11:30') }),
    ]));
    expect(s.late).toEqual([]);
    expect(startOf(s, 'x')).toBe(at(1, '08:30'));
  });

  it('places an impossible deadline at the earliest slot and flags it late', () => {
    const s = solve(problem([item('a', 60, { hardDeadline: at(0, '08:00') })]));
    expect(s.placements.get('a')).toMatchObject({ start: at(0, '08:30'), late: true });
    expect(s.late).toEqual(['a']);
  });

  it('does not move items without deadlines later than necessary', () => {
    const s = solve(problem([item('a', 60, { rank: 0 }), item('b', 60, { rank: 3, hardDeadline: at(3, '12:00') })]));
    expect(startOf(s, 'a')).toBe(at(0, '08:30'));
    expect(startOf(s, 'b')).toBe(at(0, '09:30'));
  });
});

describe('scheduler – making everything fit', () => {
  it('a window-bound session gets room even when higher priority work wanted that time', () => {
    const lunchWindow = [{ start: at(0, '12:00'), end: at(0, '13:00') }];
    const s = solve(problem([
      item('important', 60, { rank: 2, allowed: normalize([{ start: at(0, '12:00'), end: at(0, '23:00') }]) }),
      item('lunch', 45, { rank: 3, allowed: lunchWindow }),
    ]));
    expect(s.unplaced).toEqual([]);
    expect(startOf(s, 'lunch')).toBe(at(0, '12:00'));
    expect(startOf(s, 'important')).toBe(at(0, '12:45'));
  });

  it('priority still wins when both cannot fit', () => {
    const w = [{ start: at(0, '12:00'), end: at(0, '13:00') }];
    const s = solve(problem([item('high', 60, { rank: 0, allowed: w }), item('low', 45, { rank: 3, allowed: w })]));
    expect(startOf(s, 'high')).toBe(at(0, '12:00'));
    expect(s.unplaced).toEqual(['low']);
  });

  it('only yields as much as needed', () => {
    const s = solve(problem([
      item('a', 60, { rank: 0 }),
      item('b', 60, { rank: 1 }),
      item('w', 30, { rank: 3, allowed: [{ start: at(0, '09:00'), end: at(0, '10:00') }] }),
    ]));
    expect(startOf(s, 'a')).toBe(at(0, '08:30'));
    expect(s.unplaced).toEqual([]);
    const w = s.placements.get('w')!;
    expect(w.start).toBeGreaterThanOrEqual(at(0, '09:00'));
    expect(w.end).toBeLessThanOrEqual(at(0, '10:00'));
  });
});

describe('scheduler – routine spacing', () => {
  const group = { key: 'run', minDayGap: 2 }; // at least one rest day

  it('keeps sessions of a series apart', () => {
    const s = solve(problem([
      item('r0', 45, { group, order: 0 }),
      item('r1', 45, { group, order: 1 }),
    ]));
    expect(dayNumber(startOf(s, 'r1')!) - dayNumber(startOf(s, 'r0')!)).toBe(2);
    expect(startOf(s, 'r0')).toBe(at(0, '08:30'));
    expect(startOf(s, 'r1')).toBe(at(2, '08:30'));
  });

  it('counts fixed sessions of the series', () => {
    const s = solve(problem([item('r1', 45, { group })], [{ start: at(1, '18:00'), end: at(1, '18:45'), group: 'run' }]));
    expect(startOf(s, 'r1')).toBe(at(3, '08:30'));
  });

  it('gap 1 = different days, gap 0 = no constraint', () => {
    const a = solve(problem([item('a0', 30, { group: { key: 'g', minDayGap: 1 } }), item('a1', 30, { group: { key: 'g', minDayGap: 1 } })]));
    expect(dayNumber(startOf(a, 'a1')!) - dayNumber(startOf(a, 'a0')!)).toBe(1);
    const b = solve(problem([item('b0', 30, { group: { key: 'h', minDayGap: 0 } }), item('b1', 30, { group: { key: 'h', minDayGap: 0 } })]));
    expect(startOf(b, 'b1')).toBe(at(0, '09:00'));
  });

  it('a session that cannot respect the gap inside its domain is unplaced', () => {
    const s = solve(problem([
      item('r0', 45, { group, allowed: work(0, 2) }),
      item('r1', 45, { group, allowed: work(0, 2) }),
    ]));
    expect(s.unplaced).toEqual(['r1']);
  });
});

describe('scheduler – ordering', () => {
  it('compareItems: rank, then deadline, then earliest allowed, then order, then id', () => {
    const a = item('a', 30, { rank: 1 });
    const b = item('b', 30, { rank: 0 });
    expect(compareItems(a, b)).toBeGreaterThan(0);
    const c = item('c', 30, { rank: 1, orderDeadline: at(3, '00:00') });
    expect(compareItems(c, a)).toBeLessThan(0);
    const d = item('d', 30, { rank: 1, order: 1, allowed: work(1) });
    const e = item('e', 30, { rank: 1, order: 2, allowed: work(0) });
    expect(compareItems(e, d)).toBeLessThan(0);
  });
});

describe('scheduler – invariants on random problems', () => {
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];

  for (let run = 0; run < 60; run++) {
    it(`random problem #${run}`, () => {
      const fixed: FixedBlock[] = Array.from({ length: Math.floor(rnd() * 8) }, () => {
        const d = Math.floor(rnd() * 5);
        const h = 8 + Math.floor(rnd() * 13);
        const start = at(d, `${h}:${pick(['00', '15', '30', '45'])}`);
        return { start, end: start + pick([30, 60, 90, 120]) * MINUTE };
      });
      const items: SchedItem[] = Array.from({ length: 4 + Math.floor(rnd() * 14) }, (_, i) => {
        const hasDeadline = rnd() < 0.4;
        const grp = rnd() < 0.3 ? { key: 'g', minDayGap: pick([1, 2]) } : undefined;
        return item(`i${i}`, pick([15, 30, 45, 60, 90, 120, 180]), {
          rank: Math.floor(rnd() * 4),
          allowed: work(Math.floor(rnd() * 2), 5 + Math.floor(rnd() * 3)),
          hardDeadline: hasDeadline ? at(Math.floor(rnd() * 5), '18:00') : null,
          softDeadline: rnd() < 0.3 ? at(Math.floor(rnd() * 5), '12:00') : null,
          group: grp,
        });
      });
      const s = solve(problem(items, fixed, { bufferMinutes: pick([0, 0, 5]) }));
      const placed = [...s.placements.entries()];

      // every item is either placed or reported unplaced
      expect(placed.length + s.unplaced.length).toBe(items.length);
      for (const [id, p] of placed) {
        const it = items.find((x) => x.id === id)!;
        // correct length, inside allowed windows
        expect(p.end - p.start).toBe(it.durationMs);
        expect(it.allowed.some((w) => p.start >= w.start && p.end <= w.end)).toBe(true);
        // no overlap with fixed blocks
        for (const f of fixed) expect(overlaps(p, f)).toBe(false);
        // late flags are truthful
        expect(p.late).toBe(it.hardDeadline != null && p.end > it.hardDeadline);
        // aligned to 15 minutes
        expect((p.start / MINUTE) % 15).toBe(0);
      }
      // no overlaps between items
      for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) expect(overlaps(placed[i][1], placed[j][1])).toBe(false);
      // spacing inside the group
      const g = placed.filter(([id]) => items.find((x) => x.id === id)!.group).map(([id, p]) => ({ day: dayNumber(p.start), gap: items.find((x) => x.id === id)!.group!.minDayGap }));
      for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) {
        expect(Math.abs(g[i].day - g[j].day)).toBeGreaterThanOrEqual(Math.min(g[i].gap, g[j].gap));
      }
    });
  }
});
