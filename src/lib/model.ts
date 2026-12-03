/**
 * Build the in-memory planning model from raw Google Calendar events.
 *
 * - Events created by the app carry private extended properties (planner=1, kind, ...).
 * - Foreign events in the Planning calendar are fixed blockers, unless their
 *   description contains a "--- Planner ---" block, in which case they are
 *   adopted as tasks (lets you create tasks directly in Google Calendar).
 * - Manual changes made in Google Calendar are detected by comparing the event's
 *   time with the slot the app last wrote (plannerSlot).
 */
import type { GEvent, GEventDateTime, OccurrenceMeta, RoutineMeta, Settings, TaskMeta } from './types';
import {
  cleanTitle, defaultRoutineMeta, defaultTaskMeta, metaFromJson, parseDescription,
  readOccurrenceMeta, readRoutineMeta, readTaskMeta, routineSchedulingKey, taskSchedulingKey,
} from './metadata';
import { isStructuralChange, parseOccurrenceId } from './routines';
import { dateKey, formatDuration, humanDateTime, MINUTE, parseDateKey, startOfDay } from './time';

export const PROP = {
  marker: 'planner',
  kind: 'plannerKind',
  series: 'plannerSeries',
  gen: 'plannerGen',
  period: 'plannerPeriod',
  index: 'plannerIndex',
  slot: 'plannerSlot',
  meta: 'plannerMeta',
  created: 'plannerCreated',
} as const;

export interface Task {
  id: string;
  title: string;
  notes: string;
  notesRaw: string;
  isHtml: boolean;
  meta: TaskMeta;
  /** Current event slot. null for new tasks. */
  start: Date | null;
  end: Date | null;
  /** All-day placeholder for a task that could not be placed. */
  placeholder: boolean;
  createdAt: number;
  htmlLink?: string;
  isNew?: boolean;
  deleted?: boolean;
  /** Re-plan even though its slot is in the past / frozen. */
  forceReschedule?: boolean;
  /** Adopted from a foreign event. */
  adopted?: boolean;
  warnings: string[];
}

export interface Routine {
  id: string;
  seriesId: string;
  gen: number;
  title: string;
  notes: string;
  notesRaw: string;
  isHtml: boolean;
  meta: RoutineMeta;
  createdAt: number;
  htmlLink?: string;
  isNew?: boolean;
  deleted?: boolean;
  /** You just edited this routine: re-plan its unpinned, not-yet-started sessions now (ignores the freeze window). */
  forceReplan?: boolean;
  warnings: string[];
}

export interface Occurrence {
  id: string;
  seriesId: string;
  gen: number;
  periodKey: string;
  index: number;
  title: string;
  notesRaw: string;
  isHtml: boolean;
  meta: OccurrenceMeta;
  start: Date;
  end: Date;
  placeholder: boolean;
  htmlLink?: string;
  deleted?: boolean;
  warnings: string[];
}

export interface Blocker {
  id: string;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  /** Blocks time (opaque). */
  busy: boolean;
  htmlLink?: string;
}

export interface Model {
  tasks: Task[];
  routines: Routine[];
  occurrences: Occurrence[];
  blockers: Blocker[];
  /** Ids of sessions the user deleted (cancelled events) -> never recreated. */
  skipped: Set<string>;
  /** Human-readable notes about edits detected in Google Calendar. */
  changes: string[];
}

export function emptyModel(): Model {
  return { tasks: [], routines: [], occurrences: [], blockers: [], skipped: new Set(), changes: [] };
}

// ---------------------------------------------------------------- event time helpers

export function readEventTime(t: GEventDateTime | undefined): { date: Date; allDay: boolean } | null {
  if (!t) return null;
  if (t.dateTime) {
    const d = new Date(t.dateTime);
    return Number.isNaN(d.getTime()) ? null : { date: d, allDay: false };
  }
  if (t.date) {
    const d = parseDateKey(t.date);
    return d ? { date: d, allDay: true } : null;
  }
  return null;
}

/** Signature of an event's slot, stored as plannerSlot to detect manual moves. */
export function slotSignature(start: GEventDateTime | undefined, end: GEventDateTime | undefined): string {
  if (start?.date) return `D${start.date}/${end?.date ?? ''}`;
  const s = start?.dateTime ? new Date(start.dateTime).getTime() : NaN;
  const e = end?.dateTime ? new Date(end.dateTime).getTime() : NaN;
  return `T${s}/${e}`;
}

function parseSig(sig: string | undefined): { allDay: boolean; start: number; end: number } | null {
  if (!sig) return null;
  const m = /^T(-?\d+)\/(-?\d+)$/.exec(sig);
  if (m) return { allDay: false, start: Number(m[1]), end: Number(m[2]) };
  if (sig.startsWith('D')) return { allDay: true, start: NaN, end: NaN };
  return null;
}

const priv = (e: GEvent) => e.extendedProperties?.private ?? {};

// ---------------------------------------------------------------- build

export interface BuildOptions {
  settings: Settings;
  now: Date;
}

export function buildModel(events: Iterable<GEvent>, opts: BuildOptions): Model {
  const model = emptyModel();
  const { settings } = opts;

  for (const ev of events) {
    const p = priv(ev);
    const kind = p[PROP.kind];
    if (ev.status === 'cancelled') {
      if (kind === 'occ' || parseOccurrenceId(ev.id)) model.skipped.add(ev.id);
      continue;
    }
    const st = readEventTime(ev.start);
    const en = readEventTime(ev.end);
    if (!st || !en) continue;
    const ours = p[PROP.marker] === '1';
    if (ours && kind === 'settings') continue;

    if (ours && kind === 'master') {
      model.routines.push(readRoutine(ev, st.date, model));
      continue;
    }
    if (ours && kind === 'occ') {
      model.occurrences.push(readOccurrence(ev, st, en, settings, model));
      continue;
    }
    if (ours && kind === 'task') {
      model.tasks.push(readTask(ev, st, en, settings, model, false, opts.now));
      continue;
    }
    // Foreign event
    const parsed = parseDescription(ev.description);
    const type = (parsed.fields['type'] ?? 'task').toLowerCase();
    if (parsed.hasBlock && type === 'task' && !ev.recurringEventId) {
      model.tasks.push(readTask(ev, st, en, settings, model, true, opts.now));
      continue;
    }
    model.blockers.push({
      id: ev.id,
      title: ev.summary ?? '(busy)',
      start: st.date,
      end: en.date,
      allDay: st.allDay,
      busy: ev.transparency !== 'transparent',
      htmlLink: ev.htmlLink,
    });
  }

  model.tasks.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  model.routines.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  model.occurrences.sort((a, b) => a.start.getTime() - b.start.getTime());
  return model;
}

function readTask(
  ev: GEvent,
  st: { date: Date; allDay: boolean },
  en: { date: Date; allDay: boolean },
  settings: Settings,
  model: Model,
  adopted: boolean,
  now: Date,
): Task {
  const opts = { now };
  const p = priv(ev);
  const parsed = parseDescription(ev.description);
  const length = Math.max(5, Math.round((en.date.getTime() - st.date.getTime()) / MINUTE));
  const fallbackBase = metaFromJson<TaskMeta>(p[PROP.meta], 'task') ?? {
    ...defaultTaskMeta(st.allDay ? settings.defaultDurationMin : length),
    locked: adopted && !st.allDay, // a foreign event you placed yourself stays where it is unless you say otherwise
  };
  const { meta, warnings } = parsed.hasBlock ? readTaskMeta(parsed.fields, fallbackBase) : { meta: fallbackBase, warnings: [] as string[] };
  const title = cleanTitle(ev.summary);
  // You changed scheduling values in the description (compared with what the app last wrote):
  // treat it like an edit in the app and re-plan this task, even inside the freeze window.
  const snap = metaFromJson<TaskMeta>(p[PROP.meta], 'task');
  const editedInCalendar = !!snap && parsed.hasBlock && taskSchedulingKey(snap) !== taskSchedulingKey(meta);

  // Detect manual moves / resizes in Google Calendar.
  const stored = parseSig(p[PROP.slot]);
  const current = slotSignature(ev.start, ev.end);
  if (stored && p[PROP.slot] !== current && !st.allDay) {
    const moved = stored.allDay || stored.start !== st.date.getTime();
    const resized = !stored.allDay && stored.end - stored.start !== en.date.getTime() - st.date.getTime();
    if (resized || stored.allDay) {
      if (meta.durationMin !== length) {
        meta.durationMin = length;
        model.changes.push(`“${title}”: duration set to ${formatDuration(length)} (resized in Google Calendar)`);
      }
    }
    if (moved && settings.lockOnManualMove && !meta.locked && meta.status === 'open') {
      meta.locked = true;
      model.changes.push(`“${title}” pinned to ${humanDateTime(st.date, new Date())} (moved in Google Calendar)`);
    }
  }

  if (editedInCalendar && !meta.locked && meta.status === 'open') {
    model.changes.push(`“${title}” changed in Google Calendar – re-planned`);
  }

  return {
    id: ev.id,
    title,
    notes: parsed.notes,
    notesRaw: parsed.notesRaw,
    isHtml: parsed.isHtml,
    meta,
    start: st.date,
    end: st.allDay ? en.date : en.date,
    placeholder: st.allDay,
    forceReschedule: editedInCalendar && !meta.locked && meta.status === 'open' && (st.allDay || st.date.getTime() >= opts.now.getTime()) ? true : undefined,
    createdAt: Number(p[PROP.created]) || Date.parse(ev.created ?? '') || 0,
    htmlLink: ev.htmlLink,
    adopted,
    warnings: warnings.map((w) => `“${title}”: ${w}`),
  };
}

function readRoutine(ev: GEvent, masterDate: Date, model: Model): Routine {
  const p = priv(ev);
  const parsed = parseDescription(ev.description);
  const snap = metaFromJson<RoutineMeta>(p[PROP.meta], 'routine');
  const fallback = snap ?? defaultRoutineMeta(masterDate);
  const { meta, warnings } = parsed.hasBlock ? readRoutineMeta(parsed.fields, fallback) : { meta: fallback, warnings: [] as string[] };
  const title = cleanTitle(ev.summary);
  let gen = Number(p[PROP.gen]) || 0;

  // Moving the main entry to another day changes the routine's start date.
  if (dateKey(masterDate) !== dateKey(meta.from) && (!snap || dateKey(snap.from) === dateKey(meta.from))) {
    meta.from = startOfDay(masterDate);
    model.changes.push(`Routine “${title}” now starts ${dateKey(masterDate)} (main entry moved in Google Calendar)`);
  }
  const editedInCalendar = !!snap && routineSchedulingKey(snap) !== routineSchedulingKey(meta);
  if (snap && isStructuralChange(snap, meta)) {
    gen += 1;
    model.changes.push(`Routine “${title}” changed in Google Calendar – future sessions regenerated`);
  } else if (editedInCalendar) {
    model.changes.push(`Routine “${title}” changed in Google Calendar – sessions re-planned`);
  }
  return {
    id: ev.id,
    seriesId: p[PROP.series] || ev.id,
    gen,
    title,
    notes: parsed.notes,
    notesRaw: parsed.notesRaw,
    isHtml: parsed.isHtml,
    meta,
    createdAt: Number(p[PROP.created]) || Date.parse(ev.created ?? '') || 0,
    htmlLink: ev.htmlLink,
    forceReplan: editedInCalendar || undefined,
    warnings: warnings.map((w) => `Routine “${title}”: ${w}`),
  };
}

function readOccurrence(
  ev: GEvent,
  st: { date: Date; allDay: boolean },
  en: { date: Date; allDay: boolean },
  settings: Settings,
  model: Model,
): Occurrence {
  const p = priv(ev);
  const key = parseOccurrenceId(ev.id);
  const parsed = parseDescription(ev.description);
  const fallback = metaFromJson<OccurrenceMeta>(p[PROP.meta], 'occurrence') ?? { type: 'occurrence', locked: false, status: 'open' };
  const { meta, warnings } = parsed.hasBlock ? readOccurrenceMeta(parsed.fields, fallback) : { meta: fallback, warnings: [] as string[] };
  const title = cleanTitle(ev.summary);

  const stored = parseSig(p[PROP.slot]);
  if (stored && p[PROP.slot] !== slotSignature(ev.start, ev.end) && !st.allDay) {
    if (settings.lockOnManualMove && !meta.locked && meta.status === 'open') {
      meta.locked = true;
      model.changes.push(`“${title}” session pinned to ${humanDateTime(st.date, new Date())} (moved in Google Calendar)`);
    }
  }

  return {
    id: ev.id,
    seriesId: p[PROP.series] || key?.seriesId || '',
    gen: p[PROP.gen] !== undefined ? Number(p[PROP.gen]) : key?.gen ?? 0,
    periodKey: p[PROP.period] || key?.periodKey || '',
    index: p[PROP.index] !== undefined ? Number(p[PROP.index]) : key?.index ?? 0,
    title,
    notesRaw: parsed.notesRaw,
    isHtml: parsed.isHtml,
    meta,
    start: st.date,
    end: en.date,
    placeholder: st.allDay,
    htmlLink: ev.htmlLink,
    warnings: warnings.map((w) => `“${title}” session: ${w}`),
  };
}
