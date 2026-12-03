/**
 * In-memory Google Calendar used by the test-suite and by the "demo mode"
 * (no Google account needed). It mimics the parts of the real API we use,
 * including the quirks that matter: deleted events stay around as "cancelled"
 * (visible with showDeleted), ids of deleted events cannot be reused (409),
 * and the Google web UI's habit of storing descriptions as HTML.
 */
import type { GCalendar, GCalendarListEntry, GEvent } from '../lib/types';
import type { Interval } from '../lib/intervals';
import { normalize } from '../lib/intervals';
import { isValidEventId, randomId } from '../lib/routines';
import { parseDateKey, toRfc3339 } from '../lib/time';
import { ApiError, type CalendarApi, type ListEventsParams } from './calendarApi';

interface CalData {
  calendar: GCalendarListEntry;
  events: Map<string, GEvent>;
}

export interface FakeSnapshot {
  user: string;
  calendars: { calendar: GCalendarListEntry; events: GEvent[] }[];
}

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

function eventRange(e: GEvent): Interval | null {
  const s = e.start?.dateTime ? Date.parse(e.start.dateTime) : e.start?.date ? parseDateKey(e.start.date)?.getTime() : undefined;
  const t = e.end?.dateTime ? Date.parse(e.end.dateTime) : e.end?.date ? parseDateKey(e.end.date)?.getTime() : undefined;
  if (s == null || t == null || Number.isNaN(s) || Number.isNaN(t)) return null;
  return { start: s, end: t };
}

export class FakeCalendarApi implements CalendarApi {
  private cals = new Map<string, CalData>();
  /** Every call, for assertions in tests. */
  calls: { method: string; args: unknown[] }[] = [];
  /** Inject failures: return an error to throw for a call, or undefined. */
  failWith?: (method: string, args: unknown[]) => Error | undefined;
  onChange?: () => void;
  private seq = 0;

  constructor(
    readonly user = 'you@example.com',
    private clock: () => Date = () => new Date(),
  ) {
    this.cals.set(user, {
      calendar: { id: user, summary: user, primary: true, accessRole: 'owner', timeZone: 'Europe/Luxembourg' },
      events: new Map(),
    });
  }

  setClock(clock: () => Date) {
    this.clock = clock;
  }

  // ------------------------------------------------------------ persistence (demo mode)

  toSnapshot(): FakeSnapshot {
    return {
      user: this.user,
      calendars: [...this.cals.values()].map((c) => ({ calendar: c.calendar, events: [...c.events.values()] })),
    };
  }

  static fromSnapshot(s: FakeSnapshot, clock?: () => Date): FakeCalendarApi {
    const api = new FakeCalendarApi(s.user, clock);
    api.cals.clear();
    for (const c of s.calendars) api.cals.set(c.calendar.id, { calendar: c.calendar, events: new Map(c.events.map((e) => [e.id, e])) });
    return api;
  }

  // ------------------------------------------------------------ helpers

  private record(method: string, args: unknown[]) {
    this.calls.push({ method, args });
    const err = this.failWith?.(method, args);
    if (err) throw err;
  }

  private cal(id: string): CalData {
    const c = this.cals.get(id);
    if (!c) throw new ApiError('Not Found', 404, 'notFound');
    return c;
  }

  /** Google rejects long calendar descriptions ("Invalid") – this is what broke adding labels when settings lived there. */
  static readonly MAX_CALENDAR_DESCRIPTION = 1024;

  private checkCalendar(body: Partial<GCalendar>) {
    if ((body.description ?? '').length > FakeCalendarApi.MAX_CALENDAR_DESCRIPTION) throw new ApiError('Invalid', 400, 'invalid');
  }

  /** Private property keys ≤ 44 chars, values ≤ 1024 chars (Google's limits). */
  private checkProps(body: Partial<GEvent>) {
    for (const [k, v] of Object.entries(body.extendedProperties?.private ?? {})) {
      if (k.length > 44 || String(v).length > 1024) throw new ApiError('Invalid extended property value.', 400, 'invalid');
    }
  }

  private changed() {
    this.onChange?.();
  }

  private stamp(e: GEvent, calId: string): GEvent {
    const now = this.clock().toISOString();
    return {
      ...e,
      status: e.status ?? 'confirmed',
      created: e.created ?? now,
      updated: now,
      htmlLink: `https://calendar.google.com/calendar/event?eid=${e.id}&cal=${encodeURIComponent(calId)}`,
    };
  }

  // ------------------------------------------------------------ CalendarApi

  async whoAmI() {
    this.record('whoAmI', []);
    return this.user;
  }

  async listCalendars() {
    this.record('listCalendars', []);
    return [...this.cals.values()].map((c) => clone(c.calendar));
  }

  async getCalendar(id: string) {
    this.record('getCalendar', [id]);
    return clone(this.cal(id).calendar);
  }

  async createCalendar(body: { summary: string; description?: string; timeZone?: string }) {
    this.record('createCalendar', [body]);
    this.checkCalendar(body);
    const id = `${randomId(16)}@group.calendar.google.com`;
    const calendar: GCalendarListEntry = { id, summary: body.summary, description: body.description, timeZone: body.timeZone, accessRole: 'owner' };
    this.cals.set(id, { calendar, events: new Map() });
    this.changed();
    return clone(calendar) as GCalendar;
  }

  async patchCalendar(id: string, body: Partial<GCalendar>) {
    this.record('patchCalendar', [id, body]);
    this.checkCalendar(body);
    const c = this.cal(id);
    c.calendar = { ...c.calendar, ...body, id };
    this.changed();
    return clone(c.calendar);
  }

  async listEvents(calendarId: string, p: ListEventsParams) {
    this.record('listEvents', [calendarId, p]);
    const c = this.cal(calendarId);
    const tMin = p.timeMin ? Date.parse(p.timeMin) : -Infinity;
    const tMax = p.timeMax ? Date.parse(p.timeMax) : Infinity;
    const filters = (p.privateExtendedProperty ?? []).map((f) => f.split('=') as [string, string]);
    const out: GEvent[] = [];
    for (const e of c.events.values()) {
      if (e.status === 'cancelled' && !p.showDeleted) continue;
      const r = eventRange(e);
      if (r && !(r.end > tMin && r.start < tMax)) continue;
      if (filters.some(([k, v]) => e.extendedProperties?.private?.[k] !== v)) continue;
      out.push(clone(e));
    }
    return out;
  }

  async insertEvent(calendarId: string, body: GEvent) {
    this.record('insertEvent', [calendarId, body]);
    const c = this.cal(calendarId);
    const id = body.id || randomId(26);
    if (!isValidEventId(id)) throw new ApiError('Invalid resource id value.', 400, 'invalid');
    if (c.events.has(id)) throw new ApiError('The requested identifier already exists.', 409, 'duplicate');
    if (!body.start || !body.end) throw new ApiError('Missing start/end', 400, 'required');
    this.checkProps(body);
    const ev = this.stamp({ ...clone(body), id, status: 'confirmed' }, calendarId);
    c.events.set(id, ev);
    this.changed();
    return clone(ev);
  }

  async patchEvent(calendarId: string, eventId: string, body: Partial<GEvent>) {
    this.record('patchEvent', [calendarId, eventId, body]);
    const c = this.cal(calendarId);
    const cur = c.events.get(eventId);
    if (!cur) throw new ApiError('Not Found', 404, 'notFound');
    this.checkProps(body);
    const next: GEvent = { ...cur, ...clone(body), id: eventId };
    // Google merges nested objects in PATCH and null clears a field.
    for (const k of ['start', 'end'] as const) {
      if (body[k]) {
        const merged: Record<string, unknown> = { ...(cur[k] ?? {}), ...body[k] };
        for (const f of Object.keys(merged)) if (merged[f] === null) delete merged[f];
        next[k] = merged as GEvent['start'];
        if (merged.date && merged.dateTime) throw new ApiError('Start and end times must either both be date or both be dateTime.', 400, 'invalid');
      }
    }
    if (body.extendedProperties) {
      next.extendedProperties = {
        private: { ...(cur.extendedProperties?.private ?? {}), ...(body.extendedProperties.private ?? {}) },
        shared: { ...(cur.extendedProperties?.shared ?? {}), ...(body.extendedProperties.shared ?? {}) },
      };
    }
    const ev = this.stamp(next, calendarId);
    c.events.set(eventId, ev);
    this.changed();
    return clone(ev);
  }

  async deleteEvent(calendarId: string, eventId: string) {
    this.record('deleteEvent', [calendarId, eventId]);
    const c = this.cal(calendarId);
    const cur = c.events.get(eventId);
    if (!cur || cur.status === 'cancelled') return;
    c.events.set(eventId, { ...cur, status: 'cancelled', updated: this.clock().toISOString() });
    this.changed();
  }

  async freeBusy(calendarIds: string[], timeMin: Date, timeMax: Date) {
    this.record('freeBusy', [calendarIds, timeMin, timeMax]);
    const out: Interval[] = [];
    for (const id of calendarIds) {
      const c = this.cals.get(id);
      if (!c) continue;
      for (const e of c.events.values()) {
        if (e.status === 'cancelled' || e.transparency === 'transparent') continue;
        const r = eventRange(e);
        if (r && r.end > timeMin.getTime() && r.start < timeMax.getTime()) out.push(r);
      }
    }
    return normalize(out);
  }

  // ------------------------------------------------------------ simulate a human using Google Calendar

  /** All events of a calendar (including cancelled ones). */
  events(calendarId: string): GEvent[] {
    return [...this.cal(calendarId).events.values()].map(clone);
  }

  event(calendarId: string, id: string): GEvent | undefined {
    const e = this.cal(calendarId).events.get(id);
    return e ? clone(e) : undefined;
  }

  findCalendar(summary: string): GCalendarListEntry | undefined {
    return [...this.cals.values()].map((c) => c.calendar).find((c) => c.summary === summary);
  }

  /** Create a calendar directly (e.g. a work calendar whose busy times should be respected). */
  addCalendar(summary: string, description?: string): string {
    const id = `cal${++this.seq}@group.calendar.google.com`;
    this.cals.set(id, { calendar: { id, summary, description, accessRole: 'owner' }, events: new Map() });
    return id;
  }

  /** Like dragging/resizing in the Google UI: only times change, properties are kept. */
  userMove(calendarId: string, id: string, start: Date, end: Date) {
    const c = this.cal(calendarId);
    const cur = c.events.get(id)!;
    c.events.set(id, this.stamp({ ...cur, start: { dateTime: toRfc3339(start) }, end: { dateTime: toRfc3339(end) } }, calendarId));
  }

  /** Like editing the description in the Google web UI, which saves HTML. */
  userEditDescription(calendarId: string, id: string, edit: (text: string) => string, asHtml = true) {
    const c = this.cal(calendarId);
    const cur = c.events.get(id)!;
    const text = edit(cur.description ?? '');
    const description = asHtml ? text.split('\n').map((l) => l.replace(/&/g, '&amp;')).join('<br>') : text;
    c.events.set(id, this.stamp({ ...cur, description }, calendarId));
  }

  userEdit(calendarId: string, id: string, patch: Partial<GEvent>) {
    const c = this.cal(calendarId);
    const cur = c.events.get(id)!;
    c.events.set(id, this.stamp({ ...cur, ...patch }, calendarId));
  }

  userDelete(calendarId: string, id: string) {
    const c = this.cal(calendarId);
    const cur = c.events.get(id)!;
    c.events.set(id, { ...cur, status: 'cancelled' });
  }

  /** Create an event without any planner metadata (like a human would). */
  userCreate(calendarId: string, summary: string, start: Date, end: Date, extra: Partial<GEvent> = {}): GEvent {
    const id = randomId(26);
    const ev = this.stamp({ id, summary, start: { dateTime: toRfc3339(start) }, end: { dateTime: toRfc3339(end) }, status: 'confirmed', ...extra }, calendarId);
    this.cal(calendarId).events.set(id, ev);
    return clone(ev);
  }
}
