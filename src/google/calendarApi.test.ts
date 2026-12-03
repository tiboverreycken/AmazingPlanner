import { ApiError, AuthError, HttpCalendarApi } from './calendarApi';

type Call = { url: string; init: RequestInit };

function mockFetch(responses: (Response | Error | ((c: Call) => Response))[]) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    const r = responses.shift();
    if (!r) throw new Error('no more responses');
    if (r instanceof Error) throw r;
    return typeof r === 'function' ? r(call) : r;
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const err = (status: number, reason?: string, message = 'err') => json({ error: { code: status, message, errors: reason ? [{ reason }] : [] } }, status);

const make = (responses: Parameters<typeof mockFetch>[0]) => {
  const m = mockFetch(responses);
  const sleeps: number[] = [];
  const api = new HttpCalendarApi({ getToken: async () => 'tok', fetchImpl: m.fn, sleep: async (ms) => void sleeps.push(ms) });
  return { api, calls: m.calls, sleeps };
};

describe('HttpCalendarApi', () => {
  it('sends the bearer token and returns the primary calendar id', async () => {
    const { api, calls } = make([json({ id: 'me@example.com' })]);
    expect(await api.whoAmI()).toBe('me@example.com');
    expect(calls[0].url).toBe('https://www.googleapis.com/calendar/v3/calendars/primary');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('pages through events and passes filters', async () => {
    const { api, calls } = make([json({ items: [{ id: 'a' }], nextPageToken: 'p2' }), json({ items: [{ id: 'b' }] })]);
    const items = await api.listEvents('cal@x', {
      timeMin: '2026-12-01T00:00:00.000Z',
      showDeleted: true,
      singleEvents: true,
      privateExtendedProperty: ['plannerKind=master', 'planner=1'],
    });
    expect(items.map((e) => e.id)).toEqual(['a', 'b']);
    const u = new URL(calls[0].url);
    expect(u.pathname).toBe('/calendar/v3/calendars/cal%40x/events');
    expect(u.searchParams.getAll('privateExtendedProperty')).toEqual(['plannerKind=master', 'planner=1']);
    expect(u.searchParams.get('showDeleted')).toBe('true');
    expect(u.searchParams.get('singleEvents')).toBe('true');
    expect(new URL(calls[1].url).searchParams.get('pageToken')).toBe('p2');
  });

  it('retries rate limits and server errors with backoff', async () => {
    const { api, calls, sleeps } = make([err(403, 'rateLimitExceeded'), err(429), err(503), json({ id: 'e1' })]);
    const ev = await api.insertEvent('c', { id: 'e1' });
    expect(ev.id).toBe('e1');
    expect(calls).toHaveLength(4);
    expect(sleeps).toHaveLength(3);
    expect(sleeps[1]).toBeGreaterThan(sleeps[0]);
  });

  it('retries network failures', async () => {
    const { api } = make([new TypeError('Failed to fetch'), json({ id: 'x' })]);
    expect((await api.getCalendar('x')).id).toBe('x');
  });

  it('does not retry permission errors', async () => {
    const { api, calls } = make([err(403, 'forbidden', 'nope')]);
    await expect(api.getCalendar('x')).rejects.toMatchObject({ status: 403, message: 'nope' });
    expect(calls).toHaveLength(1);
  });

  it('gives up after max retries', async () => {
    const { api } = make(Array.from({ length: 6 }, () => err(500)));
    await expect(api.getCalendar('x')).rejects.toBeInstanceOf(ApiError);
  });

  it('turns 401 into AuthError', async () => {
    const { api } = make([err(401)]);
    await expect(api.whoAmI()).rejects.toBeInstanceOf(AuthError);
  });

  it('treats deleting a missing event as success', async () => {
    const { api } = make([err(410, 'deleted'), err(404, 'notFound'), new Response(null, { status: 204 })]);
    await api.deleteEvent('c', 'a');
    await api.deleteEvent('c', 'b');
    await api.deleteEvent('c', 'c');
  });

  it('surfaces 409 conflicts', async () => {
    const { api } = make([err(409, 'duplicate')]);
    await expect(api.insertEvent('c', { id: 'abcde' })).rejects.toMatchObject({ status: 409 });
  });

  it('PATCHes JSON bodies', async () => {
    const { api, calls } = make([json({ id: 'e' })]);
    await api.patchEvent('c', 'e', { summary: 'x' });
    expect(calls[0].init.method).toBe('PATCH');
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ summary: 'x' });
    expect((calls[0].init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('queries free/busy in chunks and merges the result', async () => {
    const { api, calls } = make([
      json({ calendars: { a: { busy: [{ start: '2026-12-01T09:00:00Z', end: '2026-12-01T10:00:00Z' }] } } }),
      json({ calendars: { a: { busy: [{ start: '2027-01-30T09:00:00Z', end: '2027-01-30T10:00:00Z' }] } } }),
    ]);
    const busy = await api.freeBusy(['a'], new Date('2026-12-01T00:00:00Z'), new Date('2027-02-15T00:00:00Z'));
    expect(calls).toHaveLength(2);
    expect(busy).toHaveLength(2);
    expect(JSON.parse(calls[0].init.body as string).items).toEqual([{ id: 'a' }]);
  });

  it('skips free/busy when no calendars are selected', async () => {
    const { api, calls } = make([]);
    expect(await api.freeBusy([], new Date(), new Date())).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});
