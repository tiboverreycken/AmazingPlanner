/**
 * End-to-end tests: PlannerService against an in-memory Google Calendar,
 * including simulated edits made by a human in the Google Calendar UI.
 */
import { FakeCalendarApi } from '../google/fakeCalendarApi';
import { AuthError } from '../google/calendarApi';
import { defaultRoutineMeta, parseDescription } from '../lib/metadata';
import { PROP } from '../lib/model';
import { parseOccurrenceId } from '../lib/routines';
import { addDays, MINUTE } from '../lib/time';
import type { GEvent, RoutineMeta } from '../lib/types';
import { PlannerService } from './service';
import { CALENDAR_NOTE, defaultSettings, serializeSettingsToDescription, settingsFromProps } from '../lib/settings';

const settingsEvents = (calId: string) => api.events(calId).filter((e) => e.status !== 'cancelled' && e.extendedProperties?.private?.[PROP.kind] === 'settings');
const storedSettings = (calId: string) => settingsFromProps(settingsEvents(calId)[0]?.extendedProperties?.private);

let now: Date;
let api: FakeCalendarApi;
let svc: PlannerService;
let cal: string;

const clock = () => now;
const T = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m); // December 2026
const startOf = (e: GEvent | undefined) => (e?.start?.dateTime ? new Date(e.start.dateTime) : undefined);
const endOf = (e: GEvent | undefined) => (e?.end?.dateTime ? new Date(e.end.dateTime) : undefined);
const live = () => api.events(cal).filter((e) => e.status !== 'cancelled');
const byTitle = (title: string) => live().find((e) => e.summary?.replace(/^(✓|⚠|🔁)\s*/u, '') === title);
const sessions = (series?: string) =>
  live()
    .filter((e) => e.extendedProperties?.private?.[PROP.kind] === 'occ' && (!series || e.extendedProperties?.private?.[PROP.series] === series))
    .sort((a, b) => startOf(a)!.getTime() - startOf(b)!.getTime());
const writes = () => api.calls.filter((c) => ['insertEvent', 'patchEvent', 'deleteEvent'].includes(c.method));
const issues = (kind?: string) => svc.getState().issues.filter((i) => !kind || i.kind === kind);

/**
 * Most suites test the solver itself, so they switch the freeze window off (freezeMinutes: 0).
 * The "8-hour rule" suite below uses the real default.
 */
async function boot(at = T(1, 10), opts: { defaultFreeze?: boolean } = {}) {
  now = at;
  api = new FakeCalendarApi('me@example.com', clock);
  svc = new PlannerService({ api, clock, timeZone: 'Europe/Luxembourg', calendarName: 'Planning' });
  await svc.init();
  cal = svc.getState().calendarId!;
  if (!opts.defaultFreeze) await svc.saveSettings({ ...svc.getState().settings, freezeMinutes: 0 });
  api.calls = [];
}

const routine = (o: Partial<RoutineMeta> = {}): RoutineMeta => ({ ...defaultRoutineMeta(T(1, 0), 45), ...o });

describe('connecting', () => {
  it('creates the Planning calendar with default settings', async () => {
    await boot();
    const c = api.findCalendar('Planning')!;
    expect(c).toBeDefined();
    expect(c.description).toBe(CALENDAR_NOTE);
    expect(settingsEvents(c.id)).toHaveLength(1);
    expect(storedSettings(c.id)?.labels.map((l) => l.name)).toEqual(defaultSettings().labels.map((l) => l.name));
    expect(svc.getState().phase).toBe('ready');
    expect(svc.getState().user).toBe('me@example.com');
  });

  it('reuses an existing calendar (case-insensitive) and keeps its description', async () => {
    now = T(1, 10);
    api = new FakeCalendarApi('me@example.com', clock);
    const id = api.addCalendar('planning', 'My own words');
    svc = new PlannerService({ api, clock, calendarName: 'Planning' });
    await svc.init();
    expect(svc.getState().calendarId).toBe(id);
    expect(api.calls.filter((c) => c.method === 'createCalendar')).toHaveLength(0);
    const desc = (await api.getCalendar(id)).description!;
    expect(desc.startsWith('My own words')).toBe(true);
    expect(desc).toContain(CALENDAR_NOTE);
    expect(settingsEvents(id)).toHaveLength(1);
  });

  it('migrates settings stored in the calendar description by older versions', async () => {
    now = T(1, 10);
    api = new FakeCalendarApi('me@example.com', clock);
    const old = { ...defaultSettings(), slotMinutes: 30, labels: [...defaultSettings().labels, { id: 'x', name: 'Études', colorId: '3', window: null, breakMin: 0 }] };
    const id = api.addCalendar('Planning', serializeSettingsToDescription(old, 'Notes of mine'));
    svc = new PlannerService({ api, clock, calendarName: 'Planning' });
    await svc.init();
    expect(svc.getState().settings.slotMinutes).toBe(30);
    expect(storedSettings(id)?.labels.some((l) => l.name === 'Études')).toBe(true);
    const desc = (await api.getCalendar(id)).description!;
    expect(desc).toBe(`Notes of mine\n\n${CALENDAR_NOTE}`);
    // A second start reads the event and writes nothing.
    api.calls = [];
    const again = new PlannerService({ api, clock, calendarName: 'Planning' });
    await again.init();
    expect(again.getState().settings.slotMinutes).toBe(30);
    expect(api.calls.filter((c) => ['patchCalendar', 'insertEvent', 'patchEvent'].includes(c.method))).toHaveLength(0);
  });

  it('settings event is not treated as a task or blocker', async () => {
    await boot();
    expect(svc.getState().model.blockers).toHaveLength(0);
    expect(svc.getState().model.tasks).toHaveLength(0);
  });

  it('a second session finds the same calendar and makes no changes', async () => {
    await boot();
    await svc.saveTask({ title: 'A', durationMin: 60 });
    const other = new PlannerService({ api, clock, calendarName: 'Planning' });
    api.calls = [];
    await other.init();
    expect(other.getState().calendarId).toBe(cal);
    expect(writes()).toHaveLength(0);
    expect(other.getState().model.tasks.map((t) => t.title)).toEqual(['A']);
  });
});

describe('tasks', () => {
  beforeEach(() => boot());

  it('schedules a new flexible task at the earliest free slot with readable metadata', async () => {
    await svc.saveTask({ title: 'Write report', durationMin: 90, labels: ['Work'], important: true, notes: 'outline first' });
    const e = byTitle('Write report')!;
    expect(startOf(e)).toEqual(T(1, 10));
    expect(endOf(e)).toEqual(T(1, 11, 30));
    expect(e.colorId).toBe('9');
    expect(e.transparency).toBe('opaque');
    expect(e.extendedProperties?.private).toMatchObject({ planner: '1', plannerKind: 'task' });
    const p = parseDescription(e.description);
    expect(p.notes).toBe('outline first');
    expect(p.fields).toMatchObject({ duration: '1h 30m', important: 'yes', urgent: 'no', locked: 'no', labels: 'Work', status: 'open' });
  });

  it('re-syncing an unchanged plan writes nothing (idempotent)', async () => {
    await svc.saveTask({ title: 'A', durationMin: 60 });
    await svc.saveTask({ title: 'B', durationMin: 30, urgent: true });
    await svc.saveRoutine({ title: 'Run', meta: routine({ timesPerPeriod: 2, minRestDays: 1 }) });
    api.calls = [];
    await svc.sync();
    await svc.sync();
    expect(writes()).toEqual([]);
  });

  it('higher priority work pushes lower priority work later', async () => {
    const a = await svc.saveTask({ title: 'Low', durationMin: 60 });
    expect(startOf(api.event(cal, a))).toEqual(T(1, 10));
    await svc.saveTask({ title: 'Critical', durationMin: 60, urgent: true, important: true });
    expect(startOf(byTitle('Critical'))).toEqual(T(1, 10));
    expect(startOf(api.event(cal, a))).toEqual(T(1, 11));
    expect(svc.getState().log.some((l) => l.kind === 'move' && l.text.includes('Low'))).toBe(true);
  });

  it('priority order: urgent+important, urgent, important, other', async () => {
    await svc.saveTask({ title: 'other', durationMin: 30 });
    await svc.saveTask({ title: 'important', durationMin: 30, important: true });
    await svc.saveTask({ title: 'urgent', durationMin: 30, urgent: true });
    await svc.saveTask({ title: 'both', durationMin: 30, urgent: true, important: true });
    expect(['both', 'urgent', 'important', 'other'].map((t) => startOf(byTitle(t))!.getHours() * 60 + startOf(byTitle(t))!.getMinutes())).toEqual([600, 630, 660, 690]);
  });

  it('a task with a fixed start is locked there and others flow around it', async () => {
    await svc.saveTask({ title: 'Call', durationMin: 60, fixedStart: T(1, 10, 30) });
    await svc.saveTask({ title: 'Flex', durationMin: 60, urgent: true, important: true });
    expect(startOf(byTitle('Call'))).toEqual(T(1, 10, 30));
    expect(parseDescription(byTitle('Call')!.description).fields.locked).toBe('yes');
    expect(startOf(byTitle('Flex'))).toEqual(T(1, 11, 30));
  });

  it('only schedules inside working hours (08:30-23:00)', async () => {
    now = T(1, 22, 30);
    await svc.saveTask({ title: 'Evening', durationMin: 60 });
    expect(startOf(byTitle('Evening'))).toEqual(T(2, 8, 30));
  });

  it('does not move tasks that start within the freeze window', async () => {
    await svc.saveSettings({ ...svc.getState().settings, freezeMinutes: 30 });
    await svc.saveTask({ title: 'Now', durationMin: 60 }); // 10:00-11:00
    await svc.saveTask({ title: 'Next', durationMin: 60 }); // 11:00-12:00
    now = T(1, 10, 50);
    await svc.saveTask({ title: 'Urgent', durationMin: 60, urgent: true, important: true });
    expect(startOf(byTitle('Now'))).toEqual(T(1, 10));
    expect(startOf(byTitle('Next'))).toEqual(T(1, 11)); // starts within 30 min -> frozen
    expect(startOf(byTitle('Urgent'))).toEqual(T(1, 12));
  });

  it('meets a hard deadline even for low priority tasks', async () => {
    for (let i = 0; i < 13; i++) await svc.saveTask({ title: `imp${i}`, durationMin: 60, important: true });
    // day is full from 10:00 to 23:00 now
    await svc.saveTask({ title: 'Tax form', durationMin: 60, hardDeadline: T(1, 18) });
    const e = byTitle('Tax form')!;
    expect(endOf(e)!.getTime()).toBeLessThanOrEqual(T(1, 18).getTime());
    expect(issues('late')).toEqual([]);
    expect(startOf(byTitle('imp0'))).toEqual(T(1, 10));
  });

  it('reports an impossible hard deadline', async () => {
    await svc.saveTask({ title: 'Too late', durationMin: 60, hardDeadline: T(1, 9) });
    expect(issues('late')[0].message).toContain('Too late');
    expect(startOf(byTitle('Too late'))).toEqual(T(1, 10));
  });

  it('flags soft deadline misses', async () => {
    await svc.saveTask({ title: 'Big', durationMin: 120, urgent: true, important: true });
    await svc.saveTask({ title: 'Soft', durationMin: 60, softDeadline: T(1, 11) });
    expect(issues('soft-late')[0].message).toContain('Soft');
  });

  it('respects "not before"', async () => {
    await svc.saveTask({ title: 'Later', durationMin: 30, notBefore: T(3, 14) });
    expect(startOf(byTitle('Later'))).toEqual(T(3, 14));
  });

  it('an unplaceable task becomes an all-day ⚠ placeholder and is placed once possible', async () => {
    const id = await svc.saveTask({ title: 'Marathon', durationMin: 15 * 60 });
    let e = api.event(cal, id)!;
    expect(e.summary).toBe('⚠ Marathon');
    expect(e.start?.date).toBe('2026-12-01');
    expect(e.transparency).toBe('transparent');
    expect(issues('unplaced')).toHaveLength(1);
    await svc.saveTask({ id, title: 'Marathon', durationMin: 120 });
    e = api.event(cal, id)!;
    expect(e.summary).toBe('Marathon');
    expect(startOf(e)).toEqual(T(1, 10));
    expect(e.transparency).toBe('opaque');
  });

  it('marking a future task done records it as done now and frees its slot', async () => {
    now = T(1, 9);
    await svc.saveTask({ title: 'First', durationMin: 60 }); // 09:00
    const b = await svc.saveTask({ title: 'Second', durationMin: 60 }); // 10:00
    await svc.setTaskDone(b, true);
    const e = api.event(cal, b)!;
    expect(e.summary).toBe('✓ Second');
    expect(endOf(e)).toEqual(T(1, 9));
    expect(parseDescription(e.description).fields.status).toBe('done');
    await svc.saveTask({ title: 'Third', durationMin: 60 });
    expect(startOf(byTitle('Third'))).toEqual(T(1, 10));
  });

  it('missed tasks are reported and can be rescheduled', async () => {
    const id = await svc.saveTask({ title: 'Gym', durationMin: 60 }); // 10:00-11:00
    now = T(1, 12, 5);
    await svc.sync();
    expect(startOf(api.event(cal, id))).toEqual(T(1, 10));
    expect(issues('missed').map((i) => i.itemId)).toEqual([id]);
    await svc.rescheduleTask(id);
    expect(startOf(api.event(cal, id))).toEqual(T(1, 12, 15));
    expect(issues('missed')).toEqual([]);
  });

  it('autoRescheduleMissed moves missed tasks automatically', async () => {
    const id = await svc.saveTask({ title: 'Gym', durationMin: 60 });
    await svc.saveSettings({ ...svc.getState().settings, autoRescheduleMissed: true });
    now = T(1, 12, 5);
    await svc.sync();
    expect(startOf(api.event(cal, id))).toEqual(T(1, 12, 15));
  });

  it('deleting a task deletes its event', async () => {
    const id = await svc.saveTask({ title: 'Gone', durationMin: 30 });
    await svc.deleteTask(id);
    expect(api.event(cal, id)!.status).toBe('cancelled');
    expect(svc.getState().model.tasks).toEqual([]);
  });

  it('unpinning a locked task lets the planner move it', async () => {
    const id = await svc.saveTask({ title: 'Pinned', durationMin: 60, fixedStart: T(2, 15) });
    await svc.setTaskLocked(id, false);
    expect(startOf(api.event(cal, id))).toEqual(T(1, 10));
  });

  it('changing the quadrant re-plans', async () => {
    const a = await svc.saveTask({ title: 'A', durationMin: 60 });
    const b = await svc.saveTask({ title: 'B', durationMin: 60 });
    await svc.setTaskPriority(b, true, true);
    expect(startOf(api.event(cal, b))).toEqual(T(1, 10));
    expect(startOf(api.event(cal, a))).toEqual(T(1, 11));
  });

  it('rejects invalid input', async () => {
    await expect(svc.saveTask({ title: ' ', durationMin: 30 })).rejects.toThrow(/Title/);
    await expect(svc.saveTask({ title: 'x', durationMin: 0 })).rejects.toThrow(/Duration/);
  });
});

describe('edits made in Google Calendar', () => {
  beforeEach(() => boot());

  it('moving a flexible task pins it and updates its metadata', async () => {
    const id = await svc.saveTask({ title: 'Movable', durationMin: 60 });
    api.userMove(cal, id, T(2, 15), T(2, 16));
    await svc.sync();
    const e = api.event(cal, id)!;
    expect(startOf(e)).toEqual(T(2, 15));
    expect(parseDescription(e.description).fields.locked).toBe('yes');
    expect(e.extendedProperties!.private![PROP.slot]).toBe(`T${T(2, 15).getTime()}/${T(2, 16).getTime()}`);
    expect(svc.getState().log.some((l) => l.kind === 'change' && l.text.includes('pinned'))).toBe(true);
    // stays there when more work arrives
    await svc.saveTask({ title: 'Urgent', durationMin: 60, urgent: true });
    expect(startOf(api.event(cal, id))).toEqual(T(2, 15));
  });

  it('resizing a task updates its duration', async () => {
    const id = await svc.saveTask({ title: 'Resize', durationMin: 60 });
    api.userMove(cal, id, T(1, 10), T(1, 12));
    await svc.sync();
    expect(parseDescription(api.event(cal, id)!.description).fields.duration).toBe('2h');
    expect(svc.getState().model.tasks[0].meta.durationMin).toBe(120);
  });

  it('with lockOnManualMove off, moved tasks are re-planned', async () => {
    await svc.saveSettings({ ...svc.getState().settings, lockOnManualMove: false });
    const id = await svc.saveTask({ title: 'Bouncy', durationMin: 60 });
    api.userMove(cal, id, T(2, 15), T(2, 16));
    await svc.sync();
    expect(startOf(api.event(cal, id))).toEqual(T(1, 10));
  });

  it('editing the description (as HTML) changes the task', async () => {
    const id = await svc.saveTask({ title: 'Edit me', durationMin: 30, notes: 'n' });
    await svc.saveTask({ title: 'Other', durationMin: 30, important: true });
    api.userEditDescription(cal, id, (d) => d.replace('Duration: 30m', 'Duration: 2h').replace('Urgent: no', 'Urgent: yes').replace(/^n$/m, '<b>bold</b> notes'));
    await svc.sync();
    const t = svc.getState().model.tasks.find((x) => x.id === id)!;
    expect(t.meta.durationMin).toBe(120);
    expect(t.meta.urgent).toBe(true);
    const e = api.event(cal, id)!;
    expect(startOf(e)).toEqual(T(1, 10)); // urgent now goes first
    expect(endOf(e)).toEqual(T(1, 12));
    expect(e.description).toContain('<b>bold</b> notes'); // formatting kept
  });

  it('an unreadable value produces a warning instead of breaking', async () => {
    const id = await svc.saveTask({ title: 'Typo', durationMin: 30 });
    api.userEditDescription(cal, id, (d) => d.replace('Hard deadline: none', 'Hard deadline: friday-ish'), false);
    await svc.sync();
    expect(issues('warning')[0].message).toContain('Hard deadline');
    expect(svc.getState().model.tasks[0].meta.hardDeadline).toBeNull();
  });

  it('a deleted Planner block is restored from the snapshot', async () => {
    const id = await svc.saveTask({ title: 'Snap', durationMin: 45, urgent: true });
    api.userEdit(cal, id, { description: 'only notes now' });
    await svc.sync();
    const p = parseDescription(api.event(cal, id)!.description);
    expect(p.notes).toBe('only notes now');
    expect(p.fields).toMatchObject({ duration: '45m', urgent: 'yes' });
  });

  it('events created directly in the calendar block time', async () => {
    api.userCreate(cal, 'Dentist', T(1, 10), T(1, 11));
    await svc.sync();
    await svc.saveTask({ title: 'Work', durationMin: 60 });
    expect(startOf(byTitle('Work'))).toEqual(T(1, 11));
    expect(svc.getState().model.blockers.map((b) => b.title)).toEqual(['Dentist']);
  });

  it('free (transparent) events do not block', async () => {
    api.userCreate(cal, 'FYI', T(1, 10), T(1, 11), { transparency: 'transparent' });
    await svc.sync();
    await svc.saveTask({ title: 'Work', durationMin: 60 });
    expect(startOf(byTitle('Work'))).toEqual(T(1, 10));
  });

  it('events created in Google Calendar with a Planner block are adopted as tasks', async () => {
    const e = api.userCreate(cal, 'Phone task', T(1, 15), T(1, 16), {
      description: 'from my phone\n--- Planner ---\nDuration: 30m\nLocked: no\nImportant: yes',
    });
    await svc.sync();
    const t = svc.getState().model.tasks.find((x) => x.id === e.id)!;
    expect(t.meta.important).toBe(true);
    const ev = api.event(cal, e.id)!;
    expect(startOf(ev)).toEqual(T(1, 10));
    expect(endOf(ev)).toEqual(T(1, 10, 30));
    expect(ev.extendedProperties?.private?.planner).toBe('1');
  });

  it('a task deleted in Google Calendar disappears', async () => {
    const id = await svc.saveTask({ title: 'Bye', durationMin: 30 });
    api.userDelete(cal, id);
    await svc.sync();
    expect(svc.getState().model.tasks).toEqual([]);
  });

  it('busy times of other calendars are respected', async () => {
    const work = api.addCalendar('Work');
    api.userCreate(work, 'Meeting', T(1, 10), T(1, 12));
    await svc.saveSettings({ ...svc.getState().settings, busyCalendarIds: [work] });
    await svc.saveTask({ title: 'Focus', durationMin: 60 });
    expect(startOf(byTitle('Focus'))).toEqual(T(1, 12));
  });

  it('reports overlaps between fixed items', async () => {
    api.userCreate(cal, 'Dentist', T(2, 10), T(2, 11));
    await svc.sync();
    await svc.saveTask({ title: 'Call', durationMin: 60, fixedStart: T(2, 10, 30) });
    expect(issues('conflict').some((i) => i.message.includes('Call'))).toBe(true);
  });
});

describe('routines', () => {
  beforeEach(() => boot());

  it('generates a main entry and sessions for the whole horizon', async () => {
    const id = await svc.saveRoutine({ title: 'Running', meta: routine({ timesPerPeriod: 2, minRestDays: 1, labels: ['Health'] }) });
    const master = api.event(cal, id)!;
    expect(master.summary).toBe('🔁 Running');
    expect(master.start).toEqual({ date: '2026-12-01' });
    expect(master.transparency).toBe('transparent');
    expect(parseDescription(master.description).fields).toMatchObject({ repeat: 'weekly', timesperweek: '2', minrestdays: '1' });
    const series = master.extendedProperties!.private![PROP.series];
    const s = sessions(series);
    expect(s).toHaveLength(12); // 6 weeks (Nov 30 .. Jan 4) x 2
    expect(startOf(s[0])).toEqual(T(1, 10)); // Tue, now
    expect(startOf(s[1])).toEqual(T(3, 8, 30)); // one rest day
    expect(startOf(s[2])).toEqual(T(7, 8, 30)); // next week
    expect(startOf(s[3])).toEqual(T(9, 8, 30));
    expect(s.every((e) => e.colorId === '10')).toBe(true);
    expect(s.every((e) => parseOccurrenceId(e.id)?.seriesId === series)).toBe(true);
    expect(parseDescription(s[0].description).fields).toMatchObject({ routine: 'Running', session: '1 of 2 (week of 2026-11-30)' });
  });

  it('fixed day and time sessions are locked, even outside working hours', async () => {
    await svc.saveRoutine({ title: 'Swim', meta: routine({ days: [3], fixedTimes: [7 * 60], durationMin: 60 }) });
    const s = sessions();
    // weeks starting before the horizon end (Jan 5) -> includes Wed Jan 6
    expect(s.map((e) => startOf(e))).toEqual([T(2, 7), T(9, 7), T(16, 7), T(23, 7), T(30, 7), new Date(2027, 0, 6, 7)]);
    expect(s.every((e) => parseDescription(e.description).fields.locked === 'no')).toBe(true);
  });

  it('daily sessions in a morning window (overrides working hours)', async () => {
    await svc.saveRoutine({ title: 'Stretch', meta: routine({ repeat: 'daily', durationMin: 30, window: { start: 6 * 60 + 30, end: 8 * 60 } }) });
    const s = sessions();
    // today's window has passed -> starts tomorrow
    expect(startOf(s[0])).toEqual(T(2, 6, 30));
    expect(startOf(s[1])).toEqual(T(3, 6, 30));
    expect(s).toHaveLength(34);
  });

  it('a session that has no free slot left stays on its day and is reported as a conflict', async () => {
    await svc.saveRoutine({ title: 'Stretch', meta: routine({ repeat: 'daily', durationMin: 30, window: { start: 6 * 60 + 30, end: 8 * 60 } }) });
    const before = sessions().length;
    // Something fixed fills the whole window on Thursday.
    await svc.saveTask({ title: 'Early train', durationMin: 90, fixedStart: T(3, 6, 30) });
    const s = sessions();
    expect(s).toHaveLength(before);
    expect(s.map((e) => startOf(e))).toContainEqual(T(3, 6, 30));
    const thursday = s.find((e) => startOf(e)!.getTime() === T(3, 6, 30).getTime())!;
    expect(thursday.summary).toBe('Stretch');
    const conflict = issues('conflict').find((i) => i.itemId === thursday.id);
    expect(conflict?.message).toContain('Stretch');
    expect(issues('unplaced')).toHaveLength(0);
    // Once the time is free again the conflict is gone.
    await svc.saveTask({ id: byTitle('Early train')!.id, title: 'Early train', durationMin: 30, fixedStart: T(3, 7, 30) });
    expect(issues('conflict')).toHaveLength(0);
  });

  it('sessions and tasks share the calendar by priority', async () => {
    await svc.saveRoutine({ title: 'Run', meta: routine({ timesPerPeriod: 1, important: true }) });
    await svc.saveTask({ title: 'Chore', durationMin: 60 });
    expect(startOf(sessions()[0])).toEqual(T(1, 10));
    expect(startOf(byTitle('Chore'))).toEqual(T(1, 10, 45));
    await svc.saveTask({ title: 'Fire', durationMin: 60, urgent: true, important: true });
    expect(startOf(byTitle('Fire'))).toEqual(T(1, 10));
    expect(startOf(sessions()[0])).toEqual(T(1, 11));
  });

  it('skipping a session deletes it for good', async () => {
    await svc.saveRoutine({ title: 'Run', meta: routine() });
    const first = sessions()[0];
    await svc.skipOccurrence(first.id);
    expect(api.event(cal, first.id)!.status).toBe('cancelled');
    await svc.sync();
    expect(sessions().some((e) => e.id === first.id)).toBe(false);
    expect(sessions()).toHaveLength(5);
  });

  it('a session deleted in Google Calendar is not recreated', async () => {
    await svc.saveRoutine({ title: 'Run', meta: routine() });
    const second = sessions()[1];
    api.userDelete(cal, second.id);
    api.calls = [];
    await svc.sync();
    expect(sessions().some((e) => e.id === second.id)).toBe(false);
    expect(writes().filter((c) => c.method === 'insertEvent')).toHaveLength(0);
  });

  it('a session moved in Google Calendar is pinned and spacing adapts', async () => {
    await svc.saveRoutine({ title: 'Run', meta: routine({ timesPerPeriod: 2, minRestDays: 1 }) });
    const [s0, s1] = sessions();
    api.userMove(cal, s0.id, T(2, 18), T(2, 18, 45)); // Wed evening
    await svc.sync();
    expect(parseDescription(api.event(cal, s0.id)!.description).fields.locked).toBe('yes');
    expect(startOf(api.event(cal, s0.id))).toEqual(T(2, 18));
    expect(startOf(api.event(cal, s1.id))).toEqual(T(4, 8, 30)); // Fri: one rest day after Wed
  });

  it('cosmetic edits keep the same events', async () => {
    const id = await svc.saveRoutine({ title: 'Run', meta: routine({ timesPerPeriod: 2 }) });
    const before = sessions().map((e) => e.id);
    await svc.saveRoutine({ id, title: 'Jog', meta: routine({ timesPerPeriod: 2, durationMin: 60, labels: ['Health'] }) });
    const after = sessions();
    expect(after.map((e) => e.id)).toEqual(before);
    expect(after.every((e) => e.summary === 'Jog')).toBe(true);
    expect(after.every((e) => endOf(e)!.getTime() - startOf(e)!.getTime() === 60 * MINUTE)).toBe(true);
  });

  it('structural edits regenerate future sessions and keep the past', async () => {
    const id = await svc.saveRoutine({ title: 'Run', meta: routine({ timesPerPeriod: 2, minRestDays: 1 }) });
    now = T(8, 12); // a week later: Tue Dec 1, Thu Dec 3, Mon Dec 7 are in the past
    await svc.sync();
    const past = sessions().filter((e) => startOf(e)! < now).map((e) => e.id);
    expect(past).toHaveLength(3);
    await svc.saveRoutine({ id, title: 'Run', meta: routine({ timesPerPeriod: 3 }) });
    const all = sessions();
    expect(all.filter((e) => startOf(e)! < now).map((e) => e.id)).toEqual(past);
    // this week (Dec 7): 1 session already happened -> 2 more; following weeks 3 each
    const thisWeek = all.filter((e) => startOf(e)! >= T(7, 0) && startOf(e)! < T(14, 0));
    expect(thisWeek).toHaveLength(3);
    const gen1 = all.filter((e) => e.extendedProperties!.private![PROP.gen] === '1');
    expect(gen1.length).toBeGreaterThan(10);
    expect(api.event(cal, id)!.extendedProperties!.private![PROP.gen]).toBe('1');
  });

  it('pause removes future sessions, resume brings them back', async () => {
    const id = await svc.saveRoutine({ title: 'Run', meta: routine() });
    await svc.setRoutinePaused(id, true);
    expect(sessions()).toEqual([]);
    expect(parseDescription(api.event(cal, id)!.description).fields.paused).toBe('yes');
    await svc.setRoutinePaused(id, false);
    expect(sessions()).toHaveLength(6);
  });

  it('deleting a routine removes the main entry and future sessions only', async () => {
    const id = await svc.saveRoutine({ title: 'Run', meta: routine({ timesPerPeriod: 2 }) });
    now = T(4, 12);
    await svc.sync();
    await svc.deleteRoutine(id);
    expect(api.event(cal, id)!.status).toBe('cancelled');
    const left = sessions();
    expect(left.length).toBe(2); // Tue Dec 1 and Wed Dec 2 already happened
    expect(left.every((e) => startOf(e)! < now)).toBe(true);
    expect(svc.getState().model.routines).toEqual([]);
  });

  it('editing the routine on its main entry in Google Calendar applies the change', async () => {
    const id = await svc.saveRoutine({ title: 'Run', meta: routine({ timesPerPeriod: 2 }) });
    api.userEditDescription(cal, id, (d) => d.replace('Times per week: 2', 'Times per week: 1'));
    await svc.sync();
    expect(svc.getState().model.routines[0].meta.timesPerPeriod).toBe(1);
    expect(sessions()).toHaveLength(6);
    expect(sessions().every((e) => e.extendedProperties!.private![PROP.gen] === '1')).toBe(true);
  });

  it('moving the main entry changes the start date', async () => {
    const id = await svc.saveRoutine({ title: 'Run', meta: routine() });
    api.userEdit(cal, id, { start: { date: '2026-12-14' }, end: { date: '2026-12-15' } });
    await svc.sync();
    expect(svc.getState().model.routines[0].meta.from).toEqual(T(14, 0));
    expect(startOf(sessions()[0])).toEqual(T(14, 8, 30));
  });

  it('the horizon rolls forward as time passes', async () => {
    await svc.saveRoutine({ title: 'Run', meta: routine() });
    expect(sessions()).toHaveLength(6);
    now = T(8, 10);
    await svc.sync();
    const all = sessions();
    expect(all).toHaveLength(7);
    expect(startOf(all[6])! >= T(11 + 31, 0)).toBe(true); // week of Jan 11
  });

  it('done sessions stay where they are', async () => {
    await svc.saveRoutine({ title: 'Run', meta: routine() });
    const s = sessions()[1];
    await svc.setOccurrenceDone(s.id, true);
    const e = api.event(cal, s.id)!;
    expect(e.summary).toBe('✓ Run');
    expect(startOf(e)).toEqual(startOf(s));
  });
});

describe('the 8-hour rule (default)', () => {
  beforeEach(() => boot(T(1, 10), { defaultFreeze: true }));

  it('is on by default', () => {
    expect(svc.getState().settings.freezeMinutes).toBe(8 * 60);
  });

  it('never moves a planned item that starts within 8 hours, even for urgent work', async () => {
    await svc.saveTask({ title: 'Soon', durationMin: 60 }); // planned 10:00, starts within 8h
    await svc.saveTask({ title: 'Fire', durationMin: 60, urgent: true, important: true });
    expect(startOf(byTitle('Soon'))).toEqual(T(1, 10));
    expect(startOf(byTitle('Fire'))).toEqual(T(1, 11));
  });

  it('new work still fills free gaps inside the 8 hours', async () => {
    api.userCreate(cal, 'Meeting', T(1, 10), T(1, 12));
    await svc.sync();
    await svc.saveTask({ title: 'Short', durationMin: 30 });
    expect(startOf(byTitle('Short'))).toEqual(T(1, 12));
  });

  it('items further out than 8 hours are still re-planned by priority', async () => {
    // fill today from 10:00 to 18:00 (8h) with frozen work, then two items land after 18:00
    for (let i = 0; i < 8; i++) await svc.saveTask({ title: `w${i}`, durationMin: 60, important: true });
    const low = await svc.saveTask({ title: 'Low', durationMin: 60 }); // 18:00 -> not frozen
    expect(startOf(api.event(cal, low))).toEqual(T(1, 18));
    await svc.saveTask({ title: 'Fire', durationMin: 60, urgent: true, important: true });
    expect(startOf(byTitle('Fire'))).toEqual(T(1, 18));
    expect(startOf(api.event(cal, low))).toEqual(T(1, 19));
    expect(startOf(byTitle('w0'))).toEqual(T(1, 10));
  });

  it('once time passes, items inside the window freeze', async () => {
    const id = await svc.saveTask({ title: 'Tomorrow', durationMin: 60, notBefore: T(2, 9) }); // Wed 09:00, 23h away
    now = T(2, 2); // 7h before
    await svc.saveTask({ title: 'Fire', durationMin: 60, urgent: true, important: true, notBefore: T(2, 9) });
    expect(startOf(api.event(cal, id))).toEqual(T(2, 9));
    expect(startOf(byTitle('Fire'))).toEqual(T(2, 10));
  });

  it('editing a routine applies to its sessions within 8 hours too (unless pinned)', async () => {
    const id = await svc.saveRoutine({ title: 'Run', meta: routine({ timesPerPeriod: 1, durationMin: 45 }) });
    const first = sessions()[0];
    expect(startOf(first)).toEqual(T(1, 10)); // within 8h
    // cosmetic/scheduling edit: window moves to the evening -> today's session follows
    await svc.saveRoutine({ id, title: 'Run', meta: routine({ timesPerPeriod: 1, durationMin: 45, window: { start: 18 * 60, end: 20 * 60 } }) });
    expect(api.event(cal, first.id)!.status).toBe('confirmed');
    expect(startOf(api.event(cal, first.id))).toEqual(T(1, 18));
    // structural edit: regenerated, nothing duplicated this week
    await svc.saveRoutine({ id, title: 'Run', meta: routine({ timesPerPeriod: 2, durationMin: 45, window: { start: 18 * 60, end: 20 * 60 } }) });
    const thisWeek = sessions().filter((e) => startOf(e)! < T(7, 0));
    expect(thisWeek).toHaveLength(2);
    expect(startOf(thisWeek[0])).toEqual(T(1, 18));
  });

  it('editing one item does not unfreeze the others', async () => {
    const a = await svc.saveTask({ title: 'A', durationMin: 60 }); // 10:00
    const b = await svc.saveTask({ title: 'B', durationMin: 60 }); // 11:00
    await svc.saveTask({ id: b, title: 'B', durationMin: 60, urgent: true, important: true });
    // B is re-planned (earliest free slot is still 11:00 because A is frozen), A stays put
    expect(startOf(api.event(cal, a))).toEqual(T(1, 10));
    expect(startOf(api.event(cal, b))).toEqual(T(1, 11));
  });

  it('pausing still removes sessions inside the window (explicit choice)', async () => {
    const id = await svc.saveRoutine({ title: 'Run', meta: routine() });
    await svc.setRoutinePaused(id, true);
    expect(sessions()).toEqual([]);
  });

  it('can be changed in settings', async () => {
    await svc.saveSettings({ ...svc.getState().settings, freezeMinutes: 0 });
    await svc.saveTask({ title: 'Soon', durationMin: 60 });
    await svc.saveTask({ title: 'Fire', durationMin: 60, urgent: true, important: true });
    expect(startOf(byTitle('Fire'))).toEqual(T(1, 10));
  });
});

describe('your edits win over the 8-hour rule', () => {
  beforeEach(() => boot(T(1, 10), { defaultFreeze: true }));

  it('setting "not before" on a task planned right now moves it', async () => {
    const id = await svc.saveTask({ title: 'Report', durationMin: 60 });
    expect(startOf(api.event(cal, id))).toEqual(T(1, 10)); // now, i.e. inside the 8 hours
    await svc.saveTask({ id, title: 'Report', durationMin: 60, notBefore: T(2, 0) });
    expect(startOf(api.event(cal, id))).toEqual(T(2, 8, 30));
    // and it stays there on later syncs
    await svc.sync();
    expect(startOf(api.event(cal, id))).toEqual(T(2, 8, 30));
  });

  it('works for a task whose planned start already passed a few minutes ago', async () => {
    const id = await svc.saveTask({ title: 'Report', durationMin: 60 }); // 10:00-11:00
    now = T(1, 10, 7);
    await svc.saveTask({ id, title: 'Report', durationMin: 60, notBefore: T(2, 9) });
    expect(startOf(api.event(cal, id))).toEqual(T(2, 9));
  });

  it('"not before" typed into Google Calendar is applied on the next sync / Re-plan', async () => {
    const id = await svc.saveTask({ title: 'Report', durationMin: 60 });
    api.userEditDescription(cal, id, (d) => d.replace('Not before: none', 'Not before: 2026-12-02 14:00'));
    await svc.sync();
    expect(startOf(api.event(cal, id))).toEqual(T(2, 14));
    expect(svc.getState().log.some((l) => l.text.includes('changed in Google Calendar'))).toBe(true);
  });

  it('a "not before" that the current slot breaks is fixed by Re-plan even without an edit flag', async () => {
    const id = await svc.saveTask({ title: 'Report', durationMin: 60 });
    // simulate an old version that wrote the value without re-planning: snapshot and description both say tomorrow
    const ev = api.event(cal, id)!;
    const desc = ev.description!.replace('Not before: none', 'Not before: 2026-12-02 09:00');
    const snap = JSON.parse(ev.extendedProperties!.private![PROP.meta]);
    snap.notBefore = T(2, 9).toISOString();
    api.userEdit(cal, id, { description: desc, extendedProperties: { private: { ...ev.extendedProperties!.private!, [PROP.meta]: JSON.stringify(snap) } } });
    await svc.sync();
    expect(startOf(api.event(cal, id))).toEqual(T(2, 9));
  });

  it('changing the priority of a task inside the window re-plans it', async () => {
    await svc.saveTask({ title: 'Blocker', durationMin: 60, fixedStart: T(1, 11) });
    const id = await svc.saveTask({ title: 'Flexible', durationMin: 60 }); // 10:00
    const other = await svc.saveTask({ title: 'Other', durationMin: 60 }); // 12:00
    await svc.setTaskPriority(other, true, true);
    // "Other" is re-planned but the frozen "Flexible" keeps 10:00, so 12:00 is still the earliest
    expect(startOf(api.event(cal, other))).toEqual(T(1, 12));
    expect(startOf(api.event(cal, id))).toEqual(T(1, 10));
  });

  it('a shorter duration in the editor re-plans; resizing in the week view stays in place', async () => {
    api.userCreate(cal, 'Meeting', T(1, 10, 30), T(1, 11));
    await svc.sync();
    const id = await svc.saveTask({ title: 'Long', durationMin: 120 }); // 11:00-13:00 (10:00-10:30 too short)
    expect(startOf(api.event(cal, id))).toEqual(T(1, 11));
    await svc.saveTask({ id, title: 'Long', durationMin: 30 });
    expect(startOf(api.event(cal, id))).toEqual(T(1, 10)); // now fits before the meeting
    await svc.setTaskDuration(id, 60); // drag-resize keeps the start
    expect(startOf(api.event(cal, id))).toEqual(T(1, 10));
    expect(endOf(api.event(cal, id))).toEqual(T(1, 11));
  });

  it('a task already running is not moved by unrelated edits', async () => {
    const id = await svc.saveTask({ title: 'Running task', durationMin: 60 }); // 10:00
    now = T(1, 10, 20);
    await svc.saveTask({ id, title: 'Running task', durationMin: 90, important: true });
    expect(startOf(api.event(cal, id))).toEqual(T(1, 10));
    expect(endOf(api.event(cal, id))).toEqual(T(1, 11, 30));
  });

  it('changing a label window moves a frozen task that no longer fits', async () => {
    api.userCreate(cal, 'Block', T(1, 10), T(1, 17));
    await svc.sync();
    const id = await svc.saveTask({ title: 'Office work', durationMin: 60, labels: ['Work'] });
    expect(startOf(api.event(cal, id))).toEqual(T(1, 17)); // inside the 8 hours
    const work = svc.getState().settings.labels.find((l) => l.name === 'Work')!;
    await svc.updateLabel(work.id, { window: { days: [1, 2, 3, 4, 5], start: 9 * 60, end: 17 * 60 } });
    expect(startOf(api.event(cal, id))).toEqual(T(2, 9));
  });

  it('unpinning re-plans the item right away', async () => {
    const id = await svc.saveTask({ title: 'Pinned', durationMin: 60, fixedStart: T(1, 15) });
    await svc.setTaskLocked(id, false);
    expect(startOf(api.event(cal, id))).toEqual(T(1, 10));
  });

  it('a routine window edited in Google Calendar moves today\'s session', async () => {
    const id = await svc.saveRoutine({ title: 'Run', meta: routine({ timesPerPeriod: 1 }) });
    const first = sessions()[0];
    expect(startOf(first)).toEqual(T(1, 10));
    api.userEditDescription(cal, id, (d) => d.replace('Window: any', 'Window: 18:00-20:00'));
    await svc.sync();
    expect(startOf(api.event(cal, first.id))).toEqual(T(1, 18));
  });
});

describe('moving & pinning from the app', () => {
  beforeEach(() => boot(T(1, 10), { defaultFreeze: true }));

  it('moving a task pins it at the new time; re-planning never moves it', async () => {
    const id = await svc.saveTask({ title: 'Move me', durationMin: 60 });
    await svc.moveTask(id, T(3, 15));
    let e = api.event(cal, id)!;
    expect(startOf(e)).toEqual(T(3, 15));
    expect(endOf(e)).toEqual(T(3, 16));
    expect(parseDescription(e.description).fields.locked).toBe('yes');
    // lots of urgent work that would love that slot
    for (let i = 0; i < 30; i++) await svc.saveTask({ title: `u${i}`, durationMin: 60, urgent: true, important: true });
    now = T(2, 12);
    await svc.sync();
    e = api.event(cal, id)!;
    expect(startOf(e)).toEqual(T(3, 15));
    const urgent = live().filter((x) => /^u\d+$/.test(x.summary ?? ''));
    expect(urgent.every((x) => endOf(x)! <= T(3, 15) || startOf(x)! >= T(3, 16))).toBe(true);
  });

  it('moving can also change the duration', async () => {
    const id = await svc.saveTask({ title: 'Grow', durationMin: 30 });
    await svc.moveTask(id, T(2, 14), 90);
    expect(endOf(api.event(cal, id))).toEqual(T(2, 15, 30));
    expect(svc.getState().model.tasks[0].meta.durationMin).toBe(90);
  });

  it('resizing a flexible task keeps it flexible', async () => {
    await svc.saveSettings({ ...svc.getState().settings, freezeMinutes: 0 });
    const id = await svc.saveTask({ title: 'Resize', durationMin: 30 });
    await svc.setTaskDuration(id, 120);
    const t = svc.getState().model.tasks[0];
    expect(t.meta.durationMin).toBe(120);
    expect(t.meta.locked).toBe(false);
    expect(endOf(api.event(cal, id))).toEqual(T(1, 12));
  });

  it('pinning a planned task locks it where the planner put it', async () => {
    await svc.saveSettings({ ...svc.getState().settings, freezeMinutes: 0 });
    const id = await svc.saveTask({ title: 'Pin me', durationMin: 60 });
    await svc.setTaskLocked(id, true);
    await svc.saveTask({ title: 'Fire', durationMin: 60, urgent: true, important: true });
    expect(startOf(api.event(cal, id))).toEqual(T(1, 10));
    expect(startOf(byTitle('Fire'))).toEqual(T(1, 11));
    await svc.setTaskLocked(id, false);
    expect(startOf(api.event(cal, id))).toEqual(T(1, 11));
    expect(startOf(byTitle('Fire'))).toEqual(T(1, 10));
  });

  it('moving an unscheduled (⚠) task places and pins it', async () => {
    const id = await svc.saveTask({ title: 'Huge', durationMin: 15 * 60 });
    expect(api.event(cal, id)!.start?.date).toBeDefined();
    await svc.moveTask(id, T(5, 7));
    const e = api.event(cal, id)!;
    expect(startOf(e)).toEqual(T(5, 7));
    expect(e.start?.date).toBeUndefined();
    expect(e.summary).toBe('Huge');
    expect(e.transparency).toBe('opaque');
  });

  it('moving a session pins it and the routine re-plans around it', async () => {
    await svc.saveSettings({ ...svc.getState().settings, freezeMinutes: 0 });
    await svc.saveRoutine({ title: 'Run', meta: routine({ timesPerPeriod: 2, minRestDays: 1 }) });
    const [s0, s1] = sessions();
    await svc.moveOccurrence(s0.id, T(3, 18), T(3, 19)); // Thu evening, 1h long
    expect(startOf(api.event(cal, s0.id))).toEqual(T(3, 18));
    expect(endOf(api.event(cal, s0.id))).toEqual(T(3, 19));
    expect(parseDescription(api.event(cal, s0.id)!.description).fields.locked).toBe('yes');
    // the other session keeps a rest day away from Thursday: Tue (today) is fine
    expect(startOf(api.event(cal, s1.id))).toEqual(T(1, 10));
    await svc.sync();
    expect(startOf(api.event(cal, s0.id))).toEqual(T(3, 18));
  });

  it('pinned sessions survive a routine change', async () => {
    await svc.saveSettings({ ...svc.getState().settings, freezeMinutes: 0 });
    const id = await svc.saveRoutine({ title: 'Run', meta: routine({ timesPerPeriod: 1 }) });
    const next = sessions()[1]; // week of Dec 7
    await svc.setOccurrenceLocked(next.id, true);
    await svc.saveRoutine({ id, title: 'Run', meta: routine({ timesPerPeriod: 2 }) });
    expect(api.event(cal, next.id)!.status).toBe('confirmed');
    const week2 = sessions().filter((e) => startOf(e)! >= T(7, 0) && startOf(e)! < T(14, 0));
    expect(week2).toHaveLength(2);
    expect(week2.some((e) => e.id === next.id)).toBe(true);
  });

  it('rejects invalid moves', async () => {
    const id = await svc.saveTask({ title: 'x', durationMin: 30 });
    await expect(svc.moveTask(id, T(2, 9), 0)).rejects.toThrow(/Duration/);
    await expect(svc.setTaskDuration(id, 25 * 60)).rejects.toThrow(/Duration/);
  });
});

describe('labels & settings', () => {
  beforeEach(() => boot());

  it('many labels with long names and windows still save (settings no longer limited to ~1 KB)', async () => {
    for (let i = 0; i < 25; i++) await svc.addLabel(`A fairly long label name number ${i} ✨`, String((i % 11) + 1), { days: [1, 2, 3], start: 540, end: 1020 });
    expect(svc.getState().settings.labels).toHaveLength(31);
    expect(storedSettings(cal)?.labels).toHaveLength(31);
    expect(storedSettings(cal)?.labels.at(-1)?.name).toBe('A fairly long label name number 24 ✨');
    const fresh = new PlannerService({ api, clock, calendarName: 'Planning' });
    await fresh.init();
    expect(fresh.getState().settings.labels).toHaveLength(31);
  });

  it('adds, renames and deletes labels, updating events', async () => {
    await svc.addLabel('Study', '3');
    const id = await svc.saveTask({ title: 'Read', durationMin: 30, labels: ['Study'] });
    expect(api.event(cal, id)!.colorId).toBe('3');
    const label = svc.getState().settings.labels.find((l) => l.name === 'Study')!;
    await svc.updateLabel(label.id, { name: 'Learning', colorId: '7' });
    let e = api.event(cal, id)!;
    expect(parseDescription(e.description).fields.labels).toBe('Learning');
    expect(e.colorId).toBe('7');
    await svc.deleteLabel(label.id);
    e = api.event(cal, id)!;
    expect(parseDescription(e.description).fields.labels).toBe('none');
    await expect(svc.addLabel('work', '1')).rejects.toThrow(/exists/);
  });

  it('label windows restrict scheduling', async () => {
    await svc.addLabel('Office', '9', { days: [1, 2, 3, 4, 5], start: 9 * 60, end: 17 * 60 });
    now = T(5, 10); // Saturday
    await svc.saveTask({ title: 'Report', durationMin: 60, labels: ['Office'] });
    expect(startOf(byTitle('Report'))).toEqual(T(7, 9)); // Monday 09:00
  });

  it('settings are stored in the calendar and survive a reload', async () => {
    const s = svc.getState().settings;
    await svc.saveSettings({ ...s, workingHours: s.workingHours.map((h) => ({ ...h, start: 9 * 60 })), bufferMinutes: 15 });
    const other = new PlannerService({ api, clock, calendarName: 'Planning' });
    await other.init();
    expect(other.getState().settings.bufferMinutes).toBe(15);
    expect(other.getState().settings.workingHours[2].start).toBe(540);
  });

  it('changing working hours re-plans', async () => {
    now = T(1, 7);
    await svc.saveTask({ title: 'Early', durationMin: 30 });
    expect(startOf(byTitle('Early'))).toEqual(T(1, 8, 30));
    const s = svc.getState().settings;
    await svc.saveSettings({ ...s, workingHours: s.workingHours.map((h) => ({ ...h, start: 7 * 60 })) });
    expect(startOf(byTitle('Early'))).toEqual(T(1, 7));
  });

  it('disabled days are skipped', async () => {
    const s = svc.getState().settings;
    now = T(5, 22, 50); // Saturday late
    await svc.saveSettings({ ...s, workingHours: s.workingHours.map((h, i) => (i === 0 ? { ...h, enabled: false } : h)) });
    await svc.saveTask({ title: 'Mon', durationMin: 30 });
    expect(startOf(byTitle('Mon'))).toEqual(T(7, 8, 30));
  });
});

describe('robustness', () => {
  beforeEach(() => boot());

  it('an expired Google session puts the app in "auth" state and resume recovers', async () => {
    api.failWith = (m) => (m === 'listEvents' ? new AuthError() : undefined);
    await expect(svc.sync()).rejects.toThrow();
    expect(svc.getState().phase).toBe('auth');
    api.failWith = undefined;
    await svc.resume();
    expect(svc.getState().phase).toBe('ready');
  });

  it('a failing write is reported and the next sync repairs it', async () => {
    let fail = true;
    api.failWith = (m) => (m === 'insertEvent' && fail ? ((fail = false), new Error('boom')) : undefined);
    await expect(svc.saveTask({ title: 'Retry', durationMin: 30 })).rejects.toThrow(/boom/);
    expect(svc.getState().error).toContain('boom');
    expect(byTitle('Retry')).toBeUndefined();
    await svc.saveTask({ title: 'Retry', durationMin: 30 });
    expect(byTitle('Retry')).toBeDefined();
  });

  it('operations are serialized (no interleaving)', async () => {
    await Promise.all([
      svc.saveTask({ title: 'p1', durationMin: 30 }),
      svc.saveTask({ title: 'p2', durationMin: 30 }),
      svc.saveTask({ title: 'p3', durationMin: 30 }),
      svc.sync(),
    ]);
    const starts = ['p1', 'p2', 'p3'].map((t) => startOf(byTitle(t))!.getTime());
    expect(new Set(starts).size).toBe(3);
    expect(live().filter((e) => e.extendedProperties?.private?.plannerKind === 'task')).toHaveLength(3);
  });

  it('two devices planning at once do not duplicate routine sessions', async () => {
    await svc.saveRoutine({ title: 'Run', meta: routine() });
    const other = new PlannerService({ api, clock, calendarName: 'Planning' });
    await Promise.all([other.init(), svc.sync()]);
    expect(sessions()).toHaveLength(6);
  });

  it('handles a whole month of activity without overlaps', async () => {
    await svc.saveRoutine({ title: 'Run', meta: routine({ timesPerPeriod: 3, minRestDays: 1 }) });
    await svc.saveRoutine({ title: 'Read', meta: routine({ repeat: 'daily', durationMin: 30, window: { start: 21 * 60, end: 23 * 60 } }) });
    for (let i = 0; i < 25; i++) {
      await svc.saveTask({ title: `t${i}`, durationMin: 30 + (i % 4) * 30, urgent: i % 3 === 0, important: i % 2 === 0, hardDeadline: i % 5 === 0 ? addDays(now, 2 + (i % 4)) : null });
    }
    for (let d = 0; d < 10; d++) {
      now = addDays(now, 3);
      await svc.sync();
    }
    const timedEvents = live().filter((e) => e.start?.dateTime && e.transparency !== 'transparent');
    const ivs = timedEvents.map((e) => ({ s: startOf(e)!.getTime(), e: endOf(e)!.getTime(), t: e.summary })).sort((a, b) => a.s - b.s);
    for (let i = 1; i < ivs.length; i++) expect(ivs[i].s).toBeGreaterThanOrEqual(ivs[i - 1].e);
    expect(issues('late')).toEqual([]);
  });
});
