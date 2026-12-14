import { computeAnalytics, formatHours, grainFor, spentMinutes } from './analytics';
import { dayEnergy, energyLevel, energyPerDay, planItems } from './energy';
import { defaultRoutineMeta, defaultTaskMeta, parseDescription, parseEnergy, readTaskMeta, serializeTask, snapshot, metaFromJson, routineSchedulingKey } from './metadata';
import { emptyModel, type Model, type Occurrence, type Routine, type Task } from './model';
import { parseQuickAdd } from './quickAdd';
import { defaultSettings, settingsFromProps, settingsToProps } from './settings';
import { parseTime24 } from './time';
import type { TaskMeta } from './types';

const T = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);

function task(id: string, start: Date, min: number, meta: Partial<TaskMeta> = {}): Task {
  return {
    id, title: id, notes: '', notesRaw: '', isHtml: false,
    meta: { ...defaultTaskMeta(min), ...meta },
    start, end: new Date(start.getTime() + min * 60000), placeholder: false, createdAt: 0, warnings: [],
  };
}

function model(): Model {
  const m = emptyModel();
  const r: Routine = { id: 'r1', seriesId: 's1', gen: 0, title: 'Run', notes: '', notesRaw: '', isHtml: false, meta: { ...defaultRoutineMeta(T(1, 0), 60), labels: ['Health'], energy: 70, important: true }, createdAt: 0, warnings: [] };
  m.routines.push(r);
  const occ = (id: string, start: Date, done: boolean): Occurrence => ({
    id, seriesId: 's1', gen: 0, periodKey: 'p', index: 0, title: 'Run', notesRaw: '', isHtml: false,
    meta: { type: 'occurrence', locked: false, status: done ? 'done' : 'open' }, start, end: new Date(start.getTime() + 3600000), placeholder: false, warnings: [],
  });
  m.occurrences.push(occ('o1', T(1, 7), true), occ('o2', T(3, 7), false), occ('o3', T(9, 7), false));
  m.tasks.push(
    task('report', T(1, 9), 120, { labels: ['Work'], energy: 80, urgent: true, important: true, status: 'done', hardDeadline: T(1, 17) }),
    task('mail', T(1, 14), 30, { labels: ['Work'], energy: 20 }),
    task('shop', T(2, 18), 60, { labels: ['Errand'] }),
    { ...task('later', T(1, 9), 30), placeholder: true },
  );
  return m;
}

describe('energy metadata', () => {
  it('parses energy values', () => {
    expect(parseEnergy('60')).toBe(60);
    expect(parseEnergy('60%')).toBe(60);
    expect(parseEnergy('60/100')).toBe(60);
    expect(parseEnergy('none')).toBeNull();
    expect(parseEnergy('150')).toBeUndefined();
    expect(parseEnergy('lots')).toBeUndefined();
  });

  it('round-trips through the description block and only writes the line when set', () => {
    const meta = { ...defaultTaskMeta(30), energy: 65 };
    const desc = serializeTask('', meta);
    expect(desc).toContain('Energy: 65');
    expect(readTaskMeta(parseDescription(desc).fields, defaultTaskMeta()).meta.energy).toBe(65);
    expect(serializeTask('', defaultTaskMeta(30))).not.toContain('Energy');
    expect(readTaskMeta(parseDescription(serializeTask('', defaultTaskMeta(30))).fields, meta).meta.energy).toBeNull();
    const bad = readTaskMeta({ energy: 'loads' }, meta);
    expect(bad.meta.energy).toBe(65);
    expect(bad.warnings[0]).toMatch(/Energy/);
  });

  it('keeps snapshots of unrated items identical to older versions', () => {
    const s = snapshot(defaultTaskMeta(30))!;
    expect(s).not.toContain('energy');
    expect(metaFromJson<TaskMeta>(s, 'task')!.energy).toBeNull();
    expect(metaFromJson<TaskMeta>(snapshot({ ...defaultTaskMeta(30), energy: 40 }), 'task')!.energy).toBe(40);
  });

  it('changing only the energy of a routine does not re-plan it', () => {
    const a = defaultRoutineMeta(T(1, 0));
    expect(routineSchedulingKey(a)).toBe(routineSchedulingKey({ ...a, energy: 90 }));
  });

  it('quick add understands ⚡60 and e:60', () => {
    expect(parseQuickAdd('Gym ⚡70 1h', T(1, 9)).energy).toBe(70);
    expect(parseQuickAdd('Gym e:30', T(1, 9))).toMatchObject({ title: 'Gym', energy: 30 });
    expect(parseQuickAdd('Gym e:300', T(1, 9)).errors).toHaveLength(1);
  });
});

describe('settings event properties', () => {
  it('round-trips large settings in ≤1000-char ASCII chunks', () => {
    const s = defaultSettings();
    for (let i = 0; i < 40; i++) s.labels.push({ id: `x${i}`, name: `Label ${i} — café ✨`, colorId: '3', window: { days: [1, 2], start: 480, end: 1020 }, breakMin: 0 });
    const props = settingsToProps(s);
    expect(Number(props.plannerSettingsN)).toBeGreaterThan(1);
    for (const v of Object.values(props)) {
      expect(v.length).toBeLessThanOrEqual(1000);
      expect(/^[\x20-\x7e]*$/.test(v)).toBe(true);
    }
    const back = settingsFromProps(props)!;
    expect(back.labels).toHaveLength(46);
    expect(back.labels[45].name).toBe('Label 39 — café ✨');
  });

  it('rejects incomplete chunks', () => {
    const props = settingsToProps(defaultSettings());
    expect(settingsFromProps({ ...props, plannerSettingsN: '5' })).toBeNull();
    expect(settingsFromProps(undefined)).toBeNull();
  });
});

describe('24-hour time parsing', () => {
  it('accepts common 24-hour spellings', () => {
    expect(parseTime24('9')).toBe(540);
    expect(parseTime24('0930')).toBe(570);
    expect(parseTime24('930')).toBe(570);
    expect(parseTime24('17:45')).toBe(1065);
    expect(parseTime24('17.45')).toBe(1065);
    expect(parseTime24('24:00')).toBe(1440);
    expect(parseTime24('25:00')).toBeNull();
    expect(parseTime24('12:61')).toBeNull();
  });
});

describe('daily energy', () => {
  it('sums rated items of a day and splits by part of day', () => {
    const items = planItems(model());
    expect(items.find((i) => i.id === 'later')).toBeUndefined(); // placeholders are not scheduled
    const e = dayEnergy(items, T(1, 0), 200, T(1, 12));
    expect(e.total).toBe(170); // run 70 + report 80 + mail 20
    expect(e.done).toBe(150); // run + report done
    expect(e.remaining).toBe(20);
    expect(e.unrated).toHaveLength(0);
    expect(e.parts.map((p) => p.energy)).toEqual([150, 20, 0]);
    expect(e.peak?.id).toBe('report');
    expect(e.ratio).toBeCloseTo(0.85);
    expect(dayEnergy(items, T(2, 0), 200, T(1, 12)).unrated.map((i) => i.id)).toEqual(['shop']);
    expect(energyPerDay(items, T(1, 0), 3)).toEqual([170, 0, 70]);
  });

  it('classifies against the budget', () => {
    expect(energyLevel(50, 100)).toBe('ok');
    expect(energyLevel(80, 100)).toBe('high');
    expect(energyLevel(120, 100)).toBe('over');
    expect(energyLevel(120, 0)).toBe('none');
  });
});

describe('analytics', () => {
  const settings = { ...defaultSettings(), dailyEnergyBudget: 150 };
  const a = computeAnalytics(model(), { from: T(1, 0), to: T(8, 0), now: T(4, 12), settings });

  it('totals', () => {
    expect(a.grain).toBe('day');
    expect(a.buckets).toHaveLength(7);
    expect(a.totals).toMatchObject({ items: 5, tasks: 3, sessions: 2, minutes: 60 + 120 + 30 + 60 + 60, pastItems: 5, pastDone: 2, missedTasks: 2, deadlinesMet: 1, overBudgetDays: 1 });
    expect(a.totals.completionRate).toBeCloseTo(0.4);
    expect(a.totals.peakDay?.energy).toBe(170);
  });

  it('groups by label, priority and type', () => {
    expect(a.categories.map((c) => [c.name, c.minutes])).toEqual([
      ['Work', 150],
      ['Health', 120],
      ['Errand', 60],
    ]);
    const byPrio = computeAnalytics(model(), { from: T(1, 0), to: T(8, 0), now: T(4, 12), settings, groupBy: 'priority' });
    expect(byPrio.categories[0]).toMatchObject({ key: 'urgent-important', minutes: 120 });
    const byType = computeAnalytics(model(), { from: T(1, 0), to: T(8, 0), now: T(4, 12), settings, groupBy: 'type' });
    expect(byType.categories.map((c) => c.minutes)).toEqual([210, 120]);
  });

  it('time spent = duration ± logged compensation, per category, bucket and day', () => {
    const m = model();
    m.tasks[0].meta.timeLog = [15, 10]; // report: 120 + 25
    m.tasks[1].meta.timeLog = [-10]; // mail: 30 − 10
    m.tasks[2].meta.timeLog = [-90]; // shop: never below 0
    const s = computeAnalytics(m, { from: T(1, 0), to: T(8, 0), now: T(4, 12), settings });
    expect(spentMinutes({ minutes: 30, timeLog: [-45] })).toBe(0);
    expect(s.categories.map((c) => [c.name, c.minutes, c.spent])).toEqual([
      ['Work', 150, 165],
      ['Health', 120, 120],
      ['Errand', 60, 0],
    ]);
    const work = s.categories[0].key;
    expect(s.buckets[0].spent[work]).toBe(165);
    expect(s.buckets[0].spentPlanned[work]).toBe(150);
    expect(s.dailySpent).toHaveLength(7);
    expect(s.dailySpent[0].spent).toMatchObject({ [work]: 165 });
    expect(s.dailySpent[2].spent[work] ?? 0).toBe(0);
    expect(s.dailySpent[0].items.find((i) => i.id === 'report')).toMatchObject({ planned: 120, adjust: 25, spent: 145, category: work });
    expect(s.dailySpent[0].items.find((i) => i.id === 'mail')).toMatchObject({ planned: 30, adjust: -10, spent: 20 });
    expect(s.dailySpent[1].items.find((i) => i.id === 'shop')).toMatchObject({ planned: 60, adjust: -90, spent: 0 });
  });

  it('time spent uses the set duration, not an event cut short by marking it done early', () => {
    const m = model();
    const mail = m.tasks[1]; // 30 min set out, marked done after 10 min
    mail.meta = { ...mail.meta, status: 'done', timeLog: [-5] };
    mail.end = new Date(mail.start!.getTime() + 10 * 60000);
    const s = computeAnalytics(m, { from: T(1, 0), to: T(8, 0), now: T(4, 12), settings });
    expect(s.dailySpent[0].items.find((i) => i.id === 'mail')).toMatchObject({ planned: 30, adjust: -5, spent: 25 });
  });

  it('routine adherence and week rhythm', () => {
    expect(a.routines[0]).toMatchObject({ title: 'Run', past: 2, done: 1, upcoming: 0, rate: 0.5 });
    expect(a.heat[2][9] + a.heat[2][10]).toBe(120); // Tue 1 Dec 09:00-11:00
    expect(a.totals.busiestWeekday).toBe(2);
  });

  it('helpers', () => {
    expect(grainFor(7)).toBe('day');
    expect(grainFor(90)).toBe('week');
    expect(grainFor(365)).toBe('month');
    expect(formatHours(150)).toBe('2h 30m');
    expect(formatHours(0)).toBe('0h');
  });
});
