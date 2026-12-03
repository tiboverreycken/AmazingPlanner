import type { GCalendar, GCalendarListEntry, GEvent } from '../lib/types';
import type { Interval } from '../lib/intervals';
import { normalize } from '../lib/intervals';
import { DAY } from '../lib/time';

export interface ListEventsParams {
  timeMin?: string;
  timeMax?: string;
  /** "key=value" filters on private extended properties */
  privateExtendedProperty?: string[];
  showDeleted?: boolean;
  singleEvents?: boolean;
}

/** Everything the app needs from Google Calendar. Implemented by HttpCalendarApi and FakeCalendarApi. */
export interface CalendarApi {
  /** Id of the primary calendar (= the user's email). */
  whoAmI(): Promise<string>;
  listCalendars(): Promise<GCalendarListEntry[]>;
  getCalendar(id: string): Promise<GCalendar>;
  createCalendar(body: { summary: string; description?: string; timeZone?: string }): Promise<GCalendar>;
  patchCalendar(id: string, body: Partial<GCalendar>): Promise<GCalendar>;
  listEvents(calendarId: string, params: ListEventsParams): Promise<GEvent[]>;
  insertEvent(calendarId: string, body: GEvent): Promise<GEvent>;
  patchEvent(calendarId: string, eventId: string, body: Partial<GEvent>): Promise<GEvent>;
  /** Deleting an event that is already gone is not an error. */
  deleteEvent(calendarId: string, eventId: string): Promise<void>;
  freeBusy(calendarIds: string[], timeMin: Date, timeMax: Date): Promise<Interval[]>;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export class AuthError extends ApiError {
  constructor(message = 'Google session expired – please reconnect') {
    super(message, 401, 'authError');
    this.name = 'AuthError';
  }
}

export const isAuthError = (e: unknown): e is AuthError => e instanceof AuthError || (e instanceof ApiError && e.status === 401);

const BASE = 'https://www.googleapis.com/calendar/v3';
const RETRY_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'backendError']);

export interface HttpOptions {
  getToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
}

export class HttpCalendarApi implements CalendarApi {
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;

  constructor(private readonly opts: HttpOptions) {
    this.fetchImpl = opts.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.maxRetries = opts.maxRetries ?? 5;
  }

  private async request<T>(method: string, path: string, query?: URLSearchParams, body?: unknown): Promise<T> {
    const url = `${BASE}${path}${query && [...query.keys()].length ? `?${query}` : ''}`;
    for (let attempt = 0; ; attempt++) {
      const token = await this.opts.getToken();
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
      } catch (e) {
        if (attempt < this.maxRetries) {
          await this.sleep(backoff(attempt));
          continue;
        }
        throw new ApiError(`Network error: ${(e as Error).message}`, 0);
      }
      if (res.status === 204) return undefined as T;
      if (res.ok) {
        const text = await res.text();
        return (text ? JSON.parse(text) : undefined) as T;
      }
      let reason: string | undefined;
      let message = `${method} ${path} failed with ${res.status}`;
      try {
        const err = (await res.json()) as { error?: { message?: string; errors?: { reason?: string }[] } };
        reason = err.error?.errors?.[0]?.reason;
        if (err.error?.message) message = err.error.message;
      } catch {
        /* ignore */
      }
      if (res.status === 401) throw new AuthError();
      const retryable = res.status === 429 || res.status >= 500 || (res.status === 403 && reason !== undefined && RETRY_REASONS.has(reason));
      if (retryable && attempt < this.maxRetries) {
        await this.sleep(backoff(attempt));
        continue;
      }
      throw new ApiError(message, res.status, reason);
    }
  }

  async whoAmI(): Promise<string> {
    const cal = await this.request<GCalendar>('GET', '/calendars/primary');
    return cal.id;
  }

  async listCalendars(): Promise<GCalendarListEntry[]> {
    const out: GCalendarListEntry[] = [];
    let pageToken: string | undefined;
    do {
      const q = new URLSearchParams({ maxResults: '250' });
      if (pageToken) q.set('pageToken', pageToken);
      const res = await this.request<{ items?: GCalendarListEntry[]; nextPageToken?: string }>('GET', '/users/me/calendarList', q);
      out.push(...(res.items ?? []));
      pageToken = res.nextPageToken;
    } while (pageToken);
    return out;
  }

  getCalendar(id: string) {
    return this.request<GCalendar>('GET', `/calendars/${encodeURIComponent(id)}`);
  }

  createCalendar(body: { summary: string; description?: string; timeZone?: string }) {
    return this.request<GCalendar>('POST', '/calendars', undefined, body);
  }

  patchCalendar(id: string, body: Partial<GCalendar>) {
    return this.request<GCalendar>('PATCH', `/calendars/${encodeURIComponent(id)}`, undefined, body);
  }

  async listEvents(calendarId: string, p: ListEventsParams): Promise<GEvent[]> {
    const out: GEvent[] = [];
    let pageToken: string | undefined;
    do {
      const q = new URLSearchParams({ maxResults: '2500' });
      if (p.timeMin) q.set('timeMin', p.timeMin);
      if (p.timeMax) q.set('timeMax', p.timeMax);
      if (p.showDeleted) q.set('showDeleted', 'true');
      if (p.singleEvents) q.set('singleEvents', 'true');
      for (const f of p.privateExtendedProperty ?? []) q.append('privateExtendedProperty', f);
      if (pageToken) q.set('pageToken', pageToken);
      const res = await this.request<{ items?: GEvent[]; nextPageToken?: string }>('GET', `/calendars/${encodeURIComponent(calendarId)}/events`, q);
      out.push(...(res.items ?? []));
      pageToken = res.nextPageToken;
    } while (pageToken);
    return out;
  }

  insertEvent(calendarId: string, body: GEvent) {
    return this.request<GEvent>('POST', `/calendars/${encodeURIComponent(calendarId)}/events`, undefined, body);
  }

  patchEvent(calendarId: string, eventId: string, body: Partial<GEvent>) {
    return this.request<GEvent>('PATCH', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, undefined, body);
  }

  async deleteEvent(calendarId: string, eventId: string): Promise<void> {
    try {
      await this.request<void>('DELETE', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 410)) return;
      throw e;
    }
  }

  async freeBusy(calendarIds: string[], timeMin: Date, timeMax: Date): Promise<Interval[]> {
    if (!calendarIds.length) return [];
    const out: Interval[] = [];
    // Query in chunks to stay well within the API's maximum time range.
    for (let from = timeMin.getTime(); from < timeMax.getTime(); from += 56 * DAY) {
      const to = Math.min(timeMax.getTime(), from + 56 * DAY);
      for (let i = 0; i < calendarIds.length; i += 50) {
        const res = await this.request<{ calendars?: Record<string, { busy?: { start: string; end: string }[] }> }>('POST', '/freeBusy', undefined, {
          timeMin: new Date(from).toISOString(),
          timeMax: new Date(to).toISOString(),
          items: calendarIds.slice(i, i + 50).map((id) => ({ id })),
        });
        for (const cal of Object.values(res.calendars ?? {})) {
          for (const b of cal.busy ?? []) out.push({ start: Date.parse(b.start), end: Date.parse(b.end) });
        }
      }
    }
    return normalize(out);
  }
}

function backoff(attempt: number): number {
  return Math.min(16000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);
}
