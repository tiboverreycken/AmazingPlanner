import { normalize, type Interval } from './intervals';
import { defaultTaskMeta } from './metadata';
import { emptyModel, type Model, type Task } from './model';
import { computePlan } from './planner';
import { solve, type SchedItem } from './scheduler';
import { defaultLabelBreak, defaultSettings, labelBreaks, sanitizeSettings } from './settings';
import { MINUTE } from './time';
import type { Settings, TaskMeta } from './types';

describe('label breaks – settings', () => {
  it('all labels default to no break, except studies (15 min)', () => {
    const s = defaultSettings();
    expect(Object.fromEntries(s.labels.map((l) => [l.name, l.breakMin]))).toEqual({ Work: 0, Studies: 15, Personal: 0, Break: 0, Health: 0, Errand: 0 });
    for (const n of ['Studies', 'study', 'Studie', 'studeren']) expect(defaultLabelBreak(n)).toBe(15);
    for (const n of ['Work', 'Student job', 'Deep work']) expect(defaultLabelBreak(n)).toBe(0);
  });

  it('labels saved before breaks existed get the default for their name; stored values are kept and clamped', () => {
    const s = sanitizeSettings({
      labels: [
        { id: 'a', name: 'Studies', colorId: '7', window: null },
        { id: 'b', name: 'Work', colorId: '9', window: null },
        { id: 'c', name: 'Study', colorId: '7', window: null, breakMin: 0 },
        { id: 'd', name: 'Gym', colorId: '7', window: null, breakMin: 9999 },
      ],
    });
    expect(s.labels.map((l) => l.breakMin)).toEqual([15, 0, 0, 240]);
  });

  it('labelBreaks lists only labels with a break, by label id', () => {
    const s = defaultSettings();
    expect(labelBreaks(s, ['work', 'studies', 'unknown'])).toEqual([{ tag: 'studies', minutes: 15 }]);
  });
});

// Monday 7 Dec 2026 is day 0
const at = (day: number, hm: string) => {
  const [h, m] = hm.split(':').map(Number);
  return new Date(2026, 11, 7 + day, h, m).getTime();
};
const work = (): Interval[] => normalize(Array.from({ length: 7 }, (_, i) => ({ start: at(i, '08:30'), end: at(i, '23:00') })));
let order = 0;
const item = (id: string, minutes: number, o: Partial<SchedItem> = {}): SchedItem => ({
  id, durationMs: minutes * MINUTE, rank: 3, allowed: work(), hardDeadline: null, softDeadline: null, order: order++, ...o,
});
const study = [{ tag: 'studies', ms: 15 * MINUTE }];
const run = (items: SchedItem[], fixed: { start: number; end: number; tags?: string[] }[] = [], bufferMinutes = 0) =>
  solve({ slotMinutes: 15, bufferMinutes, fixed, items });

describe('label breaks – scheduler', () => {
  it('two items of the same label get the break between them', () => {
    const s = run([item('a', 60, { breaks: study }), item('b', 60, { breaks: study })]);
    expect(s.placements.get('a')!.start).toBe(at(0, '08:30'));
    expect(s.placements.get('b')!.start).toBe(at(0, '09:45'));
  });

  it('items of other labels still go back to back, also in between', () => {
    const s = run([item('a', 60, { breaks: study }), item('b', 60, { breaks: study }), item('mail', 15)]);
    expect(s.placements.get('b')!.start).toBe(at(0, '09:45'));
    expect(s.placements.get('mail')!.start).toBe(at(0, '09:30')); // fills the break; the rule is only about two study items
  });

  it('keeps the break to fixed items with the label, on both sides', () => {
    const fixed = [{ start: at(0, '10:00'), end: at(0, '11:00'), tags: ['studies'] }];
    const s = run([item('before', 60, { breaks: study }), item('after', 60, { breaks: study })], fixed);
    // 08:30-09:30 + 15 min break fits before 10:00 ...
    expect(s.placements.get('before')!.start).toBe(at(0, '08:30'));
    // ... and the next one waits 15 min after 11:00
    expect(s.placements.get('after')!.start).toBe(at(0, '11:15'));
  });

  it('the larger of buffer and break wins', () => {
    expect(run([item('a', 60, { breaks: study }), item('b', 60, { breaks: study })], [], 30).placements.get('b')!.start).toBe(at(0, '10:00'));
  });

  it('is measured between footprints when items have a commute', () => {
    const s = run([item('a', 60, { breaks: study, marginAfterMs: 15 * MINUTE }), item('b', 60, { breaks: study })]);
    // a 08:30-09:30, way back until 09:45, break until 10:00
    expect(s.placements.get('b')!.start).toBe(at(0, '10:00'));
  });
});

describe('label breaks – planner', () => {
  const NOW = new Date(2026, 11, 1, 10, 0);
  const ctx = (settings: Settings = defaultSettings()) => ({ settings, now: NOW, extraBusy: [] as Interval[], timeZone: 'Europe/Luxembourg' });
  const task = (id: string, meta: Partial<TaskMeta>, start: Date | null = null, createdAt = 1): Task => {
    const m = { ...defaultTaskMeta(60), ...meta };
    return { id, title: id, notes: '', notesRaw: '', isHtml: false, meta: m, start, end: start ? new Date(start.getTime() + m.durationMin * MINUTE) : null, placeholder: false, createdAt, isNew: !start, warnings: [] };
  };
  const model = (...tasks: Task[]): Model => ({ ...emptyModel(), tasks });

  it('puts 15 minutes between two study tasks, none between two work tasks', () => {
    const plan = computePlan(model(task('s1', { labels: ['Studies'] }, null, 1), task('s2', { labels: ['studies'] }, null, 2)), new Map(), ctx());
    expect(plan.taskSlots.get('s1')!.start).toEqual(new Date(2026, 11, 1, 10, 0));
    expect(plan.taskSlots.get('s2')!.start).toEqual(new Date(2026, 11, 1, 11, 15));
    const w = computePlan(model(task('w1', { labels: ['Work'] }, null, 1), task('w2', { labels: ['Work'] }, null, 2)), new Map(), ctx());
    expect(w.taskSlots.get('w2')!.start).toEqual(new Date(2026, 11, 1, 11, 0));
  });

  it('a pinned study block keeps the break too, and the setting is adjustable per label', () => {
    const pinned = task('lecture', { labels: ['Studies'], locked: true }, new Date(2026, 11, 1, 10, 0));
    expect(computePlan(model(pinned, task('s', { labels: ['Studies'] })), new Map(), ctx()).taskSlots.get('s')!.start).toEqual(new Date(2026, 11, 1, 11, 15));
    const s = defaultSettings();
    s.labels = s.labels.map((l) => (l.name === 'Studies' ? { ...l, breakMin: 30 } : l.name === 'Work' ? { ...l, breakMin: 10 } : l));
    expect(computePlan(model(pinned, task('s', { labels: ['Studies'] })), new Map(), ctx(s)).taskSlots.get('s')!.start).toEqual(new Date(2026, 11, 1, 11, 30));
    // only labels they share count
    expect(computePlan(model(pinned, task('w', { labels: ['Work'] })), new Map(), ctx(s)).taskSlots.get('w')!.start).toEqual(new Date(2026, 11, 1, 11, 0));
  });
});
