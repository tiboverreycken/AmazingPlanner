/**
 * PlannerService: the app's brain, independent of React.
 *
 *   Google Calendar ──fetch──▶ events ──buildModel──▶ model ──computePlan──▶ ops ──apply──▶ Google Calendar
 *
 * Every user action edits a copy of the model and runs the same pipeline, so
 * the calendar always reflects a complete, consistent plan.
 */
import type { CalendarApi } from '../google/calendarApi';
import { ApiError, isAuthError } from '../google/calendarApi';
import type { Interval } from '../lib/intervals';
import { defaultRoutineMeta, defaultTaskMeta, MAX_TIME_ADJUST_MIN, normalizeCommute, normalizeEnergy, normalizeTimeLog, normalizeRoutineMeta, routineSchedulingKey, taskSchedulingKey } from '../lib/metadata';
import { buildModel, emptyModel, type Model, type Occurrence, type Routine, type Task } from '../lib/model';
import { computePlan, type Issue, type Op, type PlanContext } from '../lib/planner';
import { isStructuralChange, randomId, type Demand } from '../lib/routines';
import { PROP } from '../lib/model';
import { calendarDescription, defaultLabelBreak, defaultSettings, newLabelId, parseSettingsFromDescription, sanitizeSettings, settingsFromProps, settingsToProps } from '../lib/settings';
import { addDays, browserTimeZone, MINUTE, startOfDay, startOfWeek } from '../lib/time';
import type { GCalendarListEntry, GEvent, Label, RoutineMeta, Settings, Status } from '../lib/types';

export type Phase = 'idle' | 'loading' | 'ready' | 'auth' | 'error';

export interface LogEntry {
  at: Date;
  text: string;
  kind: 'info' | 'move' | 'error' | 'change';
}

export interface ServiceState {
  phase: Phase;
  busy: boolean;
  user: string | null;
  calendarId: string | null;
  calendarName: string;
  calendars: GCalendarListEntry[];
  settings: Settings;
  model: Model;
  issues: Issue[];
  demands: Demand[];
  log: LogEntry[];
  lastSync: Date | null;
  error: string | null;
  /** Busy times from other calendars (for display). */
  extraBusy: Interval[];
}

export interface TaskInput {
  id?: string;
  title: string;
  notes?: string;
  durationMin: number;
  softDeadline?: Date | null;
  hardDeadline?: Date | null;
  notBefore?: Date | null;
  /** When set the task is pinned at this time. */
  fixedStart?: Date | null;
  urgent?: boolean;
  important?: boolean;
  labels?: string[];
  status?: Status;
  /** 0-100, null = not rated. */
  energy?: number | null;
  /** Travel time reserved before / after the task (minutes). */
  commuteBeforeMin?: number;
  commuteAfterMin?: number;
  /** With status 'done': it is not finished – a follow-up is needed (statistics only). */
  continued?: boolean;
}

export interface RoutineInput {
  id?: string;
  title: string;
  notes?: string;
  meta: RoutineMeta;
}

export interface ServiceOptions {
  api: CalendarApi;
  calendarName?: string;
  clock?: () => Date;
  timeZone?: string;
}

type Listener = (s: ServiceState) => void;

export class PlannerService {
  readonly api: CalendarApi;
  private readonly clock: () => Date;
  private readonly timeZone: string;
  private state: ServiceState;
  private listeners = new Set<Listener>();
  private events = new Map<string, GEvent>();
  private extraBusy: Interval[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  /** Hidden all-day event holding the settings (private extended properties). */
  private settingsEventId: string | null = null;
  private lastCreated = 0;

  constructor(opts: ServiceOptions) {
    this.api = opts.api;
    this.clock = opts.clock ?? (() => new Date());
    this.timeZone = opts.timeZone ?? browserTimeZone();
    this.state = {
      phase: 'idle',
      busy: false,
      user: null,
      calendarId: null,
      calendarName: opts.calendarName?.trim() || 'Planning',
      calendars: [],
      settings: defaultSettings(),
      model: emptyModel(),
      issues: [],
      demands: [],
      log: [],
      lastSync: null,
      error: null,
      extraBusy: [],
    };
  }

  // ------------------------------------------------------------------ store

  getState = (): ServiceState => this.state;

  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private set(patch: Partial<ServiceState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l(this.state);
  }

  private log(text: string, kind: LogEntry['kind'] = 'info') {
    const entry = { at: this.clock(), text, kind };
    this.set({ log: [entry, ...this.state.log].slice(0, 200) });
  }

  /** Serialize all work so syncs and edits never interleave. */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      this.set({ busy: true });
      try {
        return await job();
      } catch (e) {
        this.handleError(e);
        throw e;
      } finally {
        this.set({ busy: false });
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private handleError(e: unknown) {
    if (isAuthError(e)) {
      this.set({ phase: 'auth', error: 'Your Google session expired. Reconnect to continue.' });
      return;
    }
    const msg = e instanceof Error ? e.message : String(e);
    this.set({ error: msg, phase: this.state.calendarId ? 'ready' : 'error' });
    this.log(msg, 'error');
  }

  // ------------------------------------------------------------------ lifecycle

  /** Find (or create) the Planning calendar, load settings, sync. */
  init(): Promise<void> {
    return this.enqueue(async () => {
      this.set({ phase: 'loading', error: null });
      const user = await this.api.whoAmI();
      const calendars = await this.api.listCalendars();
      const name = this.state.calendarName.toLowerCase();
      let cal: GCalendarListEntry | undefined = calendars.find(
        (c) => c.summary?.trim().toLowerCase() === name && (c.accessRole === 'owner' || c.accessRole === 'writer'),
      );
      if (!cal) {
        const created = await this.api.createCalendar({
          summary: this.state.calendarName,
          description: calendarDescription(),
          timeZone: this.timeZone,
        });
        cal = { ...created, accessRole: 'owner' };
        calendars.push(cal);
        this.log(`Created the “${this.state.calendarName}” calendar in your Google account`);
      }
      const full = await this.api.getCalendar(cal.id);
      const legacy = parseSettingsFromDescription(full.description);
      const stored = await this.loadSettingsEvent(cal.id);
      let settings: Settings;
      if (stored) {
        settings = stored;
      } else {
        // First run, or settings still in the calendar description (older versions): move them to the settings event.
        settings = legacy.settings;
        await this.writeSettingsEvent(cal.id, settings);
      }
      const desired = calendarDescription(legacy.userText);
      if ((legacy.found || !stored) && (full.description ?? '') !== desired) {
        await this.api.patchCalendar(cal.id, { description: desired });
      }
      this.set({ user, calendarId: cal.id, calendars, settings });
      await this.syncNow();
      this.set({ phase: 'ready', error: null });
    });
  }

  /** Fetch everything from Google, re-plan and write changes back. */
  sync(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.state.calendarId) throw new Error('Not connected');
      await this.syncNow();
      if (this.state.phase !== 'ready') this.set({ phase: 'ready', error: null });
    });
  }

  private async syncNow() {
    await this.fetchAll();
    const model = buildModel(this.events.values(), { settings: this.state.settings, now: this.clock() });
    await this.planAndApply(model);
    this.set({ lastSync: this.clock(), error: null });
  }

  private async fetchAll() {
    const cal = this.state.calendarId!;
    const s = this.state.settings;
    const now = this.clock();
    const windowStart = addDays(startOfWeek(now, s.weekStartsOn), -7);
    const windowEnd = addDays(startOfDay(now), Math.max(s.searchDays, s.horizonDays + 32) + 7);
    const [masters, tasks, windowEvents] = await Promise.all([
      this.api.listEvents(cal, { privateExtendedProperty: ['plannerKind=master'], showDeleted: true }),
      this.api.listEvents(cal, { privateExtendedProperty: ['plannerKind=task'], timeMin: windowStart.toISOString() }),
      this.api.listEvents(cal, { timeMin: windowStart.toISOString(), timeMax: windowEnd.toISOString(), showDeleted: true, singleEvents: true }),
    ]);
    const map = new Map<string, GEvent>();
    for (const e of [...windowEvents, ...tasks, ...masters]) map.set(e.id, e);
    this.events = map;
    const busyIds = s.busyCalendarIds.filter((id) => id !== cal);
    this.extraBusy = busyIds.length ? await this.api.freeBusy(busyIds, now, windowEnd) : [];
    this.set({ extraBusy: this.extraBusy });
  }

  private ctx(): PlanContext {
    return { settings: this.state.settings, now: this.clock(), extraBusy: this.extraBusy, timeZone: this.timeZone };
  }

  private async planAndApply(model: Model) {
    const plan = computePlan(model, this.events, this.ctx());
    for (const i of plan.issues) if (i.kind === 'info') this.log(i.message, "change");
    const errors = await this.applyOps(plan.ops);
    for (const m of plan.moves) this.log(m, 'move');
    const rebuilt = buildModel(this.events.values(), { settings: this.state.settings, now: this.clock() });
    // Keep "unsaved" deletions out, keep skipped info.
    for (const id of model.skipped) rebuilt.skipped.add(id);
    this.set({
      model: rebuilt,
      issues: plan.issues.filter((i) => i.kind !== 'info'),
      demands: plan.demands,
    });
    if (errors.length) throw errors[0];
  }

  private async applyOps(ops: Op[]): Promise<Error[]> {
    const cal = this.state.calendarId!;
    const errors: Error[] = [];
    // Deletes first (they free slots), then patches, then inserts. Small parallelism.
    const order = { delete: 0, patch: 1, insert: 2 } as const;
    const sorted = [...ops].sort((a, b) => order[a.type] - order[b.type]);
    const run = async (op: Op) => {
      try {
        if (op.type === 'insert') {
          const ev = await this.api.insertEvent(cal, op.body);
          this.events.set(ev.id, ev);
        } else if (op.type === 'patch') {
          const ev = await this.api.patchEvent(cal, op.id, op.body);
          this.events.set(ev.id, ev);
        } else {
          await this.api.deleteEvent(cal, op.id);
          const cur = this.events.get(op.id);
          if (cur) this.events.set(op.id, { ...cur, status: 'cancelled' });
        }
      } catch (e) {
        if (isAuthError(e)) throw e;
        if (e instanceof ApiError && e.status === 409 && op.type === 'insert') return; // id taken (e.g. deleted session) – skip
        if (e instanceof ApiError && e.status === 404 && op.type === 'patch') {
          this.events.delete(op.id); // deleted meanwhile in Google Calendar
          return;
        }
        errors.push(new Error(`${op.label}: ${(e as Error).message}`));
      }
    };
    const CONCURRENCY = 4;
    for (let i = 0; i < sorted.length; i += CONCURRENCY) {
      await Promise.all(sorted.slice(i, i + CONCURRENCY).map(run));
    }
    const ok = ops.length - errors.length;
    if (ok > 0 && ok <= 3) for (const op of sorted) if (op.type !== 'patch' || !op.body.start) this.log(op.label);
    if (ok > 3) this.log(`Saved ${ok} changes to Google Calendar`);
    return errors;
  }

  /** Apply an in-memory edit to a copy of the model, then re-plan and save. */
  private mutate(edit: (m: Model) => void): Promise<void> {
    return this.enqueue(async () => {
      if (!this.state.calendarId) throw new Error('Not connected');
      const m = cloneModel(this.state.model);
      edit(m);
      await this.planAndApply(m);
    });
  }

  /** Strictly increasing creation time: keeps equal-priority work in creation order. */
  private nextCreated(): number {
    this.lastCreated = Math.max(this.clock().getTime(), this.lastCreated + 1);
    return this.lastCreated;
  }

  // ------------------------------------------------------------------ settings event

  private async loadSettingsEvent(cal: string): Promise<Settings | null> {
    const found = (await this.api.listEvents(cal, { privateExtendedProperty: [`${PROP.kind}=settings`] })).filter((e) => e.status !== 'cancelled');
    if (!found.length) return null;
    // Several (e.g. two tabs raced on first run): the most recently updated one wins.
    found.sort((a, b) => Date.parse(b.updated ?? '') - Date.parse(a.updated ?? ''));
    const ev = found[0];
    this.settingsEventId = ev.id;
    return settingsFromProps(ev.extendedProperties?.private) ?? defaultSettings();
  }

  private async writeSettingsEvent(cal: string, settings: Settings): Promise<void> {
    const priv = { [PROP.marker]: '1', [PROP.kind]: 'settings', ...settingsToProps(settings) };
    if (this.settingsEventId) {
      try {
        const ev = await this.api.patchEvent(cal, this.settingsEventId, { extendedProperties: { private: priv } });
        if (ev.status !== 'cancelled') return;
      } catch (e) {
        if (!(e instanceof ApiError && (e.status === 404 || e.status === 410))) throw e;
      }
    }
    const ev = await this.api.insertEvent(cal, {
      id: randomId(26),
      summary: 'Planner settings',
      description: 'Planner stores its settings in this event. Change them in the Planner app; please do not delete it.',
      start: { date: '2000-01-01' },
      end: { date: '2000-01-02' },
      transparency: 'transparent',
      extendedProperties: { private: priv },
    });
    this.settingsEventId = ev.id;
  }

  // ------------------------------------------------------------------ tasks

  saveTask(input: TaskInput): Promise<string> {
    const title = input.title.trim();
    if (!title) return Promise.reject(new Error('Title is required'));
    if (!(input.durationMin > 0) || input.durationMin > 24 * 60) return Promise.reject(new Error('Duration must be between 1 minute and 24 hours'));
    const id = input.id ?? randomId(24);
    return this.mutate((m) => {
      const fixed = input.fixedStart ?? null;
      let t = m.tasks.find((x) => x.id === id);
      if (!t) {
        t = {
          id,
          title,
          notes: '',
          notesRaw: '',
          isHtml: false,
          meta: defaultTaskMeta(input.durationMin),
          start: null,
          end: null,
          placeholder: false,
          createdAt: this.nextCreated(),
          isNew: true,
          warnings: [],
        };
        m.tasks.push(t);
      }
      t.title = title;
      if (input.notes !== undefined && input.notes !== t.notes) {
        t.notes = input.notes;
        t.notesRaw = input.notes;
        t.isHtml = false;
      }
      const before = taskSchedulingKey(t.meta);
      t.meta = {
        ...t.meta,
        durationMin: Math.round(input.durationMin),
        softDeadline: input.softDeadline !== undefined ? input.softDeadline : t.meta.softDeadline,
        hardDeadline: input.hardDeadline !== undefined ? input.hardDeadline : t.meta.hardDeadline,
        notBefore: input.notBefore !== undefined ? input.notBefore : t.meta.notBefore,
        urgent: input.urgent ?? t.meta.urgent,
        important: input.important ?? t.meta.important,
        labels: input.labels ?? t.meta.labels,
        status: input.status ?? t.meta.status,
        energy: input.energy !== undefined ? normalizeEnergy(input.energy) : t.meta.energy,
        commuteBeforeMin: input.commuteBeforeMin !== undefined ? normalizeCommute(input.commuteBeforeMin) : t.meta.commuteBeforeMin ?? 0,
        commuteAfterMin: input.commuteAfterMin !== undefined ? normalizeCommute(input.commuteAfterMin) : t.meta.commuteAfterMin ?? 0,
      };
      t.meta.continued = t.meta.status === 'done' && (input.continued ?? (input.status === undefined ? !!t.meta.continued : false));
      const wasLocked = t.meta.locked;
      if (input.fixedStart !== undefined) {
        if (fixed) {
          t.meta.locked = true;
          t.start = fixed;
          t.end = new Date(fixed.getTime() + t.meta.durationMin * MINUTE);
          t.placeholder = false;
        } else {
          t.meta.locked = false;
        }
      }
      // Your edit wins over the freeze window: re-plan this task if you changed how it should be
      // scheduled (or unpinned it), unless it has already started.
      if (!t.isNew && (before !== taskSchedulingKey(t.meta) || (wasLocked && !t.meta.locked))) this.replanEdited(t);
    }).then(() => id);
  }

  private editTask(id: string, f: (t: Task) => void) {
    return this.mutate((m) => {
      const t = m.tasks.find((x) => x.id === id);
      if (!t) throw new Error('Task not found (it may have been deleted in Google Calendar)');
      f(t);
    });
  }

  deleteTask(id: string) {
    return this.editTask(id, (t) => {
      t.deleted = true;
    });
  }

  /** `continued`: done for now, but not finished – you'll plan a follow-up (statistics only). */
  setTaskDone(id: string, done: boolean, continued = false) {
    return this.editTask(id, (t) => {
      t.meta = { ...t.meta, status: done ? 'done' : 'open', continued: done && continued };
      if (!done) t.forceReschedule = !t.meta.locked;
    });
  }

  /**
   * Statistics only: log that the task took `deltaMin` minutes more (+) or less (−) than planned
   * (a disruption, a break, finishing early …). The plan itself never changes.
   */
  adjustTaskTime(id: string, deltaMin: number) {
    const d = Math.round(deltaMin);
    if (!d || Math.abs(d) > MAX_TIME_ADJUST_MIN) return Promise.reject(new Error('Adjust by 1 minute up to 12 hours'));
    return this.editTask(id, (t) => {
      t.meta = { ...t.meta, timeLog: normalizeTimeLog([...(t.meta.timeLog ?? []), d]) };
    });
  }

  /** Remove one logged adjustment (by position), e.g. a mis-tap. */
  removeTaskTimeEntry(id: string, index: number) {
    return this.editTask(id, (t) => {
      const log = [...(t.meta.timeLog ?? [])];
      if (index < 0 || index >= log.length) throw new Error('That entry no longer exists');
      log.splice(index, 1);
      t.meta = { ...t.meta, timeLog: log };
    });
  }

  /** Plan a (missed / frozen) task again from now on. */
  rescheduleTask(id: string) {
    return this.editTask(id, (t) => {
      t.meta = { ...t.meta, locked: false, status: 'open', continued: false };
      t.forceReschedule = true;
    });
  }

  setTaskLocked(id: string, locked: boolean) {
    return this.editTask(id, (t) => {
      const wasLocked = t.meta.locked;
      t.meta = { ...t.meta, locked: locked && !!t.start && !t.placeholder };
      if (wasLocked && !t.meta.locked) this.replanEdited(t);
    });
  }

  /** Mark a task you just edited for re-planning now (ignores the freeze window) unless it already started. */
  private replanEdited(t: Task) {
    if (t.meta.locked || t.meta.status !== 'open') return;
    if (!t.start || t.placeholder || t.start.getTime() >= this.clock().getTime()) t.forceReschedule = true;
  }

  /**
   * Move a task to a new start (drag & drop in the week view). Moving is an explicit choice,
   * so the task is pinned there: re-planning never moves it again until you unpin it.
   */
  moveTask(id: string, start: Date, durationMin?: number) {
    if (durationMin !== undefined && (!(durationMin > 0) || durationMin > 24 * 60)) return Promise.reject(new Error('Duration must be between 1 minute and 24 hours'));
    return this.editTask(id, (t) => {
      const dur = Math.round(durationMin ?? t.meta.durationMin);
      t.meta = { ...t.meta, locked: true, durationMin: dur };
      t.start = start;
      t.end = new Date(start.getTime() + dur * MINUTE);
      t.placeholder = false;
      t.forceReschedule = false;
    });
  }

  /** Change only the duration (resize). A pinned task keeps its start; a flexible one may be re-planned. */
  setTaskDuration(id: string, durationMin: number) {
    if (!(durationMin > 0) || durationMin > 24 * 60) return Promise.reject(new Error('Duration must be between 1 minute and 24 hours'));
    return this.editTask(id, (t) => {
      t.meta = { ...t.meta, durationMin: Math.round(durationMin) };
      if (t.start && !t.placeholder) t.end = new Date(t.start.getTime() + t.meta.durationMin * MINUTE);
    });
  }

  setTaskPriority(id: string, urgent: boolean, important: boolean) {
    return this.editTask(id, (t) => {
      if (t.meta.urgent === urgent && t.meta.important === important) return;
      t.meta = { ...t.meta, urgent, important };
      this.replanEdited(t);
    });
  }

  // ------------------------------------------------------------------ routines

  saveRoutine(input: RoutineInput): Promise<string> {
    const title = input.title.trim();
    if (!title) return Promise.reject(new Error('Title is required'));
    const meta = normalizeRoutineMeta(input.meta);
    const id = input.id ?? randomId(24);
    return this.mutate((m) => {
      let r = m.routines.find((x) => x.id === id);
      if (!r) {
        r = {
          id,
          seriesId: randomId(10),
          gen: 0,
          title,
          notes: '',
          notesRaw: '',
          isHtml: false,
          meta,
          createdAt: this.nextCreated(),
          isNew: true,
          warnings: [],
        };
        m.routines.push(r);
      } else {
        if (isStructuralChange(r.meta, meta)) r.gen += 1;
        // Your edit applies to the routine's unpinned, not-yet-started sessions right away.
        if (routineSchedulingKey(r.meta) !== routineSchedulingKey(meta)) r.forceReplan = true;
      }
      r.title = title;
      r.meta = meta;
      if (input.notes !== undefined && input.notes !== r.notes) {
        r.notes = input.notes;
        r.notesRaw = input.notes;
        r.isHtml = false;
      }
    }).then(() => id);
  }

  private editRoutine(id: string, f: (r: Routine) => void) {
    return this.mutate((m) => {
      const r = m.routines.find((x) => x.id === id);
      if (!r) throw new Error('Routine not found');
      f(r);
    });
  }

  deleteRoutine(id: string) {
    return this.editRoutine(id, (r) => {
      r.deleted = true;
    });
  }

  setRoutinePaused(id: string, paused: boolean) {
    return this.editRoutine(id, (r) => {
      if (r.meta.paused === paused) return;
      r.meta = { ...r.meta, paused };
      r.gen += 1;
    });
  }

  private editOccurrence(id: string, f: (o: Occurrence, m: Model) => void) {
    return this.mutate((m) => {
      const o = m.occurrences.find((x) => x.id === id);
      if (!o) throw new Error('Session not found');
      f(o, m);
    });
  }

  setOccurrenceDone(id: string, done: boolean) {
    return this.editOccurrence(id, (o) => {
      o.meta = { ...o.meta, status: done ? 'done' : 'open' };
    });
  }

  setOccurrenceLocked(id: string, locked: boolean) {
    return this.editOccurrence(id, (o) => {
      o.meta = { ...o.meta, locked };
    });
  }

  /** Move/resize one session (drag & drop). It is pinned at the new time; the routine re-plans around it. */
  moveOccurrence(id: string, start: Date, end: Date) {
    if (end <= start) return Promise.reject(new Error('A session must end after it starts'));
    return this.editOccurrence(id, (o) => {
      o.start = start;
      o.end = end;
      o.placeholder = false;
      o.meta = { ...o.meta, locked: true };
    });
  }

  /** Skip one session: deleted and never recreated. */
  skipOccurrence(id: string) {
    return this.editOccurrence(id, (o, m) => {
      o.deleted = true;
      m.skipped.add(id);
    });
  }

  // ------------------------------------------------------------------ settings & labels

  saveSettings(next: Settings): Promise<void> {
    return this.enqueue(async () => {
      const cal = this.state.calendarId;
      if (!cal) throw new Error('Not connected');
      const clean = sanitizeSettings(next);
      const prev = this.state.settings;
      await this.writeSettingsEvent(cal, clean);
      this.set({ settings: clean });
      this.log('Settings saved');
      // Busy calendars or the planning window changed -> refetch; otherwise re-plan from cache.
      const refetch =
        JSON.stringify(prev.busyCalendarIds) !== JSON.stringify(clean.busyCalendarIds) ||
        prev.searchDays !== clean.searchDays ||
        prev.horizonDays !== clean.horizonDays ||
        prev.weekStartsOn !== clean.weekStartsOn;
      if (refetch) await this.syncNow();
      else await this.planAndApply(relabel(cloneModel(this.state.model), prev.labels, clean.labels));
    });
  }

  addLabel(name: string, colorId: string, window: Label['window'] = null) {
    const n = name.trim().replace(/,/g, ' ');
    if (!n) return Promise.reject(new Error('Label name is required'));
    if (this.state.settings.labels.some((l) => l.name.toLowerCase() === n.toLowerCase())) return Promise.reject(new Error(`Label “${n}” already exists`));
    return this.saveSettings({ ...this.state.settings, labels: [...this.state.settings.labels, { id: newLabelId(), name: n, colorId, window, breakMin: defaultLabelBreak(n) }] });
  }

  updateLabel(id: string, patch: Partial<Omit<Label, 'id'>>) {
    const labels = this.state.settings.labels.map((l) => (l.id === id ? { ...l, ...patch, name: (patch.name ?? l.name).trim().replace(/,/g, ' ') } : l));
    const dupe = labels.find((l, i) => labels.findIndex((x) => x.name.toLowerCase() === l.name.toLowerCase()) !== i);
    if (dupe) return Promise.reject(new Error(`Label “${dupe.name}” already exists`));
    return this.saveSettings({ ...this.state.settings, labels });
  }

  deleteLabel(id: string) {
    return this.saveSettings({ ...this.state.settings, labels: this.state.settings.labels.filter((l) => l.id !== id) });
  }

  /**
   * Read-only: every item in [from, to) for statistics (also the past, which normal syncs don't load).
   * Routine main entries come from the last sync so sessions know their routine.
   */
  async loadRange(from: Date, to: Date): Promise<Model> {
    const cal = this.state.calendarId;
    if (!cal) throw new Error('Not connected');
    const events = await this.api.listEvents(cal, { timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: true });
    const map = new Map<string, GEvent>();
    for (const e of this.events.values()) if (e.extendedProperties?.private?.[PROP.kind] === 'master') map.set(e.id, e);
    for (const e of events) map.set(e.id, e);
    return buildModel(map.values(), { settings: this.state.settings, now: this.clock() });
  }

  /** After a reconnect. */
  resume(): Promise<void> {
    if (!this.state.calendarId) return this.init();
    return this.sync();
  }

  clearError() {
    this.set({ error: null });
  }
}

export function cloneModel(m: Model): Model {
  return {
    tasks: m.tasks.map((t) => ({ ...t, meta: { ...t.meta, labels: [...t.meta.labels] } })),
    routines: m.routines.map((r) => ({ ...r, meta: { ...r.meta } })),
    occurrences: m.occurrences.map((o) => ({ ...o, meta: { ...o.meta } })),
    blockers: [...m.blockers],
    skipped: new Set(m.skipped),
    changes: [],
  };
}

/** Apply label renames / deletions to every task and routine. */
export function relabel(m: Model, before: Label[], after: Label[]): Model {
  const rename = new Map<string, string | null>();
  for (const b of before) {
    const a = after.find((x) => x.id === b.id);
    if (!a) rename.set(b.name.toLowerCase(), null);
    else if (a.name !== b.name) rename.set(b.name.toLowerCase(), a.name);
  }
  if (!rename.size) return m;
  const map = (labels: string[]) =>
    labels
      .map((l) => (rename.has(l.toLowerCase()) ? rename.get(l.toLowerCase())! : l))
      .filter((l): l is string => l !== null);
  for (const t of m.tasks) t.meta = { ...t.meta, labels: map(t.meta.labels) };
  for (const r of m.routines) r.meta = { ...r.meta, labels: map(r.meta.labels) };
  return m;
}

export { defaultRoutineMeta };
