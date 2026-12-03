import { parseQuickAdd, parseWhen } from './quickAdd';

const NOW = new Date(2026, 11, 1, 10, 0); // Tuesday

describe('parseQuickAdd', () => {
  it('plain title', () => {
    expect(parseQuickAdd('Buy milk', NOW)).toMatchObject({ title: 'Buy milk', durationMin: null, urgent: false, important: false, labels: [] });
  });

  it('duration, priority and labels', () => {
    const r = parseQuickAdd('Write report 1h30 !! #work #Deep_work', NOW);
    expect(r).toMatchObject({ title: 'Write report', durationMin: 90, urgent: true, important: true, labels: ['work', 'Deep work'] });
  });

  it('single markers', () => {
    expect(parseQuickAdd('a ! 45m', NOW)).toMatchObject({ title: 'a', urgent: true, important: false, durationMin: 45 });
    expect(parseQuickAdd('a *', NOW)).toMatchObject({ urgent: false, important: true });
  });

  it('dates', () => {
    const r = parseQuickAdd('Taxes by:2026-12-05 17:00 due:tomorrow after:thu', NOW);
    expect(r.title).toBe('Taxes');
    expect(r.hardDeadline).toEqual(new Date(2026, 11, 5, 17, 0));
    expect(r.softDeadline).toEqual(new Date(2026, 11, 2, 23, 59));
    expect(r.notBefore).toEqual(new Date(2026, 11, 3, 0, 0));
  });

  it('fixed start pins the task', () => {
    expect(parseQuickAdd('Call mum at:fri 18:30 30m', NOW).fixedStart).toEqual(new Date(2026, 11, 4, 18, 30));
    expect(parseQuickAdd('Dentist at:2026-12-09', NOW).fixedStart).toEqual(new Date(2026, 11, 9, 9, 0));
  });

  it('keeps numbers that are not durations in the title', () => {
    expect(parseQuickAdd('Read chapter 12', NOW)).toMatchObject({ title: 'Read chapter 12', durationMin: null });
    expect(parseQuickAdd('Call 3 people 20m', NOW)).toMatchObject({ title: 'Call 3 people', durationMin: 20 });
  });

  it('reports bad dates', () => {
    const r = parseQuickAdd('x by:someday', NOW);
    expect(r.errors).toHaveLength(1);
    expect(r.hardDeadline).toBeNull();
  });
});

describe('parseWhen', () => {
  it('weekday names mean the next such day', () => {
    expect(parseWhen('tue', NOW, 0)).toEqual(new Date(2026, 11, 8));
    expect(parseWhen('Wednesday', NOW, 60)).toEqual(new Date(2026, 11, 2, 1, 0));
    expect(parseWhen('mon 9:00', NOW, 0)).toEqual(new Date(2026, 11, 7, 9, 0));
    expect(parseWhen('nope', NOW, 0)).toBeNull();
  });
});
