import { FakeCalendarApi } from '../google/fakeCalendarApi';
import { PlannerService } from '../state/service';
import { computeAnalytics, computeEstimates } from './analytics';
import { planItems } from './energy';
import {
  defaultTaskMeta, metaFromJson, parseDescription, parseTimeLog, readTaskMeta, serializeTask, snapshot, taskSchedulingKey, timeLogTotals,
} from './metadata';
import { emptyModel, PROP, type Model, type Task } from './model';
import { defaultSettings } from './settings';
import type { TaskMeta } from './types';

const T = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m); // December 2026

describe('time log & needs continuing – metadata', () => {
  it.each([
    ['+5m, -10m', [5, -10]],
    ['+5 -5', [5, -5]],
    ['−10m, +1h 15m', [-10, 75]],
    ['+25', [25]],
    ['none', []],
  ])('reads "%s"', (input, expected) => {
    expect(parseTimeLog(input)).toEqual(expected);
  });

  it('rejects entries without a sign or out of range', () => {
    expect(parseTimeLog('5m')).toBeUndefined();
    expect(parseTimeLog('+13h')).toBeUndefined();
  });

  it('writes the lines only when used and reads them back', () => {
    expect(serializeTask('', defaultTaskMeta(60))).not.toMatch(/Time log|continu/);
    const meta: TaskMeta = { ...defaultTaskMeta(60), timeLog: [5, -10, 75], status: 'done', continued: true };
    const text = serializeTask('', meta);
    expect(text).toContain('Time log: +5m, -10m, +1h 15m');
    expect(text).toContain('Status: done (needs continuing)');
    const back = readTaskMeta(parseDescription(text).fields, defaultTaskMeta(60));
    expect(back.warnings).toEqual([]);
    expect(back.meta).toEqual(meta);
  });

  it('accepts other ways to say "needs continuing" in Google Calendar; plain done clears it', () => {
    for (const s of ['continue', 'done, continued', 'not finished']) {
      expect(readTaskMeta({ status: s }, defaultTaskMeta(30)).meta).toMatchObject({ status: 'done', continued: true });
    }
    const continued = { ...defaultTaskMeta(30), status: 'done' as const, continued: true };
    expect(readTaskMeta({ status: 'done' }, continued).meta.continued).toBe(false);
    expect(readTaskMeta({ status: 'open' }, continued).meta.continued).toBe(false);
  });

  it('a bad time log keeps the old entries with a warning', () => {
    const r = readTaskMeta({ timelog: 'a bit' }, { ...defaultTaskMeta(30), timeLog: [5] });
    expect(r.meta.timeLog).toEqual([5]);
    expect(r.warnings[0]).toMatch(/Time log/);
  });

  it('never affects scheduling and keeps old snapshots identical', () => {
    const base = defaultTaskMeta(45);
    expect(taskSchedulingKey({ ...base, timeLog: [10, -5], status: 'done', continued: true })).toBe(taskSchedulingKey(base));
    expect(snapshot(base)).not.toMatch(/timeLog|continued/);
    const back = metaFromJson<TaskMeta>(snapshot(base), 'task')!;
    expect([back.timeLog, back.continued]).toEqual([[], false]);
    expect(metaFromJson<TaskMeta>(snapshot({ ...base, timeLog: [-5] }), 'task')!.timeLog).toEqual([-5]);
  });

  it('totals plus and minus separately', () => {
    expect(timeLogTotals([5, -10, 10, -5])).toEqual({ plus: 15, minus: 15, net: 0 });
  });
});

describe('time log & needs continuing – service', () => {
  let now = T(1, 10);
  let api: FakeCalendarApi;
  let svc: PlannerService;
  beforeEach(async () => {
    now = T(1, 10);
    api = new FakeCalendarApi('me@example.com', () => now);
    svc = new PlannerService({ api, clock: () => now, timeZone: 'Europe/Luxembourg', calendarName: 'Planning' });
    await svc.init();
  });
  const ev = (id: string) => api.events(svc.getState().calendarId!).find((e) => e.id === id)!;

  it('logs + / − without moving the task, and removes a mis-tap', async () => {
    const id = await svc.saveTask({ title: 'Essay', durationMin: 60, fixedStart: T(1, 14) });
    const before = { ...ev(id).start };
    await svc.adjustTaskTime(id, 10);
    await svc.adjustTaskTime(id, -5);
    await svc.adjustTaskTime(id, 25);
    expect(svc.getState().model.tasks[0].meta.timeLog).toEqual([10, -5, 25]);
    expect(parseDescription(ev(id).description).fields.timelog).toBe('+10m, -5m, +25m');
    expect(ev(id).start).toEqual(before);
    expect(svc.getState().model.tasks[0].meta.durationMin).toBe(60);
    await svc.removeTaskTimeEntry(id, 1);
    expect(svc.getState().model.tasks[0].meta.timeLog).toEqual([10, 25]);
    await expect(svc.adjustTaskTime(id, 0)).rejects.toThrow();
  });

  it('"done, needs continuing" is a done task with a flag; reopening clears it', async () => {
    const id = await svc.saveTask({ title: 'Chapter 3', durationMin: 90 });
    await svc.setTaskDone(id, true, true);
    expect(svc.getState().model.tasks[0].meta).toMatchObject({ status: 'done', continued: true });
    expect(ev(id).summary).toBe('✓ Chapter 3');
    expect(ev(id).extendedProperties!.private![PROP.meta]).toContain('"continued":true');
    await svc.setTaskDone(id, false);
    expect(svc.getState().model.tasks[0].meta).toMatchObject({ status: 'open', continued: false });
    // editor save: explicit choice
    await svc.saveTask({ id, title: 'Chapter 3', durationMin: 90, status: 'done', continued: true });
    expect(svc.getState().model.tasks[0].meta.continued).toBe(true);
    await svc.saveTask({ id, title: 'Chapter 3', durationMin: 90, status: 'done', continued: false });
    expect(svc.getState().model.tasks[0].meta.continued).toBe(false);
  });
});

describe('time log & needs continuing – analytics', () => {
  const task = (id: string, start: Date, min: number, meta: Partial<TaskMeta> = {}): Task => ({
    id, title: id, notes: '', notesRaw: '', isHtml: false, meta: { ...defaultTaskMeta(min), ...meta },
    start, end: new Date(start.getTime() + min * 60000), placeholder: false, createdAt: 0, warnings: [],
  });
  const model = (...tasks: Task[]): Model => ({ ...emptyModel(), tasks });
  const settings = defaultSettings();
  const run = (m: Model) => computeAnalytics(m, { from: T(1, 0), to: T(8, 0), now: T(8, 0), settings }).estimates;

  it('sums + and − per day separately', () => {
    const e = run(model(
      task('a', T(1, 9), 60, { timeLog: [10, -5], status: 'done' }),
      task('b', T(1, 14), 60, { timeLog: [15] }),
      task('c', T(3, 9), 30, { timeLog: [-10], status: 'done' }),
    ));
    expect(e.periods.slice(0, 3).map((p) => [p.plus, p.minus, p.tasks])).toEqual([[25, 5, 2], [0, 0, 0], [0, 10, 1]]);
    expect(e.totals).toMatchObject({ plus: 25, minus: 15, net: 10, tracked: 3, logged: 3, activeDays: 2, avgPlusPerDay: 13, avgMinusPerDay: 8 });
  });

  it('groups by label with net vs plan and continuation rate, and explains the pattern', () => {
    const e = run(model(
      task('s1', T(1, 9), 60, { labels: ['Studies'], timeLog: [20], status: 'done', continued: true }),
      task('s2', T(2, 9), 60, { labels: ['Studies'], timeLog: [10], status: 'done' }),
      task('s3', T(3, 9), 60, { labels: ['Studies'], status: 'done', continued: true }),
      task('e1', T(2, 15), 30, { labels: ['Errand'], timeLog: [-10], status: 'done' }),
      task('e2', T(4, 15), 30, { labels: ['Errand'], timeLog: [-5], status: 'done' }),
      task('w1', T(4, 9), 60, { labels: ['Work'] }), // not done, nothing logged: not tracked
    ));
    const studies = e.groups.find((g) => g.name === 'Studies')!;
    expect(studies).toMatchObject({ tracked: 3, plannedMin: 180, plus: 30, net: 30, done: 3, continued: 2 });
    expect(studies.netShare).toBeCloseTo(30 / 180);
    expect(studies.continuationRate).toBeCloseTo(2 / 3);
    expect(e.groups.map((g) => g.name)).toEqual(['Studies', 'Errand']);
    const errand = e.groups.find((g) => g.name === 'Errand')!;
    expect(errand.netShare).toBeCloseTo(-15 / 60);
    const texts = e.insights.map((i) => i.text);
    expect(texts).toContain('Studies tasks: 2 of 3 done tasks needed continuing (67%) – they are often bigger than planned.');
    expect(texts).toContain('Errand tasks take 25% less than planned (−8m per task) – about 25m is enough.');
    expect(texts).toContain('Studies tasks take 17% longer than planned (+10m per task). Plan them at about 1h 10m instead of 1h.');
    expect(e.over[0].id).toBe('s1');
    expect(e.under.map((t) => t.id)).toEqual(['e1', 'e2']);
    expect(e.lengths.map((l) => [l.name, l.tracked])).toEqual([['Up to 30m', 2], ['30m – 1h', 3]]);
    // s2 is +17%, errands are −33% / −17%, s1 / s3 needed continuing: none within ±10%
    expect(e.totals.onTargetShare).toBe(0);
  });

  it('says so when estimates are on target', () => {
    const e = computeEstimates(
      planItems(model(task('a', T(1, 9), 60, { timeLog: [5], status: 'done' }), task('b', T(2, 9), 60, { status: 'done' }))),
      [],
      () => ({ key: 'x', name: 'X', color: '#000' }),
    );
    expect(e.insights).toEqual([{ tone: 'ok', text: expect.stringMatching(/^Your estimates are on target/) }]);
  });
});
