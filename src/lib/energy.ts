/**
 * Scheduled items (tasks + routine sessions) flattened into one shape, and the
 * daily energy overview built on top of them.
 */
import type { Model } from './model';
import { dayNumber, MINUTE, startOfDay } from './time';

export interface PlanItem {
  id: string;
  kind: 'task' | 'session';
  title: string;
  start: Date;
  end: Date;
  minutes: number;
  /** 0-100, null = not rated. Sessions inherit their routine's energy. */
  energy: number | null;
  labels: string[];
  urgent: boolean;
  important: boolean;
  done: boolean;
  /** Sessions: the routine's id. */
  routineId?: string;
  hardDeadline?: Date | null;
  /** Tasks: statistics-only time log (signed minutes) and "done, needs continuing". */
  timeLog?: number[];
  continued?: boolean;
  /** Tasks: the planned duration. */
  plannedMin?: number;
}

/** Every task / session that has a real time slot (unscheduled placeholders are left out). */
export function planItems(model: Model): PlanItem[] {
  const out: PlanItem[] = [];
  for (const t of model.tasks) {
    if (!t.start || !t.end || t.placeholder || t.deleted) continue;
    out.push({
      id: t.id,
      kind: 'task',
      title: t.title,
      start: t.start,
      end: t.end,
      minutes: Math.round((t.end.getTime() - t.start.getTime()) / MINUTE),
      energy: t.meta.energy ?? null,
      labels: t.meta.labels,
      urgent: t.meta.urgent,
      important: t.meta.important,
      done: t.meta.status === 'done',
      hardDeadline: t.meta.hardDeadline,
      timeLog: t.meta.timeLog ?? [],
      continued: t.meta.status === 'done' && !!t.meta.continued,
      plannedMin: t.meta.durationMin,
    });
  }
  const bySeries = new Map(model.routines.map((r) => [r.seriesId, r]));
  for (const o of model.occurrences) {
    if (o.placeholder || o.deleted) continue;
    const r = bySeries.get(o.seriesId);
    out.push({
      id: o.id,
      kind: 'session',
      title: o.title,
      start: o.start,
      end: o.end,
      minutes: Math.round((o.end.getTime() - o.start.getTime()) / MINUTE),
      energy: r?.meta.energy ?? null,
      labels: r?.meta.labels ?? [],
      urgent: r?.meta.urgent ?? false,
      important: r?.meta.important ?? false,
      done: o.meta.status === 'done',
      routineId: r?.id,
    });
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

export interface DayEnergy {
  day: Date;
  items: PlanItem[];
  rated: PlanItem[];
  unrated: PlanItem[];
  total: number;
  /** Energy of items marked done. */
  done: number;
  /** Energy of rated items that are not done and not over yet. */
  remaining: number;
  /** Energy by part of the day (by start time). */
  parts: { id: 'morning' | 'afternoon' | 'evening'; label: string; energy: number; count: number }[];
  /** Most demanding item. */
  peak: PlanItem | null;
  budget: number;
  /** total / budget, null without a budget. */
  ratio: number | null;
}

/** Items count on the day they start. */
export function itemsOnDay(items: PlanItem[], day: Date): PlanItem[] {
  const n = dayNumber(day);
  return items.filter((i) => dayNumber(i.start) === n);
}

export function dayEnergy(items: PlanItem[], day: Date, budget: number, now: Date): DayEnergy {
  const list = itemsOnDay(items, day);
  const rated = list.filter((i) => i.energy != null);
  const sum = (xs: PlanItem[]) => xs.reduce((a, i) => a + (i.energy ?? 0), 0);
  const parts: DayEnergy['parts'] = [
    { id: 'morning', label: 'Morning (before 12:00)', energy: 0, count: 0 },
    { id: 'afternoon', label: 'Afternoon (12:00–17:00)', energy: 0, count: 0 },
    { id: 'evening', label: 'Evening (after 17:00)', energy: 0, count: 0 },
  ];
  for (const i of rated) {
    const h = i.start.getHours();
    const p = parts[h < 12 ? 0 : h < 17 ? 1 : 2];
    p.energy += i.energy!;
    p.count += 1;
  }
  const total = sum(rated);
  return {
    day: startOfDay(day),
    items: list,
    rated,
    unrated: list.filter((i) => i.energy == null),
    total,
    done: sum(rated.filter((i) => i.done)),
    remaining: sum(rated.filter((i) => !i.done && i.end.getTime() > now.getTime())),
    parts,
    peak: rated.reduce<PlanItem | null>((best, i) => (!best || i.energy! > best.energy! ? i : best), null),
    budget,
    ratio: budget > 0 ? total / budget : null,
  };
}

/** Total rated energy per day for `count` days from `from`. */
export function energyPerDay(items: PlanItem[], from: Date, count: number): number[] {
  const start = dayNumber(from);
  const out = new Array<number>(count).fill(0);
  for (const i of items) {
    if (i.energy == null) continue;
    const k = dayNumber(i.start) - start;
    if (k >= 0 && k < count) out[k] += i.energy;
  }
  return out;
}

export type EnergyLevel = 'none' | 'ok' | 'high' | 'over';

/** ok < 80 % of the budget ≤ high ≤ 100 % < over. */
export function energyLevel(total: number, budget: number): EnergyLevel {
  if (budget <= 0 || total <= 0) return 'none';
  const r = total / budget;
  return r > 1 ? 'over' : r >= 0.8 ? 'high' : 'ok';
}

export const ENERGY_LEVEL_TEXT: Record<EnergyLevel, string> = {
  none: '',
  ok: 'within budget',
  high: 'close to budget',
  over: 'over budget',
};
