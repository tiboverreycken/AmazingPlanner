import { normalize, type Interval } from './intervals';
import {
  defaultRoutineMeta, defaultTaskMeta, formatCommute, metaFromJson, parseCommute, parseDescription, readRoutineMeta,
  readTaskMeta, routineBlockLines, routineSchedulingKey, serializeTask, snapshot, taskSchedulingKey,
} from './metadata';
import type { Model, Task } from './model';
import { buildModel, emptyModel } from './model';
import { computePlan, taskEventBody } from './planner';
import { solve, type SchedItem } from './scheduler';
import { defaultSettings } from './settings';
import { MINUTE } from './time';
import type { RoutineMeta, TaskMeta } from './types';

describe('commute margin – metadata', () => {
  it.each([
    ['30m', { before: 30, after: 30 }],
    ['1h', { before: 60, after: 60 }],
    ['30m before, 15m after', { before: 30, after: 15 }],
    ['after 10m, before 20m', { before: 20, after: 10 }],
    ['before: 1h 15m / after: 45m', { before: 75, after: 45 }],
    ['30m, 15m', { before: 30, after: 15 }],
    ['20m before', { before: 20, after: 0 }],
    ['15m back', { before: 0, after: 15 }],
    ['25m each way', { before: 25, after: 25 }],
    ['0m before, 30m after', { before: 0, after: 30 }],
    ['none', { before: 0, after: 0 }],
    ['0', { before: 0, after: 0 }],
  ])('reads "%s"', (input, expected) => {
    expect(parseCommute(input)).toEqual(expected);
  });

  it('rejects nonsense', () => {
    expect(parseCommute('a while')).toBeUndefined();
    expect(parseCommute('10m, 20m, 30m')).toBeUndefined();
    expect(parseCommute('13h')).toBeUndefined();
  });

  it('formats both directions explicitly', () => {
    expect(formatCommute(30, 30)).toBe('30m before, 30m after');
    expect(formatCommute(0, 15)).toBe('0m before, 15m after');
    expect(formatCommute(0, 0)).toBe('none');
  });

  it('writes the line only when a commute is set, and reads it back', () => {
    expect(serializeTask('', defaultTaskMeta(60))).not.toContain('Commute');
    const meta: TaskMeta = { ...defaultTaskMeta(60), commuteBeforeMin: 30, commuteAfterMin: 20 };
    const text = serializeTask('', meta);
    expect(text).toContain('Commute margin: 30m before, 20m after');
    const back = readTaskMeta(parseDescription(text).fields, defaultTaskMeta(60));
    expect(back.warnings).toEqual([]);
    expect(back.meta).toEqual(meta);
  });

  it('removing the line in Google Calendar clears the commute; a bad value keeps the old one with a warning', () => {
    const meta: TaskMeta = { ...defaultTaskMeta(60), commuteBeforeMin: 30, commuteAfterMin: 30 };
    const without = serializeTask('', meta).replace(/^Commute margin:.*\n/m, '');
    expect(readTaskMeta(parseDescription(without).fields, meta).meta.commuteBeforeMin).toBe(0);
    const bad = serializeTask('', meta).replace('30m before, 30m after', 'ages');
    const r = readTaskMeta(parseDescription(bad).fields, meta);
    expect(r.meta.commuteBeforeMin).toBe(30);
    expect(r.warnings[0]).toMatch(/Commute margin/);
  });

  it('accepts separate "Commute before / after" lines', () => {
    const r = readTaskMeta({ commutebefore: '40m', commuteafter: 'none' }, defaultTaskMeta(60));
    expect([r.meta.commuteBeforeMin, r.meta.commuteAfterMin]).toEqual([40, 0]);
  });

  it('routines carry the commute too', () => {
    const m: RoutineMeta = { ...defaultRoutineMeta(new Date(2026, 11, 1), 60), commuteBeforeMin: 30, commuteAfterMin: 30 };
    const lines = routineBlockLines(m).join('\n');
    expect(lines).toContain('Commute margin: 30m before, 30m after');
    expect(readRoutineMeta(parseDescription(lines).fields, defaultRoutineMeta(new Date(2026, 11, 1), 60)).meta).toEqual(m);
  });

  it('snapshots without the fields (older events) read as no commute and keep their scheduling keys', () => {
    const t = defaultTaskMeta(45);
    expect(snapshot(t)).not.toContain('commute');
    const back = metaFromJson<TaskMeta>(snapshot(t), 'task')!;
    expect([back.commuteBeforeMin, back.commuteAfterMin]).toEqual([0, 0]);
    expect(taskSchedulingKey(back)).toBe(JSON.stringify([45, null, null, null, false, false, []]));
    expect(taskSchedulingKey({ ...back, commuteAfterMin: 15 })).not.toBe(taskSchedulingKey(back));

    const r = defaultRoutineMeta(new Date(2026, 11, 1), 60);
    const old = JSON.parse(snapshot(r)!);
    delete old.commuteBeforeMin;
    delete old.commuteAfterMin;
    const rb = metaFromJson<RoutineMeta>(JSON.stringify(old), 'routine')!;
    expect(routineSchedulingKey(rb)).toBe(routineSchedulingKey(r));
    expect(routineSchedulingKey({ ...rb, commuteBeforeMin: 10 })).not.toBe(routineSchedulingKey(r));
  });
});

// Monday 7 Dec 2026 is day 0
const at = (day: number, hm: string) => {
  const [h, m] = hm.split(':').map(Number);
  return new Date(2026, 11, 7 + day, h, m).getTime();
};
const work = (): Interval[] => normalize(Array.from({ length: 7 }, (_, i) => ({ start: at(i, '08:30'), end: at(i, '23:00') })));
const item = (id: string, minutes: number, o: Partial<SchedItem> = {}): SchedItem => ({
  id, durationMs: minutes * MINUTE, rank: 3, allowed: work(), hardDeadline: null, softDeadline: null, order: 0, ...o,
});

describe('commute margin – scheduler', () => {
  it('keeps the commute before an item free of busy time', () => {
    const s = solve({ slotMinutes: 15, bufferMinutes: 0, fixed: [{ start: at(0, '08:30'), end: at(0, '10:00') }], items: [item('lesson', 60, { marginBeforeMs: 30 * MINUTE })] });
    expect(s.placements.get('lesson')!.start).toBe(at(0, '10:30'));
  });

  it('two items with commutes do not share travel time', () => {
    const s = solve({
      slotMinutes: 15,
      bufferMinutes: 0,
      fixed: [],
      items: [
        item('a', 60, { order: 1, marginBeforeMs: 15 * MINUTE, marginAfterMs: 30 * MINUTE }),
        item('b', 60, { order: 2, marginBeforeMs: 30 * MINUTE }),
      ],
    });
    // The commute may start outside `allowed`; the item itself not.
    expect(s.placements.get('a')).toMatchObject({ start: at(0, '08:30'), end: at(0, '09:30') });
    // a's way back 09:30-10:00, then b's way there 10:00-10:30
    expect(s.placements.get('b')!.start).toBe(at(0, '10:30'));
  });

  it('an item fits in a gap only when its commute fits too', () => {
    const fixed = [
      { start: at(0, '08:30'), end: at(0, '12:00') },
      { start: at(0, '13:30'), end: at(0, '23:00') },
    ];
    const tight = solve({ slotMinutes: 15, bufferMinutes: 0, fixed, items: [item('x', 60, { marginBeforeMs: 30 * MINUTE, marginAfterMs: 30 * MINUTE })] });
    expect(tight.placements.get('x')!.start).toBe(at(1, '08:30'));
    const fits = solve({ slotMinutes: 15, bufferMinutes: 0, fixed, items: [item('x', 60, { marginBeforeMs: 15 * MINUTE, marginAfterMs: 15 * MINUTE })] });
    expect(fits.placements.get('x')!.start).toBe(at(0, '12:15'));
  });

  it('respects the buffer between commutes and other items', () => {
    const s = solve({ slotMinutes: 15, bufferMinutes: 15, fixed: [{ start: at(0, '08:30'), end: at(0, '10:00') }], items: [item('x', 30, { marginBeforeMs: 30 * MINUTE })] });
    expect(s.placements.get('x')!.start).toBe(at(0, '10:45'));
  });
});

describe('commute margin – planner', () => {
  const NOW = new Date(2026, 11, 1, 10, 0);
  const ctx = () => ({ settings: defaultSettings(), now: NOW, extraBusy: [] as Interval[], timeZone: 'Europe/Luxembourg' });
  const task = (id: string, meta: Partial<TaskMeta>, start: Date | null = null, o: Partial<Task> = {}): Task => {
    const m = { ...defaultTaskMeta(60), ...meta };
    return {
      id, title: id, notes: '', notesRaw: '', isHtml: false, meta: m, start,
      end: start ? new Date(start.getTime() + m.durationMin * MINUTE) : null,
      placeholder: false, createdAt: 1, isNew: !start, warnings: [], ...o,
    };
  };
  const model = (...tasks: Task[]): Model => ({ ...emptyModel(), tasks });

  it('the Google Calendar event only covers the item itself', () => {
    const m = model(task('singing', { commuteBeforeMin: 30, commuteAfterMin: 30 }));
    const plan = computePlan(m, new Map(), ctx());
    const slot = plan.taskSlots.get('singing')!;
    // Leaves no earlier than now (10:00): the lesson starts at 10:30.
    expect(slot.start).toEqual(new Date(2026, 11, 1, 10, 30));
    const body = (plan.ops[0] as { body: { start: { dateTime: string }; end: { dateTime: string } } }).body;
    expect(new Date(body.start.dateTime)).toEqual(new Date(2026, 11, 1, 10, 30));
    expect(new Date(body.end.dateTime)).toEqual(new Date(2026, 11, 1, 11, 30));
  });

  it('a pinned item blocks its commute for other work', () => {
    const lesson = task('lesson', { locked: true, commuteBeforeMin: 30, commuteAfterMin: 30 }, new Date(2026, 11, 1, 11, 0));
    const m = model(lesson, task('mail', { durationMin: 30 }));
    const plan = computePlan(m, new Map(), ctx());
    // 10:00-10:30 is free but the way to the lesson starts at 10:30 – mail fits exactly before it.
    expect(plan.taskSlots.get('mail')!.start).toEqual(new Date(2026, 11, 1, 10, 0));
    const m2 = model(lesson, task('report', { durationMin: 60 }));
    expect(computePlan(m2, new Map(), ctx()).taskSlots.get('report')!.start).toEqual(new Date(2026, 11, 1, 12, 30));
  });

  it('working hours hold the whole trip for flexible work', () => {
    const allDayBusy = { id: 'trip', summary: 'Trip', start: { date: '2026-12-01' }, end: { date: '2026-12-02' }, transparency: 'opaque' as const };
    const m = buildModel([allDayBusy], { settings: defaultSettings(), now: NOW });
    m.tasks.push(task('gym', { commuteBeforeMin: 30, commuteAfterMin: 30 }));
    expect(computePlan(m, new Map(), ctx()).taskSlots.get('gym')!.start).toEqual(new Date(2026, 11, 2, 9, 0));
  });

  it('reports pinned items that leave no time for the commute', () => {
    const a = task('Singing', { locked: true, commuteAfterMin: 30 }, new Date(2026, 11, 2, 15, 0));
    const b = task('Dinner', { locked: true }, new Date(2026, 11, 2, 16, 15));
    const plan = computePlan(model(a, b), new Map(), ctx());
    expect(plan.issues.filter((i) => i.kind === 'conflict').map((i) => i.message)).toEqual([expect.stringMatching(/“Singing” leaves no commute time to\/from “Dinner”/)]);
  });

  it('event bodies carry the margin in the description', () => {
    const body = taskEventBody(task('x', { commuteBeforeMin: 20, commuteAfterMin: 10 }), { start: new Date(2026, 11, 2, 9), end: new Date(2026, 11, 2, 10) }, ctx());
    expect(body.description).toContain('Commute margin: 20m before, 10m after');
  });
});
