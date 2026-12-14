/**
 * Statistics over a date range: time and energy per label, per period, per
 * priority quadrant, when in the week you are busy, routine adherence, etc.
 * Pure: give it a model (any date range) and it returns plain numbers.
 */
import type { Model } from './model';
import type { Settings } from './types';
import { planItems, type PlanItem } from './energy';
import { QUADRANTS, quadrantOf } from './priority';
import { EVENT_COLORS, findLabel } from './settings';
import { addDays, addMonths, dayNumber, humanDate, MINUTE, startOfDay, startOfMonth, startOfWeek, WEEKDAYS_SHORT } from './time';

export type Grain = 'day' | 'week' | 'month';
export type GroupBy = 'label' | 'priority' | 'type';

/** Fixed colours per priority quadrant / item type (identity never depends on rank). */
const QUADRANT_COLORS: Record<string, string> = { 'urgent-important': '#d4433a', urgent: '#d9821a', important: '#3451d1', other: '#858892' };
const TYPE_COLORS = { task: '#257de0', session: '#00a888' };

export const NO_LABEL = '__none__';
const NO_LABEL_COLOR = '#9aa0a6';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface Category {
  key: string;
  name: string;
  color: string;
  minutes: number;
  /** Time really spent: duration ± the logged time compensation. */
  spent: number;
  energy: number;
  count: number;
  done: number;
  /** Share of all scheduled minutes, 0-1. */
  share: number;
}

export interface Bucket {
  start: Date;
  end: Date;
  label: string;
  /** Category key -> minutes. */
  minutes: Record<string, number>;
  /** Category key -> time really spent (duration ± logged compensation). */
  spent: Record<string, number>;
  /** Category key -> set-out duration behind `spent` (so spent − planned = the logged correction). */
  spentPlanned: Record<string, number>;
  totalMin: number;
  energy: number;
  count: number;
  done: number;
}

/** One item of the "time spent" breakdown: planned ± logged = spent. */
export interface SpentItem {
  id: string;
  title: string;
  kind: 'task' | 'session';
  /** Category key (same grouping as the rest of the page). */
  category: string;
  color: string;
  /** The duration it was set out for (a task's own duration, even when it was marked done early). */
  planned: number;
  /** Net logged compensation (+ took longer, − took less). */
  adjust: number;
  /** planned + adjust, never below 0. */
  spent: number;
}

export interface RoutineStat {
  id: string;
  title: string;
  color: string;
  past: number;
  done: number;
  upcoming: number;
  /** done / past, null when nothing is past yet. */
  rate: number | null;
}

/** How well a group of tasks was estimated (statistics only: from the time log and "needs continuing"). */
export interface EstimateGroup {
  key: string;
  name: string;
  color: string;
  /** Tasks that are done or have something logged. */
  tracked: number;
  /** Of those, tasks with at least one log entry. */
  logged: number;
  plannedMin: number;
  plus: number;
  minus: number;
  net: number;
  /** net / planned of the tracked tasks; null when nothing tracked. */
  netShare: number | null;
  /** Average planned length of the tracked tasks. */
  avgPlanned: number;
  done: number;
  continued: number;
  /** continued / done; null when nothing is done. */
  continuationRate: number | null;
}

export interface EstimateTask {
  id: string;
  title: string;
  start: Date;
  plannedMin: number;
  plus: number;
  minus: number;
  net: number;
  continued: boolean;
  color: string;
}

export interface Estimates {
  /** Per bucket (day / week / month like the rest of the page): minutes logged + and −. */
  periods: { start: Date; label: string; plus: number; minus: number; tasks: number }[];
  totals: {
    plus: number;
    minus: number;
    net: number;
    tracked: number;
    logged: number;
    plannedMin: number;
    done: number;
    continued: number;
    continuationRate: number | null;
    /** Days with something logged, and the average + / − on those days. */
    activeDays: number;
    avgPlusPerDay: number | null;
    avgMinusPerDay: number | null;
    /** Share of tracked tasks that ended within ±10% of the plan and did not need continuing. */
    onTargetShare: number | null;
  };
  /** By the page's grouping (label or priority; label when grouping by type). */
  groups: EstimateGroup[];
  /** By planned length. */
  lengths: EstimateGroup[];
  /** Largest net overruns (incl. needs continuing) / underruns. */
  over: EstimateTask[];
  under: EstimateTask[];
  insights: { tone: 'over' | 'under' | 'ok'; text: string }[];
}

export interface Analytics {
  groupBy: GroupBy;
  from: Date;
  to: Date;
  grain: Grain;
  days: number;
  items: PlanItem[];
  categories: Category[];
  buckets: Bucket[];
  quadrants: { id: string; title: string; subtitle: string; minutes: number; count: number; share: number }[];
  /** [weekday 0=Sun][hour] -> scheduled minutes. */
  heat: number[][];
  /** Rated energy per calendar day in the range. */
  dailyEnergy: { day: Date; energy: number }[];
  /** Time really spent per calendar day in the range (zeros included), per category key, with the items behind it. */
  dailySpent: { day: Date; spent: Record<string, number>; items: SpentItem[] }[];
  routines: RoutineStat[];
  estimates: Estimates;
  totals: {
    items: number;
    tasks: number;
    sessions: number;
    minutes: number;
    /** Fixed events in the Planning calendar (not tasks/sessions). */
    fixedMinutes: number;
    /** Items that already ended. */
    pastItems: number;
    pastDone: number;
    completionRate: number | null;
    missedTasks: number;
    energy: number;
    /** Share of items with an energy rating. */
    ratedShare: number | null;
    avgDailyEnergy: number | null;
    peakDay: { day: Date; energy: number } | null;
    overBudgetDays: number;
    deadlinesMet: number;
    deadlinesMissed: number;
    busiestWeekday: number | null;
    busiestHour: number | null;
  };
}

export function grainFor(days: number): Grain {
  return days <= 31 ? 'day' : days <= 130 ? 'week' : 'month';
}

function bucketsFor(from: Date, to: Date, grain: Grain, weekStartsOn: number): Bucket[] {
  const out: Bucket[] = [];
  let cur = grain === 'day' ? startOfDay(from) : grain === 'week' ? startOfWeek(from, weekStartsOn) : startOfMonth(from);
  while (cur < to) {
    const next = grain === 'day' ? addDays(cur, 1) : grain === 'week' ? addDays(cur, 7) : addMonths(cur, 1);
    const label =
      grain === 'day'
        ? `${WEEKDAYS_SHORT[cur.getDay()]} ${cur.getDate()}`
        : grain === 'week'
          ? humanDate(cur).replace(/^\w+ /, '')
          : `${MONTHS[cur.getMonth()]} ${String(cur.getFullYear()).slice(2)}`;
    out.push({ start: cur, end: next, label, minutes: {}, spent: {}, spentPlanned: {}, totalMin: 0, energy: 0, count: 0, done: 0 });
    cur = next;
  }
  return out;
}

/** Spread an item's minutes over the (weekday, hour) cells it covers. */
function addToHeat(heat: number[][], start: number, end: number) {
  let t = start;
  while (t < end) {
    const d = new Date(t);
    const nextHour = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime();
    const stop = Math.min(end, nextHour);
    heat[d.getDay()][d.getHours()] += (stop - t) / MINUTE;
    t = stop;
  }
}

export function computeAnalytics(model: Model, opts: { from: Date; to: Date; now: Date; settings: Settings; groupBy?: GroupBy }): Analytics {
  const { from, to, now, settings } = opts;
  const groupBy = opts.groupBy ?? 'label';
  const inRange = (d: Date) => d.getTime() >= from.getTime() && d.getTime() < to.getTime();
  const items = planItems(model).filter((i) => inRange(i.start));
  const days = Math.max(1, dayNumber(to) - dayNumber(from));
  const grain = grainFor(days);

  // ---- categories (primary label = the first one, same as the event colour)
  const cats = new Map<string, Category>();
  const identity = (i: PlanItem): { key: string; name: string; color: string } => {
    if (groupBy === 'priority') {
      const q = QUADRANTS.find((x) => x.id === quadrantOf(i.urgent, i.important))!;
      return { key: q.id, name: q.subtitle, color: QUADRANT_COLORS[q.id] };
    }
    if (groupBy === 'type') return i.kind === 'task' ? { key: 'task', name: 'Tasks', color: TYPE_COLORS.task } : { key: 'session', name: 'Routine sessions', color: TYPE_COLORS.session };
    const l = i.labels.length ? findLabel(settings, i.labels[0]) : undefined;
    if (l) return { key: l.id, name: l.name, color: EVENT_COLORS[l.colorId]?.hex ?? NO_LABEL_COLOR };
    if (i.labels.length) return { key: `raw:${i.labels[0].toLowerCase()}`, name: i.labels[0], color: NO_LABEL_COLOR };
    return { key: NO_LABEL, name: 'No label', color: NO_LABEL_COLOR };
  };
  const catOf = (i: PlanItem): Category => {
    const id = identity(i);
    let c = cats.get(id.key);
    if (!c) {
      c = { ...id, minutes: 0, spent: 0, energy: 0, count: 0, done: 0, share: 0 };
      cats.set(id.key, c);
    }
    return c;
  };

  const buckets = bucketsFor(from, to, grain, settings.weekStartsOn);
  const bucketOf = (d: Date) => buckets.find((b) => d >= b.start && d < b.end);
  const heat = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const quad = new Map(QUADRANTS.map((q) => [q.id, { id: q.id as string, title: q.title, subtitle: q.subtitle, minutes: 0, count: 0, share: 0 }]));
  const energyByDay = new Map<number, number>();
  const spentByDay = new Map<number, Record<string, number>>();
  const spentItemsByDay = new Map<number, SpentItem[]>();

  let minutes = 0;
  let energy = 0;
  let rated = 0;
  let pastItems = 0;
  let pastDone = 0;
  let missedTasks = 0;
  let deadlinesMet = 0;
  let deadlinesMissed = 0;

  for (const i of items) {
    const c = catOf(i);
    const spent = spentMinutes(i);
    c.minutes += i.minutes;
    c.spent += spent;
    const sd = spentByDay.get(dayNumber(i.start)) ?? {};
    sd[c.key] = (sd[c.key] ?? 0) + spent;
    spentByDay.set(dayNumber(i.start), sd);
    const dayItems = spentItemsByDay.get(dayNumber(i.start)) ?? [];
    dayItems.push({ id: i.id, title: i.title, kind: i.kind, category: c.key, color: c.color, planned: setDuration(i), adjust: sum(i.timeLog ?? []), spent });
    spentItemsByDay.set(dayNumber(i.start), dayItems);
    c.count += 1;
    if (i.done) c.done += 1;
    if (i.energy != null) {
      c.energy += i.energy;
      energy += i.energy;
      rated += 1;
      const k = dayNumber(i.start);
      energyByDay.set(k, (energyByDay.get(k) ?? 0) + i.energy);
    }
    minutes += i.minutes;
    const b = bucketOf(i.start);
    if (b) {
      b.minutes[c.key] = (b.minutes[c.key] ?? 0) + i.minutes;
      b.spent[c.key] = (b.spent[c.key] ?? 0) + spent;
      b.spentPlanned[c.key] = (b.spentPlanned[c.key] ?? 0) + setDuration(i);
      b.totalMin += i.minutes;
      b.energy += i.energy ?? 0;
      b.count += 1;
      if (i.done) b.done += 1;
    }
    const q = quad.get(quadrantOf(i.urgent, i.important))!;
    q.minutes += i.minutes;
    q.count += 1;
    addToHeat(heat, i.start.getTime(), i.end.getTime());
    if (i.end.getTime() <= now.getTime()) {
      pastItems += 1;
      if (i.done) pastDone += 1;
      else if (i.kind === 'task') missedTasks += 1;
    }
    if (i.kind === 'task' && i.hardDeadline) {
      if (i.done) {
        if (i.end.getTime() <= i.hardDeadline.getTime()) deadlinesMet += 1;
        else deadlinesMissed += 1;
      } else if (i.hardDeadline.getTime() < now.getTime()) deadlinesMissed += 1;
    }
  }

  const order = (k: string) => (groupBy === 'priority' ? QUADRANTS.findIndex((q) => q.id === k) : groupBy === 'type' ? (k === 'task' ? 0 : 1) : 0);
  const categories = [...cats.values()].sort((a, b) => order(a.key) - order(b.key) || b.minutes - a.minutes || a.name.localeCompare(b.name));
  for (const c of categories) c.share = minutes ? c.minutes / minutes : 0;
  const quadrants = [...quad.values()];
  for (const q of quadrants) q.share = minutes ? q.minutes / minutes : 0;

  // ---- daily energy over every day of the range (zeros included)
  const dailyEnergy: Analytics['dailyEnergy'] = [];
  for (let d = startOfDay(from); d < to; d = addDays(d, 1)) dailyEnergy.push({ day: d, energy: energyByDay.get(dayNumber(d)) ?? 0 });
  const energyDays = dailyEnergy.filter((d) => d.energy > 0);
  const dailySpent = dailyEnergy.map((d) => ({ day: d.day, spent: spentByDay.get(dayNumber(d.day)) ?? {}, items: spentItemsByDay.get(dayNumber(d.day)) ?? [] }));
  const peakDay = energyDays.reduce<{ day: Date; energy: number } | null>((best, d) => (!best || d.energy > best.energy ? d : best), null);
  const budget = settings.dailyEnergyBudget;

  // ---- routines
  const routineStats = new Map<string, RoutineStat>();
  for (const r of model.routines) {
    const l = r.meta.labels.length ? findLabel(settings, r.meta.labels[0]) : undefined;
    routineStats.set(r.id, { id: r.id, title: r.title, color: l ? EVENT_COLORS[l.colorId]?.hex ?? NO_LABEL_COLOR : NO_LABEL_COLOR, past: 0, done: 0, upcoming: 0, rate: null });
  }
  for (const i of items) {
    if (i.kind !== 'session' || !i.routineId) continue;
    const s = routineStats.get(i.routineId);
    if (!s) continue;
    if (i.end.getTime() <= now.getTime()) {
      s.past += 1;
      if (i.done) s.done += 1;
    } else s.upcoming += 1;
  }
  const routines = [...routineStats.values()].filter((s) => s.past + s.upcoming > 0);
  for (const s of routines) s.rate = s.past ? s.done / s.past : null;
  routines.sort((a, b) => (b.past + b.upcoming) - (a.past + a.upcoming));

  // ---- fixed events
  let fixedMinutes = 0;
  for (const b of model.blockers) {
    if (b.allDay || !b.busy || !inRange(b.start)) continue;
    fixedMinutes += (b.end.getTime() - b.start.getTime()) / MINUTE;
  }

  const estimates = computeEstimates(items, buckets, groupBy === 'priority' ? identity : (i) => identityByLabel(i, settings));

  // ---- busiest weekday / hour
  const weekdayTotals = heat.map((row) => row.reduce((a, b) => a + b, 0));
  const hourTotals = Array.from({ length: 24 }, (_, h) => heat.reduce((a, row) => a + row[h], 0));
  const argmax = (xs: number[]) => (xs.some((x) => x > 0) ? xs.indexOf(Math.max(...xs)) : null);

  return {
    groupBy,
    from,
    to,
    grain,
    days,
    items,
    categories,
    buckets,
    quadrants,
    heat,
    dailyEnergy,
    dailySpent,
    routines,
    estimates,
    totals: {
      items: items.length,
      tasks: items.filter((i) => i.kind === 'task').length,
      sessions: items.filter((i) => i.kind === 'session').length,
      minutes,
      fixedMinutes: Math.round(fixedMinutes),
      pastItems,
      pastDone,
      completionRate: pastItems ? pastDone / pastItems : null,
      missedTasks,
      energy,
      ratedShare: items.length ? rated / items.length : null,
      avgDailyEnergy: energyDays.length ? Math.round(energy / energyDays.length) : null,
      peakDay,
      overBudgetDays: budget > 0 ? dailyEnergy.filter((d) => d.energy > budget).length : 0,
      deadlinesMet,
      deadlinesMissed,
      busiestWeekday: argmax(weekdayTotals),
      busiestHour: argmax(hourTotals),
    },
  };
}

function identityByLabel(i: PlanItem, settings: Settings): { key: string; name: string; color: string } {
  const l = i.labels.length ? findLabel(settings, i.labels[0]) : undefined;
  if (l) return { key: l.id, name: l.name, color: EVENT_COLORS[l.colorId]?.hex ?? NO_LABEL_COLOR };
  if (i.labels.length) return { key: `raw:${i.labels[0].toLowerCase()}`, name: i.labels[0], color: NO_LABEL_COLOR };
  return { key: NO_LABEL, name: 'No label', color: NO_LABEL_COLOR };
}

const LENGTHS = [
  { key: 'len-s', name: 'Up to 30m', max: 30 },
  { key: 'len-m', name: '30m – 1h', max: 60 },
  { key: 'len-l', name: '1h – 2h', max: 120 },
  { key: 'len-xl', name: 'Over 2h', max: Infinity },
];
const LENGTH_COLOR = '#257de0';
/** A group needs this many tracked tasks before it gets an insight. */
const MIN_FOR_INSIGHT = 2;
/** Off by less than this share = on target. */
const TOLERANCE = 0.1;

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * The duration an item was set out for: a task's own duration (not its calendar event, which is cut short
 * when it is marked done early), a session's event length.
 */
export function setDuration(i: Pick<PlanItem, 'minutes' | 'plannedMin'>): number {
  return i.plannedMin ?? i.minutes;
}

/** Time really spent on an item: its set duration plus / minus the time logged for it (never below 0). */
export function spentMinutes(i: Pick<PlanItem, 'minutes' | 'plannedMin' | 'timeLog'>): number {
  return Math.max(0, setDuration(i) + sum(i.timeLog ?? []));
}
const plusOf = (log: readonly number[] = []) => sum(log.filter((x) => x > 0));
const minusOf = (log: readonly number[] = []) => -sum(log.filter((x) => x < 0));

/** Time-log + "needs continuing" statistics over the tasks of the range (sessions are not tracked). */
export function computeEstimates(
  items: PlanItem[],
  buckets: { start: Date; end: Date; label: string }[],
  groupOf: (i: PlanItem) => { key: string; name: string; color: string },
): Estimates {
  const tasks = items.filter((i) => i.kind === 'task');
  const tracked = tasks.filter((i) => i.done || (i.timeLog?.length ?? 0) > 0);

  const newGroup = (id: { key: string; name: string; color: string }): EstimateGroup => ({
    ...id, tracked: 0, logged: 0, plannedMin: 0, plus: 0, minus: 0, net: 0, netShare: null, avgPlanned: 0, done: 0, continued: 0, continuationRate: null,
  });
  const groups = new Map<string, EstimateGroup>();
  const lengths = new Map(LENGTHS.map((l) => [l.key, newGroup({ key: l.key, name: l.name, color: LENGTH_COLOR })]));
  const add = (g: EstimateGroup, i: PlanItem) => {
    const p = plusOf(i.timeLog);
    const m = minusOf(i.timeLog);
    g.tracked += 1;
    if (i.timeLog?.length) g.logged += 1;
    g.plannedMin += i.plannedMin ?? i.minutes;
    g.plus += p;
    g.minus += m;
    g.net += p - m;
    if (i.done) g.done += 1;
    if (i.continued) g.continued += 1;
  };
  const finish = (g: EstimateGroup) => {
    g.netShare = g.plannedMin ? g.net / g.plannedMin : null;
    g.avgPlanned = g.tracked ? Math.round(g.plannedMin / g.tracked) : 0;
    g.continuationRate = g.done ? g.continued / g.done : null;
    return g;
  };

  const all = newGroup({ key: 'all', name: 'All', color: LENGTH_COLOR });
  let onTarget = 0;
  for (const i of tracked) {
    add(all, i);
    const id = groupOf(i);
    let g = groups.get(id.key);
    if (!g) groups.set(id.key, (g = newGroup(id)));
    add(g, i);
    const planned = i.plannedMin ?? i.minutes;
    add(lengths.get(LENGTHS.find((l) => planned <= l.max)!.key)!, i);
    const net = plusOf(i.timeLog) - minusOf(i.timeLog);
    if (!i.continued && Math.abs(net) <= planned * TOLERANCE) onTarget += 1;
  }
  finish(all);

  // ---- per period (by the task's start)
  const periods = buckets.map((b) => ({ start: b.start, label: b.label, plus: 0, minus: 0, tasks: 0 }));
  const byDay = new Map<number, { plus: number; minus: number }>();
  for (const i of tasks) {
    if (!i.timeLog?.length) continue;
    const p = plusOf(i.timeLog);
    const m = minusOf(i.timeLog);
    const b = periods.find((x, k) => i.start >= x.start && i.start < buckets[k].end);
    if (b) {
      b.plus += p;
      b.minus += m;
      b.tasks += 1;
    }
    const d = dayNumber(i.start);
    const cur = byDay.get(d) ?? { plus: 0, minus: 0 };
    byDay.set(d, { plus: cur.plus + p, minus: cur.minus + m });
  }
  const activeDays = byDay.size;

  // ---- biggest misses
  const asTask = (i: PlanItem): EstimateTask => {
    const plus = plusOf(i.timeLog);
    const minus = minusOf(i.timeLog);
    const g = groupOf(i);
    return { id: i.id, title: i.title, start: i.start, plannedMin: i.plannedMin ?? i.minutes, plus, minus, net: plus - minus, continued: !!i.continued, color: g.color };
  };
  const ts = tracked.map(asTask);
  const over = ts
    .filter((t) => t.net > 0 || t.continued)
    .sort((a, b) => b.net / b.plannedMin - a.net / a.plannedMin || Number(b.continued) - Number(a.continued))
    .slice(0, 5);
  const under = ts.filter((t) => t.net < 0).sort((a, b) => a.net / a.plannedMin - b.net / b.plannedMin).slice(0, 5);

  const groupList = [...groups.values()].map(finish).sort((a, b) => b.tracked - a.tracked || a.name.localeCompare(b.name));
  const lengthList = [...lengths.values()].map(finish).filter((g) => g.tracked > 0);

  return {
    periods,
    totals: {
      plus: all.plus,
      minus: all.minus,
      net: all.net,
      tracked: all.tracked,
      logged: all.logged,
      plannedMin: all.plannedMin,
      done: all.done,
      continued: all.continued,
      continuationRate: all.continuationRate,
      activeDays,
      avgPlusPerDay: activeDays ? Math.round(sum([...byDay.values()].map((d) => d.plus)) / activeDays) : null,
      avgMinusPerDay: activeDays ? Math.round(sum([...byDay.values()].map((d) => d.minus)) / activeDays) : null,
      onTargetShare: all.tracked ? onTarget / all.tracked : null,
    },
    groups: groupList,
    lengths: lengthList,
    over,
    under,
    insights: estimateInsights(groupList, lengthList, all),
  };
}

const roundTo5 = (m: number) => Math.max(5, Math.round(m / 5) * 5);
const pctText = (x: number) => `${Math.round(Math.abs(x) * 100)}%`;

/** Plain-language findings, strongest first. */
export function estimateInsights(groups: EstimateGroup[], lengths: EstimateGroup[], all: EstimateGroup): Estimates['insights'] {
  const out: { tone: 'over' | 'under' | 'ok'; text: string; weight: number }[] = [];
  const describe = (g: EstimateGroup, what: string) => {
    if (g.tracked < MIN_FOR_INSIGHT) return;
    const perTask = Math.round(Math.abs(g.net) / g.tracked);
    if (g.netShare != null && g.netShare >= TOLERANCE) {
      out.push({
        tone: 'over',
        weight: g.netShare,
        text: `${what} take ${pctText(g.netShare)} longer than planned (+${formatHours(perTask)} per task). Plan them at about ${formatHours(roundTo5(g.avgPlanned * (1 + g.netShare)))} instead of ${formatHours(g.avgPlanned)}.`,
      });
    } else if (g.netShare != null && g.netShare <= -TOLERANCE) {
      out.push({
        tone: 'under',
        weight: -g.netShare,
        text: `${what} take ${pctText(g.netShare)} less than planned (−${formatHours(perTask)} per task) – about ${formatHours(roundTo5(g.avgPlanned * (1 + g.netShare)))} is enough.`,
      });
    }
    if (g.continuationRate != null && g.done >= MIN_FOR_INSIGHT && g.continuationRate >= 0.25) {
      out.push({
        tone: 'over',
        weight: g.continuationRate,
        text: `${what}: ${g.continued} of ${g.done} done tasks needed continuing (${pctText(g.continuationRate)}) – they are often bigger than planned.`,
      });
    }
  };
  for (const g of groups) describe(g, g.name === 'No label' ? 'Tasks without a label' : `${g.name} tasks`);
  for (const g of lengths) describe(g, `Tasks planned ${g.name.toLowerCase().replace(/^up to/, 'up to')}`);
  out.sort((a, b) => b.weight - a.weight);
  if (!out.length && all.tracked >= MIN_FOR_INSIGHT) {
    out.push({ tone: 'ok', weight: 0, text: `Your estimates are on target: overall ${all.net === 0 ? 'exactly as planned' : `${all.net > 0 ? '+' : '−'}${pctText(all.netShare ?? 0)}`}, and few tasks needed continuing.` });
  }
  return out.slice(0, 8).map(({ tone, text }) => ({ tone, text }));
}

/** "12h 30m" style for minute totals, "–" for 0. */
export function formatHours(minutes: number): string {
  if (minutes <= 0) return '0h';
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}
