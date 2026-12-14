/**
 * Planner: from the model (+ busy times) compute where everything should be,
 * then diff that against the current Google events to get a minimal list of
 * insert / patch / delete operations.
 */
import type { GEvent, Settings } from './types';
import type { Model, Occurrence, Routine, Task } from './model';
import { PROP, slotSignature } from './model';
import { type Interval, clip, intersect, normalize, overlaps } from './intervals';
import { effectiveUrgent, rankOf } from './priority';
import { type Demand, expandRoutine } from './routines';
import { type FixedBlock, type SchedItem, footprint, solve } from './scheduler';
import {
  parseDescription, serializeOccurrence, serializeRoutine, serializeTask, snapshot,
} from './metadata';
import { colorForLabels, findLabel, labelBreaks } from './settings';
import {
  addDays, atMinutes, ceilTo, dateKey, DAY, formatDuration, humanDateTime, MINUTE, startOfDay, toRfc3339,
} from './time';

export interface PlanContext {
  settings: Settings;
  now: Date;
  /** Busy times from other calendars */
  extraBusy: Interval[];
  timeZone: string;
}

export type IssueKind = 'conflict' | 'late' | 'soft-late' | 'unplaced' | 'missed' | 'warning' | 'info';

export interface Issue {
  kind: IssueKind;
  message: string;
  itemId?: string;
}

export type Op =
  | { type: 'insert'; id: string; body: GEvent; label: string; kind: 'task' | 'master' | 'occ' }
  | { type: 'patch'; id: string; body: Partial<GEvent>; label: string; kind: 'task' | 'master' | 'occ' }
  | { type: 'delete'; id: string; label: string; kind: 'task' | 'master' | 'occ' };

export interface Slot {
  start: Date;
  end: Date;
}

export interface PlanResult {
  ops: Op[];
  issues: Issue[];
  /** Human-readable list of moves of flexible items (for the activity log). */
  moves: string[];
  taskSlots: Map<string, Slot | null>;
  occurrenceSlots: Map<string, Slot | null>;
  /** All session demands that exist inside the horizon (for the UI). */
  demands: Demand[];
}

// ---------------------------------------------------------------- windows

/** Allowed intervals between [from, to) built from per-day minute windows. */
function dailyWindows(
  from: number,
  to: number,
  perDay: (day: Date) => { start: number; end: number }[] | null,
): Interval[] {
  const out: Interval[] = [];
  for (let d = startOfDay(from); d.getTime() < to; d = addDays(d, 1)) {
    const wins = perDay(d);
    if (!wins) continue;
    for (const w of wins) {
      if (w.end <= w.start) continue;
      out.push({ start: atMinutes(d, w.start).getTime(), end: atMinutes(d, w.end).getTime() });
    }
  }
  return clip(normalize(out), from, to);
}

function workingWindows(settings: Settings, day: Date) {
  const h = settings.workingHours[day.getDay()];
  return h.enabled ? [{ start: h.start, end: h.end }] : null;
}

/** Label windows (intersection of all labels that define one) or null if none defines a window. */
function labelWindowFn(settings: Settings, labels: string[]) {
  const wins = labels.map((n) => findLabel(settings, n)?.window).filter((w): w is NonNullable<typeof w> => !!w);
  if (!wins.length) return null;
  return (day: Date) => {
    let start = 0;
    let end = 1440;
    for (const w of wins) {
      if (w.days.length && !w.days.includes(day.getDay())) return null;
      start = Math.max(start, w.start);
      end = Math.min(end, w.end);
    }
    return end > start ? [{ start, end }] : null;
  };
}

/** Commute margins (minutes) of a task or routine. */
export interface Margins {
  before: number;
  after: number;
}

export const marginsOf = (m: { commuteBeforeMin?: number; commuteAfterMin?: number }): Margins => ({ before: m.commuteBeforeMin ?? 0, after: m.commuteAfterMin ?? 0 });

/**
 * Working hours and label windows hold the whole trip: the item itself starts `before` minutes later and
 * ends `after` minutes earlier. (Explicit routine windows and fixed times are about the item itself.)
 */
function shrink(wins: { start: number; end: number }[] | null, m: Margins) {
  if (!wins || (!m.before && !m.after)) return wins;
  return wins.map((w) => ({ start: w.start + m.before, end: w.end - m.after }));
}

function taskAllowed(settings: Settings, labels: string[], from: number, to: number, m: Margins = { before: 0, after: 0 }): Interval[] {
  const lw = labelWindowFn(settings, labels);
  return dailyWindows(from, to, (d) => shrink(lw ? lw(d) : workingWindows(settings, d), m));
}

function demandAllowed(settings: Settings, routine: Routine, d: Demand, from: number): { allowed: Interval[]; exact: number[] } {
  const domainFrom = Math.max(from, (d.fixedDay ?? d.domainStart).getTime());
  const domainTo = d.fixedDay ? Math.min(addDays(d.fixedDay, 1).getTime(), d.domainEnd.getTime()) : d.domainEnd.getTime();
  if (domainTo <= domainFrom) return { allowed: [], exact: [] };
  const dur = d.durationMin;
  const lw = labelWindowFn(settings, routine.meta.labels);
  const exact: number[] = [];
  const allowed = dailyWindows(domainFrom, domainTo, (day) => {
    if (d.allowedDays.length && !d.allowedDays.includes(day.getDay())) return null;
    if (d.fixedTime != null) {
      exact.push(atMinutes(day, d.fixedTime).getTime());
      return [{ start: d.fixedTime, end: d.fixedTime + dur }];
    }
    if (d.window) return [{ start: d.window.start, end: d.window.end }];
    return shrink(lw ? lw(day) : workingWindows(settings, day), marginsOf(routine.meta));
  });
  return { allowed, exact };
}

// ---------------------------------------------------------------- main

export function computePlan(model: Model, events: Map<string, GEvent>, ctx: PlanContext): PlanResult {
  const { settings, now } = ctx;
  const nowMs = now.getTime();
  const slotMin = settings.slotMinutes;
  const planStart = ceilTo(nowMs, slotMin);
  const freezeUntil = nowMs + settings.freezeMinutes * MINUTE;
  const today = startOfDay(now);
  const horizonEnd = addDays(today, settings.horizonDays);
  const searchEnd = addDays(today, Math.max(settings.searchDays, settings.horizonDays + 32)).getTime();

  const issues: Issue[] = [];
  const moves: string[] = [];
  const fixed: FixedBlock[] = [];
  /** Fixed planner items; start/end = the item itself, outerStart/outerEnd include its commute margins. */
  const fixedPlanner: { id: string; title: string; start: number; end: number; outerStart: number; outerEnd: number }[] = [];
  /** Labels with a break, as scheduler tags / breaks. */
  const breaksOf = (labels: string[]) => labelBreaks(settings, labels).map((b) => ({ tag: b.tag, ms: b.minutes * MINUTE }));
  const tagsOf = (labels: string[]) => labelBreaks(settings, labels).map((b) => b.tag);
  const addFixed = (start: number, end: number, m: Margins, group?: string, planner?: { id: string; title: string }, labels: string[] = []) => {
    const outer = { start: start - m.before * MINUTE, end: end + m.after * MINUTE };
    const tags = tagsOf(labels);
    fixed.push({ ...outer, group, ...(tags.length ? { tags } : {}) });
    if (planner && end > nowMs) fixedPlanner.push({ ...planner, start, end, outerStart: outer.start, outerEnd: outer.end });
  };
  const items: SchedItem[] = [];
  const taskSlots = new Map<string, Slot | null>();
  const occurrenceSlots = new Map<string, Slot | null>();

  for (const iv of ctx.extraBusy) fixed.push({ start: iv.start, end: iv.end });
  for (const b of model.blockers) {
    if (!b.busy) continue;
    fixed.push({ start: b.start.getTime(), end: b.end.getTime() });
  }

  // ------------------------------------------------ tasks
  const liveTasks = model.tasks.filter((t) => !t.deleted);
  for (const t of liveTasks) {
    const dur = t.meta.durationMin * MINUTE;
    const placed = t.start && t.end && !t.placeholder;
    if (t.meta.status === 'done') {
      // Done: keep where it happened; if it was planned in the future, record it as done "now".
      let slot: Slot | null = null;
      if (placed && t.start!.getTime() <= nowMs) {
        slot = { start: t.start!, end: t.end!.getTime() > nowMs ? new Date(Math.max(nowMs, t.start!.getTime() + 5 * MINUTE)) : t.end! };
      } else {
        const end = Math.floor(nowMs / MINUTE) * MINUTE;
        slot = { start: new Date(end - dur), end: new Date(end) };
      }
      taskSlots.set(t.id, slot);
      continue;
    }
    const missed = placed && t.end!.getTime() <= nowMs;
    // An unpinned task never stays in a slot that breaks its own rules – not even inside the
    // freeze window: it starts before its "not before", or (not started yet) lies outside its
    // label window / working hours. That only happens after you changed those rules.
    const breaksRules =
      placed &&
      !t.meta.locked &&
      ((!!t.meta.notBefore && t.start!.getTime() < t.meta.notBefore.getTime()) ||
        (t.start!.getTime() >= nowMs && !fitsWindows(taskAllowed(settings, t.meta.labels, t.start!.getTime(), t.start!.getTime() + dur, marginsOf(t.meta)), t.start!.getTime(), t.start!.getTime() + dur)));
    const replan = t.forceReschedule || breaksRules;
    const isFixed =
      (t.meta.locked && !!t.start && !t.placeholder) ||
      (placed && !replan && (missed ? !settings.autoRescheduleMissed : t.start!.getTime() < freezeUntil));
    if (isFixed) {
      const slot = { start: t.start!, end: new Date(t.start!.getTime() + dur) };
      taskSlots.set(t.id, slot);
      addFixed(slot.start.getTime(), slot.end.getTime(), marginsOf(t.meta), undefined, { id: t.id, title: t.title }, t.meta.labels);
      if (missed) {
        issues.push({ kind: 'missed', itemId: t.id, message: `“${t.title}” was planned ${humanDateTime(t.start!, now)} – done?` });
      } else if (t.meta.hardDeadline && slot.end > t.meta.hardDeadline) {
        issues.push({ kind: 'late', itemId: t.id, message: `“${t.title}” is fixed after its hard deadline (${humanDateTime(t.meta.hardDeadline, now)})` });
      }
      continue;
    }
    const tm = marginsOf(t.meta);
    // You can't leave in the past: the commute before must start after now.
    const earliest = Math.max(planStart + tm.before * MINUTE, t.meta.notBefore ? t.meta.notBefore.getTime() : 0);
    const urgent = effectiveUrgent(t.meta.urgent, [t.meta.hardDeadline, t.meta.softDeadline], now, settings.autoUrgentHours);
    items.push({
      id: t.id,
      durationMs: dur,
      marginBeforeMs: tm.before * MINUTE,
      marginAfterMs: tm.after * MINUTE,
      breaks: breaksOf(t.meta.labels),
      rank: rankOf(urgent, t.meta.important),
      allowed: taskAllowed(settings, t.meta.labels, earliest, searchEnd, tm),
      hardDeadline: t.meta.hardDeadline?.getTime() ?? null,
      softDeadline: t.meta.softDeadline?.getTime() ?? null,
      order: t.createdAt || Number.MAX_SAFE_INTEGER,
    });
  }

  // ------------------------------------------------ routines
  const occById = new Map(model.occurrences.filter((o) => !o.deleted).map((o) => [o.id, o]));
  const routineBySeries = new Map<string, Routine>();
  const demands: Demand[] = [];
  const demandById = new Map<string, { demand: Demand; routine: Routine }>();
  for (const r of model.routines) {
    if (r.deleted) continue;
    routineBySeries.set(r.seriesId, r);
    const ds = expandRoutine(r.meta, { seriesId: r.seriesId, gen: r.gen, now, horizonEnd, weekStartsOn: settings.weekStartsOn });
    for (const d of ds) {
      demands.push(d);
      demandById.set(d.id, { demand: d, routine: r });
    }
  }

  const minDayGap = (r: Routine) => (r.meta.repeat === 'daily' ? 0 : r.meta.minRestDays + 1);

  // Existing sessions: fixed ones block time and count for spacing.
  for (const o of occById.values()) {
    const match = demandById.get(o.id);
    const r = routineBySeries.get(o.seriesId);
    if (!match) {
      // Not part of the current plan. Sessions of the current generation (earlier periods, or
      // beyond a shortened horizon) stay as they are. Sessions of a changed routine stay when
      // they are pinned or start within the freeze window; other future ones are deleted in buildOps.
      const sameGen = !!r && r.gen === o.gen;
      if (!o.placeholder && (sameGen || o.start.getTime() < nowMs || o.meta.status === 'done' || keepOldSession(o, r))) {
        const live = r && !r.deleted ? r : undefined;
        addFixed(o.start.getTime(), o.end.getTime(), live ? marginsOf(live.meta) : { before: 0, after: 0 }, sameGen ? o.seriesId : undefined, undefined, live?.meta.labels);
      }
      continue;
    }
    // You edited this routine: its unpinned sessions that haven't started follow the change
    // right away, even inside the freeze window.
    const frozen = o.start.getTime() < (r?.forceReplan ? nowMs : freezeUntil);
    const isFixed = !o.placeholder && (o.meta.locked || o.meta.status === 'done' || frozen);
    if (isFixed) {
      occurrenceSlots.set(o.id, { start: o.start, end: o.end });
      addFixed(o.start.getTime(), o.end.getTime(), marginsOf(match.routine.meta), o.seriesId, o.meta.status !== 'done' ? { id: o.id, title: o.title } : undefined, match.routine.meta.labels);
    }
  }

  // After a routine changed (new generation), sessions of the old rule that already happened,
  // are done, are pinned or start within the freeze window still count towards their period's quota.
  const alreadyDone = new Map<string, number>(); // `${series}|${periodKey}` -> count
  for (const o of occById.values()) {
    const r = routineBySeries.get(o.seriesId);
    if (!r || r.gen === o.gen || o.placeholder) continue;
    if (o.start.getTime() >= nowMs && o.meta.status !== 'done' && !keepOldSession(o, r)) continue;
    const d = demands.find((x) => x.seriesId === r.seriesId && o.start >= x.periodStart && o.start < x.periodEnd);
    if (!d) continue;
    const k = `${r.seriesId}|${d.periodKey}`;
    alreadyDone.set(k, (alreadyDone.get(k) ?? 0) + 1);
  }

  // Session demands of the current horizon.
  for (const { demand: d, routine: r } of demandById.values()) {
    if (model.skipped.has(d.id)) continue;
    const doneKey = `${r.seriesId}|${d.periodKey}`;
    if (!occById.has(d.id) && (alreadyDone.get(doneKey) ?? 0) > 0) {
      alreadyDone.set(doneKey, alreadyDone.get(doneKey)! - 1);
      demandById.delete(d.id);
      continue;
    }
    const existing = occById.get(d.id);
    if (existing && occurrenceSlots.has(d.id)) continue; // fixed, handled
    if (d.locked) {
      const start = atMinutes(d.fixedDay!, d.fixedTime!);
      if (!existing && start.getTime() < nowMs) continue; // fixed time already passed
      if (existing && existing.start.getTime() < nowMs && !existing.placeholder) continue;
      const slot = { start, end: new Date(start.getTime() + d.durationMin * MINUTE) };
      occurrenceSlots.set(d.id, slot);
      addFixed(slot.start.getTime(), slot.end.getTime(), marginsOf(r.meta), r.seriesId, { id: d.id, title: r.title }, r.meta.labels);
      continue;
    }
    const rm = marginsOf(r.meta);
    const { allowed, exact } = demandAllowed(settings, r, d, planStart + rm.before * MINUTE);
    if (!existing && allowed.length === 0) continue; // nothing possible any more in this period (e.g. today's window passed)
    items.push({
      id: d.id,
      durationMs: d.durationMin * MINUTE,
      rank: rankOf(r.meta.urgent, r.meta.important),
      allowed,
      exactStarts: exact,
      marginBeforeMs: rm.before * MINUTE,
      marginAfterMs: rm.after * MINUTE,
      breaks: breaksOf(r.meta.labels),
      hardDeadline: null,
      softDeadline: null,
      orderDeadline: d.domainEnd.getTime(),
      order: d.periodStart.getTime() + d.index,
      group: { key: r.seriesId, minDayGap: minDayGap(r) },
    });
  }

  // ------------------------------------------------ solve
  const solution = solve({ slotMinutes: slotMin, bufferMinutes: settings.bufferMinutes, fixed, items });

  const taskById = new Map(liveTasks.map((t) => [t.id, t]));
  // Everything that holds time after solving: a routine session without a free slot is still planned,
  // where it overlaps the least, and reported as a conflict instead of silently disappearing.
  const taken: Interval[] = [...fixed.map((f) => ({ start: f.start, end: f.end }))];
  for (const item of items) {
    const p = solution.placements.get(item.id);
    if (p) taken.push(footprint(item, p.start, p.end));
  }
  for (const item of items) {
    let p = solution.placements.get(item.id) ?? null;
    let forced = false;
    const dmForced = !p ? demandById.get(item.id) : undefined;
    if (dmForced) {
      const ex = occById.get(item.id);
      const start = fallbackStart(item, taken, slotMin, ex && !ex.placeholder ? ex.start.getTime() : null);
      if (start != null) {
        p = { start, end: start + item.durationMs, late: false, softLate: false };
        taken.push(footprint(item, p.start, p.end));
        forced = true;
      }
    }
    const slot = p ? { start: new Date(p.start), end: new Date(p.end) } : null;
    const task = taskById.get(item.id);
    if (task) {
      taskSlots.set(task.id, slot);
      if (!slot) {
        issues.push({ kind: 'unplaced', itemId: task.id, message: `No free slot for “${task.title}” (${formatDuration(task.meta.durationMin)}) in the next ${Math.round((searchEnd - nowMs) / DAY)} days` });
      } else {
        if (p!.late) issues.push({ kind: 'late', itemId: task.id, message: `“${task.title}” cannot meet its hard deadline ${humanDateTime(task.meta.hardDeadline!, now)} – planned ${humanDateTime(slot.start, now)}` });
        else if (p!.softLate) issues.push({ kind: 'soft-late', itemId: task.id, message: `“${task.title}” misses its soft deadline ${humanDateTime(task.meta.softDeadline!, now)} – planned ${humanDateTime(slot.start, now)}` });
        if (task.start && !task.placeholder && task.start.getTime() !== slot.start.getTime()) {
          moves.push(`Moved “${task.title}”: ${humanDateTime(task.start, now)} → ${humanDateTime(slot.start, now)}`);
        }
      }
      continue;
    }
    const dm = demandById.get(item.id);
    if (dm) {
      occurrenceSlots.set(item.id, slot);
      if (!slot) {
        issues.push({ kind: 'unplaced', itemId: dm.routine.id, message: `Couldn't fit “${dm.routine.title}” (${dm.demand.periodLabel}, session ${dm.demand.index + 1} of ${dm.routine.meta.timesPerPeriod})` });
      } else {
        if (forced) {
          issues.push({
            kind: 'conflict',
            itemId: item.id,
            message: `“${dm.routine.title}” (${humanDateTime(slot.start, now)}) has no free slot left (${dm.demand.periodLabel}) – planned anyway, overlapping other items`,
          });
        }
        const ex = occById.get(item.id);
        if (ex && !ex.placeholder && ex.start.getTime() !== slot.start.getTime()) {
          moves.push(`Moved “${dm.routine.title}” session: ${humanDateTime(ex.start, now)} → ${humanDateTime(slot.start, now)}`);
        }
      }
    }
  }

  // ------------------------------------------------ conflicts between fixed things
  const others: Interval[] = normalize([
    ...ctx.extraBusy,
    ...model.blockers.filter((b) => b.busy).map((b) => ({ start: b.start.getTime(), end: b.end.getTime() })),
  ]).filter((i) => i.end > nowMs);
  const fp = fixedPlanner.filter((f) => f.outerEnd > nowMs).sort((a, b) => a.outerStart - b.outerStart);
  const reported = new Set<string>();
  const outer = (f: (typeof fp)[number]) => ({ start: f.outerStart, end: f.outerEnd });
  for (let i = 0; i < fp.length; i++) {
    for (let j = i + 1; j < fp.length && fp[j].outerStart < fp[i].outerEnd; j++) {
      if (overlaps(outer(fp[i]), outer(fp[j]))) {
        const key = `${fp[i].id}|${fp[j].id}`;
        if (!reported.has(key)) {
          reported.add(key);
          const what = overlaps(fp[i], fp[j]) ? 'overlaps' : 'leaves no commute time to/from';
          issues.push({ kind: 'conflict', itemId: fp[i].id, message: `“${fp[i].title}” ${what} “${fp[j].title}” (${humanDateTime(fp[j].start, now)})` });
        }
      }
    }
    if (intersect([{ start: fp[i].start, end: fp[i].end }], others).length) {
      issues.push({ kind: 'conflict', itemId: fp[i].id, message: `“${fp[i].title}” (${humanDateTime(fp[i].start, now)}) overlaps a busy event in your calendar` });
    } else if (intersect([outer(fp[i])], others).length) {
      issues.push({ kind: 'conflict', itemId: fp[i].id, message: `The commute for “${fp[i].title}” (${humanDateTime(fp[i].start, now)}) overlaps a busy event in your calendar` });
    }
  }

  for (const t of liveTasks) for (const w of t.warnings) issues.push({ kind: 'warning', itemId: t.id, message: w });
  for (const r of model.routines) for (const w of r.warnings) issues.push({ kind: 'warning', itemId: r.id, message: w });
  for (const o of model.occurrences) for (const w of o.warnings) issues.push({ kind: 'warning', itemId: o.id, message: w });
  for (const c of model.changes) issues.push({ kind: 'info', message: c });

  const ops = buildOps(model, events, { taskSlots, occurrenceSlots, demandById, routineBySeries, occById }, ctx);
  return { ops, issues, moves, taskSlots, occurrenceSlots, demands };
}

/**
 * When you change a routine's rules (new generation), its future sessions are regenerated –
 * except the ones you pinned: those stay and count towards their period.
 */
function keepOldSession(o: Occurrence, r: Routine | undefined): boolean {
  if (!r || r.deleted || r.meta.paused || o.placeholder) return false;
  return o.meta.locked;
}

/**
 * Start for an item the solver could not place: the allowed start (snapped to the slot grid, or one
 * of its exact starts) whose footprint overlaps `taken` the least. Ties keep `prefer` (where the
 * session already is), then the earliest. null when the item has no allowed window at all.
 */
export function fallbackStart(item: SchedItem, taken: Interval[], slotMin: number, prefer: number | null): number | null {
  const dur = item.durationMs;
  const fits = (s: number) => fitsWindows(item.allowed, s, s + dur);
  let cands: number[] = (item.exactStarts ?? []).filter(fits);
  if (!item.exactStarts?.length) {
    for (const w of item.allowed) {
      for (let s = ceilTo(w.start, slotMin); s + dur <= w.end; s += slotMin * MINUTE) cands.push(s);
    }
  }
  if (prefer != null && fits(prefer) && !cands.includes(prefer)) cands.push(prefer);
  if (!cands.length) return null;
  cands = [...new Set(cands)].sort((a, b) => a - b);
  const lo = cands[0] - (item.marginBeforeMs ?? 0);
  const hi = cands[cands.length - 1] + dur + (item.marginAfterMs ?? 0);
  const near = taken.filter((t) => t.end > lo && t.start < hi);
  let best: number | null = null;
  let bestScore = Infinity;
  for (const s of cands) {
    const f = footprint(item, s, s + dur);
    let score = 0;
    for (const t of near) score += Math.max(0, Math.min(f.end, t.end) - Math.max(f.start, t.start));
    if (score < bestScore || (score === bestScore && s === prefer)) {
      best = s;
      bestScore = score;
    }
  }
  return best;
}

/** True when [start, end) lies completely inside the (normalized) windows. */
function fitsWindows(windows: Interval[], start: number, end: number): boolean {
  return windows.some((w) => w.start <= start && w.end >= end);
}

// ---------------------------------------------------------------- event bodies & diff

interface Desired {
  taskSlots: Map<string, Slot | null>;
  occurrenceSlots: Map<string, Slot | null>;
  demandById: Map<string, { demand: Demand; routine: Routine }>;
  routineBySeries: Map<string, Routine>;
  occById: Map<string, Occurrence>;
}

function timed(slot: Slot, tz: string) {
  return {
    start: { dateTime: toRfc3339(slot.start), timeZone: tz },
    end: { dateTime: toRfc3339(slot.end), timeZone: tz },
  };
}

function allDay(day: Date) {
  return { start: { date: dateKey(day) }, end: { date: dateKey(addDays(day, 1)) } };
}

function privateProps(base: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined) out[k] = v;
  return out;
}

export function taskEventBody(task: Task, slot: Slot | null, ctx: PlanContext): GEvent {
  const placeholderDay = startOfDay(Math.max(ctx.now.getTime(), task.meta.notBefore?.getTime() ?? 0));
  const times = slot ? timed(slot, ctx.timeZone) : allDay(placeholderDay);
  const prefix = task.meta.status === 'done' ? '✓ ' : slot ? '' : '⚠ ';
  return {
    id: task.id,
    summary: prefix + task.title,
    description: serializeTask(task.notesRaw, task.meta, task.isHtml),
    ...times,
    colorId: colorForLabels(ctx.settings, task.meta.labels),
    transparency: slot ? 'opaque' : 'transparent',
    extendedProperties: {
      private: privateProps({
        [PROP.marker]: '1',
        [PROP.kind]: 'task',
        [PROP.slot]: slotSignature(times.start, times.end),
        [PROP.meta]: snapshot(task.meta),
        [PROP.created]: task.createdAt ? String(task.createdAt) : undefined,
      }),
    },
  };
}

export function masterEventBody(r: Routine, ctx: PlanContext): GEvent {
  const times = allDay(r.meta.from);
  return {
    id: r.id,
    summary: '🔁 ' + r.title,
    description: serializeRoutine(r.notesRaw, r.meta, r.isHtml),
    ...times,
    colorId: colorForLabels(ctx.settings, r.meta.labels),
    transparency: 'transparent',
    extendedProperties: {
      private: privateProps({
        [PROP.marker]: '1',
        [PROP.kind]: 'master',
        [PROP.series]: r.seriesId,
        [PROP.gen]: String(r.gen),
        [PROP.meta]: snapshot(r.meta),
        [PROP.created]: r.createdAt ? String(r.createdAt) : undefined,
      }),
    },
  };
}

export function occurrenceEventBody(
  d: Demand,
  r: Routine,
  existing: Occurrence | undefined,
  slot: Slot | null,
  ctx: PlanContext,
): GEvent {
  const meta = existing?.meta ?? { type: 'occurrence' as const, locked: false, status: 'open' as const };
  const times = slot ? timed(slot, ctx.timeZone) : allDay(startOfDay(Math.max(ctx.now.getTime(), d.domainStart.getTime())));
  const prefix = meta.status === 'done' ? '✓ ' : slot ? '' : '⚠ ';
  return {
    id: d.id,
    summary: prefix + r.title,
    description: serializeOccurrence(
      existing?.notesRaw ?? '',
      meta,
      { routineTitle: r.title, periodLabel: d.periodLabel, index: d.index, timesPerPeriod: r.meta.timesPerPeriod, masterDate: r.meta.from },
      existing?.isHtml ?? false,
    ),
    ...times,
    colorId: colorForLabels(ctx.settings, r.meta.labels),
    transparency: slot ? 'opaque' : 'transparent',
    extendedProperties: {
      private: privateProps({
        [PROP.marker]: '1',
        [PROP.kind]: 'occ',
        [PROP.series]: r.seriesId,
        [PROP.gen]: String(d.gen),
        [PROP.period]: d.periodKey,
        [PROP.index]: String(d.index),
        [PROP.slot]: slotSignature(times.start, times.end),
        [PROP.meta]: snapshot(meta),
      }),
    },
  };
}

function sameTime(a: GEvent['start'], b: GEvent['start']): boolean {
  if (!a || !b) return a === b;
  if (a.date || b.date) return (a.date ?? null) === (b.date ?? null) && !a.dateTime === !b.dateTime;
  return new Date(a.dateTime!).getTime() === new Date(b.dateTime!).getTime();
}

function sameDescription(current: string | undefined, desired: string | undefined): boolean {
  if ((current ?? '') === (desired ?? '')) return true;
  const a = parseDescription(current);
  const b = parseDescription(desired);
  return a.hasBlock && b.hasBlock && a.notes === b.notes && JSON.stringify(a.fields) === JSON.stringify(b.fields);
}

/** Fields of `desired` that differ from `current`; null if nothing to do. */
export function diffEvent(current: GEvent, desired: GEvent): Partial<GEvent> | null {
  const patch: Partial<GEvent> = {};
  if ((current.summary ?? '') !== (desired.summary ?? '')) patch.summary = desired.summary;
  if (!sameDescription(current.description, desired.description)) patch.description = desired.description;
  if (!sameTime(current.start, desired.start) || !sameTime(current.end, desired.end)) {
    // Explicitly clear the other representation: PATCH merges nested objects, and an event
    // with both `date` and `dateTime` is rejected when switching between all-day and timed.
    const full = (t: GEvent['start']) => (t?.date ? { date: t.date, dateTime: null, timeZone: null } : { dateTime: t?.dateTime, timeZone: t?.timeZone, date: null });
    patch.start = full(desired.start);
    patch.end = full(desired.end);
  }
  if (desired.colorId !== undefined && current.colorId !== desired.colorId) patch.colorId = desired.colorId;
  if ((current.transparency ?? 'opaque') !== (desired.transparency ?? 'opaque')) patch.transparency = desired.transparency;
  const cp = current.extendedProperties?.private ?? {};
  const dp = desired.extendedProperties?.private ?? {};
  const propsDiffer = Object.keys(dp).some((k) => cp[k] !== dp[k]) || (PROP.meta in cp && !(PROP.meta in dp));
  if (propsDiffer) {
    const merged: Record<string, string> = { ...cp, ...dp };
    if (!(PROP.meta in dp)) delete merged[PROP.meta];
    patch.extendedProperties = { private: merged };
  }
  return Object.keys(patch).length ? patch : null;
}

function describeOp(kind: string, title: string, slot: Slot | null, now: Date) {
  return `${kind} “${title}”${slot ? ` (${humanDateTime(slot.start, now)})` : ''}`;
}

function buildOps(model: Model, events: Map<string, GEvent>, d: Desired, ctx: PlanContext): Op[] {
  const ops: Op[] = [];
  const nowMs = ctx.now.getTime();

  const upsert = (kind: 'task' | 'master' | 'occ', body: GEvent, title: string, slot: Slot | null) => {
    const current = events.get(body.id);
    if (!current || current.status === 'cancelled') {
      ops.push({ type: 'insert', id: body.id, body, kind, label: describeOp('Create', title, slot, ctx.now) });
      return;
    }
    const patch = diffEvent(current, body);
    if (patch) ops.push({ type: 'patch', id: body.id, body: patch, kind, label: describeOp(patch.start ? 'Move' : 'Update', title, slot, ctx.now) });
  };

  // Tasks
  for (const t of model.tasks) {
    if (t.deleted) {
      if (events.has(t.id)) ops.push({ type: 'delete', id: t.id, kind: 'task', label: `Delete “${t.title}”` });
      continue;
    }
    const slot = d.taskSlots.has(t.id) ? d.taskSlots.get(t.id)! : null;
    upsert('task', taskEventBody(t, slot, ctx), t.title, slot);
  }

  // Routine masters
  for (const r of model.routines) {
    if (r.deleted) {
      if (events.has(r.id)) ops.push({ type: 'delete', id: r.id, kind: 'master', label: `Delete routine “${r.title}”` });
      continue;
    }
    upsert('master', masterEventBody(r, ctx), `🔁 ${r.title}`, null);
  }

  // Sessions skipped by the user in the app.
  for (const o of model.occurrences) {
    if (o.deleted && events.has(o.id) && events.get(o.id)!.status !== 'cancelled') {
      ops.push({ type: 'delete', id: o.id, kind: 'occ', label: `Skip “${o.title}” session (${humanDateTime(o.start, ctx.now)})` });
    }
  }

  // Existing sessions: update matched ones, delete future sessions of removed/changed routines.
  for (const o of d.occById.values()) {
    const match = d.demandById.get(o.id);
    if (!match) {
      const r = d.routineBySeries.get(o.seriesId);
      const sameGen = !!r && r.gen === o.gen;
      const future = o.start.getTime() >= nowMs || o.placeholder;
      if (!sameGen && future && o.meta.status !== 'done' && !keepOldSession(o, r)) ops.push({ type: 'delete', id: o.id, kind: 'occ', label: `Remove “${o.title}” session (${humanDateTime(o.start, ctx.now)})` });
      continue;
    }
    if (!d.occurrenceSlots.has(o.id)) continue; // e.g. frozen in the past and not re-planned
    const slot = d.occurrenceSlots.get(o.id)!;
    upsert('occ', occurrenceEventBody(match.demand, match.routine, o, slot, ctx), match.routine.title, slot);
  }

  // New sessions
  for (const [id, { demand, routine }] of d.demandById) {
    if (d.occById.has(id) || model.skipped.has(id)) continue;
    const slot = d.occurrenceSlots.get(id);
    if (!slot) continue; // not placeable now -> nothing to create
    ops.push({
      type: 'insert',
      id,
      kind: 'occ',
      body: occurrenceEventBody(demand, routine, undefined, slot, ctx),
      label: describeOp('Create', routine.title, slot, ctx.now),
    });
  }

  return ops;
}

/** Quick helper used by the UI: occurrences of a routine in time order. */
export function occurrencesOf(model: Model, routine: Routine): Occurrence[] {
  return model.occurrences.filter((o) => o.seriesId === routine.seriesId && !o.deleted).sort((a, b) => a.start.getTime() - b.start.getTime());
}
