/**
 * Constraint-satisfaction scheduler.
 *
 * Hard constraints
 *  - items never overlap each other or fixed blocks (plus optional buffer); an item's
 *    commute margins (travel time before / after it) count as part of the item here
 *  - items sharing a label that has a break (e.g. Studies: 15 min) keep at least that much
 *    time between them (measured between their footprints, commute included)
 *  - items lie completely inside their allowed intervals (working hours, label
 *    windows, routine windows, period of a routine, "not before", ...)
 *  - an item with a hard deadline ends before it (whenever that is feasible at all)
 *  - sessions of the same routine respect a minimum gap in days
 *
 * Objective
 *  - every item starts as early as possible, in priority order
 *    (urgent+important, urgent, important, other; then earliest deadline).
 *
 * Algorithm
 *  1. Greedy: place items in priority order at their earliest feasible slot.
 *  2. Items that would miss their hard deadline – or would not fit inside their
 *     allowed windows at all (e.g. a lunch-break session whose window was taken
 *     by flexible work) – become "critical". We re-run: critical items are first
 *     reserved as late as possible (before their deadline / inside their window),
 *     everything else is placed greedily, and finally each critical item is
 *     pulled back to its earliest free slot. This repeats until no new misses
 *     appear (bounded). So higher-priority work only yields when that is the
 *     only way to make everything fit.
 *  3. A critical item that cannot meet its deadline at all is placed at its
 *     earliest slot and reported as late; items with no slot at all are
 *     reported as unplaced.
 * The procedure is deterministic: the same input always yields the same plan.
 */
import { type Interval, expand, expandBy, insert, normalize, subtract } from './intervals';
import { ceilTo, dayNumber, floorTo, fromDayNumber, MINUTE } from './time';

export interface SchedItem {
  id: string;
  durationMs: number;
  /** 0 = highest priority */
  rank: number;
  /** Allowed intervals for the whole item (normalized, already clipped to its earliest start/domain). */
  allowed: Interval[];
  /** Starts that are valid even when not aligned to the slot grid (e.g. fixed 07:05). */
  exactStarts?: number[];
  hardDeadline: number | null;
  softDeadline: number | null;
  /** Additional deadline used only for ordering (e.g. end of a routine's period). */
  orderDeadline?: number | null;
  /** Tie-breaker, e.g. creation time */
  order: number;
  /** Sessions sharing a key must start at least minDayGap calendar days apart. */
  group?: { key: string; minDayGap: number };
  /** Commute margin: time reserved right before / after the item (it must be free too, but may lie outside `allowed`). */
  marginBeforeMs?: number;
  marginAfterMs?: number;
  /** Per label (tag): minimum gap to every other item carrying the same tag. */
  breaks?: { tag: string; ms: number }[];
}

/** The time an item occupies including its commute margins. */
export function footprint(item: Pick<SchedItem, 'marginBeforeMs' | 'marginAfterMs'>, start: number, end: number): Interval {
  return { start: start - (item.marginBeforeMs ?? 0), end: end + (item.marginAfterMs ?? 0) };
}

export interface FixedBlock {
  /** Including commute margins. */
  start: number;
  end: number;
  /** Routine series key, so fixed sessions count towards the day gap. */
  group?: string;
  /** Tags (labels with a break) of this block, so new items keep their distance. */
  tags?: string[];
}

export interface Problem {
  slotMinutes: number;
  bufferMinutes: number;
  fixed: FixedBlock[];
  items: SchedItem[];
}

export interface Placement {
  start: number;
  end: number;
  /** Ends after its hard deadline */
  late: boolean;
  /** Ends after its soft deadline */
  softLate: boolean;
}

export interface Solution {
  placements: Map<string, Placement>;
  unplaced: string[];
  late: string[];
  /** Number of solver passes (for diagnostics/tests) */
  passes: number;
}

const cmpNum = (a: number | null | undefined, b: number | null | undefined) => {
  const x = a ?? Number.POSITIVE_INFINITY;
  const y = b ?? Number.POSITIVE_INFINITY;
  return x === y ? 0 : x < y ? -1 : 1;
};

const effDeadline = (i: SchedItem) => {
  const c = [i.softDeadline, i.hardDeadline, i.orderDeadline].filter((x): x is number => x != null);
  return c.length ? Math.min(...c) : null;
};

export function compareItems(a: SchedItem, b: SchedItem): number {
  return (
    a.rank - b.rank ||
    cmpNum(effDeadline(a), effDeadline(b)) ||
    cmpNum(a.hardDeadline, b.hardDeadline) ||
    cmpNum(a.allowed[0]?.start, b.allowed[0]?.start) ||
    a.order - b.order ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

class State {
  busy: Interval[];
  /** Footprints of everything carrying a tag (label with a break). */
  tagBusy = new Map<string, Interval[]>();
  groupDays = new Map<string, number[]>();
  placements = new Map<string, Placement>();
  constructor(
    fixed: FixedBlock[],
    readonly slotMinutes: number,
    readonly bufferMs: number,
  ) {
    this.busy = normalize(fixed);
    for (const f of fixed) if (f.group) this.addGroupDay(f.group, f.start);
    for (const f of fixed) for (const t of f.tags ?? []) this.tagBusy.set(t, [...(this.tagBusy.get(t) ?? []), { start: f.start, end: f.end }]);
    for (const [t, list] of this.tagBusy) this.tagBusy.set(t, normalize(list));
  }

  addGroupDay(key: string, start: number) {
    const arr = this.groupDays.get(key) ?? [];
    arr.push(dayNumber(start));
    this.groupDays.set(key, arr);
  }

  removeGroupDay(key: string, start: number) {
    const arr = this.groupDays.get(key);
    if (!arr) return;
    const i = arr.indexOf(dayNumber(start));
    if (i >= 0) arr.splice(i, 1);
  }

  place(item: SchedItem, start: number, end: number, flags: { late: boolean; softLate: boolean }) {
    this.busy = insert(this.busy, footprint(item, start, end));
    for (const b of item.breaks ?? []) this.tagBusy.set(b.tag, insert(this.tagBusy.get(b.tag) ?? [], footprint(item, start, end)));
    if (item.group) this.addGroupDay(item.group.key, start);
    this.placements.set(item.id, { start, end, ...flags });
  }

  unplace(item: SchedItem) {
    const p = this.placements.get(item.id);
    if (!p) return;
    this.busy = subtract(this.busy, [footprint(item, p.start, p.end)]);
    for (const b of item.breaks ?? []) {
      const list = this.tagBusy.get(b.tag);
      if (list) this.tagBusy.set(b.tag, subtract(list, [footprint(item, p.start, p.end)]));
    }
    if (item.group) this.removeGroupDay(item.group.key, p.start);
    this.placements.delete(item.id);
  }

  /**
   * Free intervals for an item's own time: allowed − (busy ± buffer ± its commute margins) − forbidden group days.
   * Busy time [s, e) rules out starts in (s − after − buffer − duration, e + before + buffer), so the margins stay free.
   */
  free(item: SchedItem): Interval[] {
    let allowed = item.allowed;
    if (item.group && item.group.minDayGap > 0) {
      const days = this.groupDays.get(item.group.key) ?? [];
      if (days.length) {
        const g = item.group.minDayGap;
        const forbidden = normalize(
          days.map((d) => ({ start: fromDayNumber(d - g + 1).getTime(), end: fromDayNumber(d + g).getTime() })),
        );
        allowed = subtract(allowed, forbidden);
      }
    }
    const before = item.marginBeforeMs ?? 0;
    const after = item.marginAfterMs ?? 0;
    let busy = before || after ? expandBy(this.busy, this.bufferMs + after, this.bufferMs + before) : expand(this.busy, this.bufferMs);
    // Same-label breaks: keep `ms` between this item's footprint and others with the label.
    for (const b of item.breaks ?? []) {
      const list = this.tagBusy.get(b.tag);
      if (list?.length && b.ms > this.bufferMs) busy = normalize([...busy, ...expandBy(list, b.ms + after, b.ms + before)]);
    }
    return subtract(allowed, busy);
  }
}

function earliestSlot(state: State, item: SchedItem, deadline: number | null): { start: number; end: number } | null {
  const exact = new Set(item.exactStarts ?? []);
  for (const iv of state.free(item)) {
    const s = exact.has(iv.start) ? iv.start : ceilTo(iv.start, state.slotMinutes);
    const e = s + item.durationMs;
    if (deadline != null && e > deadline) {
      if (iv.start + item.durationMs > deadline) return null; // later intervals start even later
      continue;
    }
    if (e <= iv.end) return { start: s, end: e };
  }
  return null;
}

function latestSlot(state: State, item: SchedItem, deadline: number = Number.POSITIVE_INFINITY): { start: number; end: number } | null {
  const exact = new Set(item.exactStarts ?? []);
  const free = state.free(item);
  for (let i = free.length - 1; i >= 0; i--) {
    const iv = free[i];
    const limit = Math.min(iv.end, deadline);
    if (limit - iv.start < item.durationMs) continue;
    let s = floorTo(limit - item.durationMs, state.slotMinutes);
    if (s < iv.start) {
      if (exact.has(iv.start)) s = iv.start;
      else continue;
    }
    return { start: s, end: s + item.durationMs };
  }
  return null;
}

function flags(item: SchedItem, end: number) {
  return {
    late: item.hardDeadline != null && end > item.hardDeadline,
    softLate: item.softDeadline != null && end > item.softDeadline,
  };
}

function attempt(problem: Problem, critical: Set<string>): { state: State; misses: string[]; unplaced: string[] } {
  const state = new State(problem.fixed, problem.slotMinutes, problem.bufferMinutes * MINUTE);
  const sorted = [...problem.items].sort(compareItems);
  const reserved: SchedItem[] = [];
  const infeasible: SchedItem[] = [];
  const unplaced: string[] = [];

  // Phase 1: reserve critical items as late as possible (latest deadline first).
  const deadlineOf = (i: SchedItem) => i.hardDeadline ?? i.allowed[i.allowed.length - 1]?.end ?? null;
  const crit = sorted
    .filter((i) => critical.has(i.id))
    .sort((a, b) => cmpNum(deadlineOf(b), deadlineOf(a)) || compareItems(a, b));
  for (const item of crit) {
    const slot = latestSlot(state, item, item.hardDeadline ?? undefined);
    if (slot) {
      state.place(item, slot.start, slot.end, flags(item, slot.end));
      reserved.push(item);
    } else infeasible.push(item);
  }

  // Phase 2: everything else, greedy earliest in priority order.
  const greedy = () => {
    const misses: string[] = [];
    const failed: string[] = [];
    for (const item of sorted) {
      if (critical.has(item.id)) continue;
      const slot = earliestSlot(state, item, item.hardDeadline);
      if (slot) {
        state.place(item, slot.start, slot.end, flags(item, slot.end));
        continue;
      }
      misses.push(item.id);
      if (item.hardDeadline != null) {
        const late = earliestSlot(state, item, null);
        if (late) state.place(item, late.start, late.end, flags(item, late.end));
        else failed.push(item.id);
      } else failed.push(item.id);
    }
    return { misses, failed };
  };
  let result = greedy();

  // Phase 3: pull reserved critical items as early as possible (priority order).
  for (const item of [...reserved].sort(compareItems)) {
    state.unplace(item);
    const slot = earliestSlot(state, item, item.hardDeadline);
    // Its reserved slot is always still free, so this cannot fail; guard anyway.
    const s = slot ?? latestSlot(state, item, item.hardDeadline ?? undefined);
    if (s) state.place(item, s.start, s.end, flags(item, s.end));
    else unplaced.push(item.id);
  }

  // Phase 4: re-place the non-critical items so they close gaps the critical ones left behind.
  if (reserved.length) {
    for (const item of sorted) if (!critical.has(item.id)) state.unplace(item);
    result = greedy();
  }
  unplaced.push(...result.failed);

  // Phase 5: critical items that cannot meet their deadline: earliest slot, flagged late.
  for (const item of infeasible.sort(compareItems)) {
    const slot = earliestSlot(state, item, null);
    if (slot) state.place(item, slot.start, slot.end, flags(item, slot.end));
    else unplaced.push(item.id);
  }

  return { state, misses: result.misses, unplaced };
}

const MAX_PASSES = 60;

export function solve(problem: Problem): Solution {
  const critical = new Set<string>();
  const maxPasses = Math.min(MAX_PASSES, problem.items.length + 1);
  let result = attempt(problem, critical);
  let passes = 1;
  while (passes < maxPasses) {
    const newly = result.misses.filter((id) => !critical.has(id));
    if (!newly.length) break;
    newly.forEach((id) => critical.add(id));
    result = attempt(problem, critical);
    passes++;
  }
  const late = [...result.state.placements.entries()].filter(([, p]) => p.late).map(([id]) => id);
  return { placements: result.state.placements, unplaced: result.unplaced, late, passes };
}
