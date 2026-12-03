/**
 * Demo mode: the full app on an in-memory Google Calendar stored in localStorage.
 * Useful to try things out before creating a Google OAuth client.
 */
import { FakeCalendarApi, type FakeSnapshot } from './google/fakeCalendarApi';
import { defaultRoutineMeta } from './lib/metadata';
import { addDays, atMinutes, startOfDay, startOfWeek } from './lib/time';
import { PlannerService } from './state/service';

const KEY = 'planner.demoCalendar';

export function createDemoService(calendarName: string): { service: PlannerService; seed: () => Promise<void>; reset: () => void } {
  let api: FakeCalendarApi;
  let fresh = false;
  try {
    const raw = localStorage.getItem(KEY);
    api = raw ? FakeCalendarApi.fromSnapshot(JSON.parse(raw) as FakeSnapshot) : new FakeCalendarApi('demo@example.com');
    fresh = !raw;
  } catch {
    api = new FakeCalendarApi('demo@example.com');
    fresh = true;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  api.onChange = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        localStorage.setItem(KEY, JSON.stringify(api.toSnapshot()));
      } catch {
        /* storage full or disabled – demo still works in memory */
      }
    }, 200);
  };
  const service = new PlannerService({ api, calendarName });

  const seed = async () => {
    if (!fresh) return;
    fresh = false;
    const cal = service.getState().calendarId!;
    const today = startOfDay(new Date());
    const work = api.addCalendar('Work (demo)');
    const monday = startOfWeek(today, 1);
    for (let d = 0; d < 21; d++) {
      const day = addDays(monday, d);
      if (day.getDay() === 0 || day.getDay() === 6) continue;
      api.userCreate(work, 'Stand-up', atMinutes(day, 9 * 60 + 30), atMinutes(day, 9 * 60 + 45));
      if (d % 2 === 0) api.userCreate(work, 'Team meeting', atMinutes(day, 14 * 60), atMinutes(day, 15 * 60));
    }
    api.userCreate(cal, 'Dentist (fixed, created in Google Calendar)', atMinutes(addDays(today, 2), 11 * 60), atMinutes(addDays(today, 2), 12 * 60));
    await service.saveSettings({ ...service.getState().settings, busyCalendarIds: [work] });
    await service.saveRoutine({
      title: 'Running',
      meta: { ...defaultRoutineMeta(today, 45), repeat: 'weekly', timesPerPeriod: 2, minRestDays: 1, window: { start: 7 * 60, end: 20 * 60 }, important: true, labels: ['Health'], energy: 70 },
    });
    await service.saveRoutine({
      title: 'Lunch break',
      meta: { ...defaultRoutineMeta(today, 45), repeat: 'daily', days: [1, 2, 3, 4, 5], window: { start: 12 * 60, end: 14 * 60 }, labels: ['Break'], energy: 5 },
    });
    await service.saveRoutine({
      title: 'Weekly review',
      meta: { ...defaultRoutineMeta(today, 30), repeat: 'weekly', days: [5], fixedTimes: [16 * 60 + 30], important: true, labels: ['Work'], energy: 30 },
    });
    await service.saveTask({ title: 'Finish quarterly report', durationMin: 120, urgent: true, important: true, labels: ['Work'], energy: 85, hardDeadline: atMinutes(addDays(today, 2), 17 * 60) });
    await service.saveTask({ title: 'Reply to landlord', durationMin: 20, urgent: true, labels: ['Personal'], energy: 25 });
    await service.saveTask({ title: 'Plan next sprint', durationMin: 90, important: true, labels: ['Work'], energy: 60, softDeadline: atMinutes(addDays(today, 4), 12 * 60) });
    await service.saveTask({ title: 'Read design doc', durationMin: 45, important: true, labels: ['Work'], energy: 40 });
    await service.saveTask({ title: 'Clean up photo library', durationMin: 60, labels: ['Personal'] });
    await service.saveTask({ title: 'Buy birthday present', durationMin: 45, labels: ['Errand'], notBefore: addDays(today, 1), hardDeadline: atMinutes(addDays(today, 5), 18 * 60) });
    await service.saveTask({ title: 'Call with Sam', durationMin: 30, fixedStart: atMinutes(addDays(today, 1), 18 * 60), labels: ['Personal'] });
  };

  const reset = () => {
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
  };

  return { service, seed, reset };
}
