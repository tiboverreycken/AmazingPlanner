import {
  cleanTitle, defaultRoutineMeta, defaultTaskMeta, htmlToText, metaFromJson, metaToJson, parseBool, parseDays,
  parseDescription, parseLabels, parseRepeat, parseTimes, parseWindow, readOccurrenceMeta, readRoutineMeta, readTaskMeta,
  serializeOccurrence, serializeRoutine, serializeTask, snapshot,
} from './metadata';
import type { RoutineMeta, TaskMeta } from './types';

const task = (o: Partial<TaskMeta> = {}): TaskMeta => ({ ...defaultTaskMeta(90), ...o });

describe('task description round trip', () => {
  it('serializes a readable block and parses it back identically', () => {
    const m = task({
      softDeadline: new Date(2026, 11, 5, 17, 0),
      hardDeadline: new Date(2026, 11, 7, 23, 0),
      urgent: true,
      labels: ['Work', 'Deep work'],
    });
    const desc = serializeTask('Draft the intro first.', m);
    expect(desc).toContain('Draft the intro first.');
    expect(desc).toContain('--- Planner ---');
    expect(desc).toContain('Duration: 1h 30m');
    expect(desc).toContain('Soft deadline: 2026-12-05 17:00');
    expect(desc).toContain('Hard deadline: 2026-12-07 23:00');
    expect(desc).toContain('Labels: Work, Deep work');
    const p = parseDescription(desc);
    expect(p.hasBlock).toBe(true);
    expect(p.notes).toBe('Draft the intro first.');
    const back = readTaskMeta(p.fields, defaultTaskMeta());
    expect(back.warnings).toEqual([]);
    expect(back.meta).toEqual(m);
  });

  it('works without notes', () => {
    const desc = serializeTask('', task());
    expect(desc.startsWith('--- Planner ---')).toBe(true);
    expect(parseDescription(desc).notes).toBe('');
  });

  it('reads values a human typed in Google Calendar (lenient formats)', () => {
    const p = parseDescription(`notes
--- planner ---
type: task
duration: 2h
soft deadline: 2026-12-05
deadline: 2026-12-08 12:00
not before: 2026-12-02
locked: YES
urgent: y
important: true
labels: #work; errand
status: Done`);
    const r = readTaskMeta(p.fields, defaultTaskMeta());
    expect(r.warnings).toEqual([]);
    expect(r.meta.durationMin).toBe(120);
    expect(r.meta.softDeadline).toEqual(new Date(2026, 11, 5, 23, 59));
    expect(r.meta.hardDeadline).toEqual(new Date(2026, 11, 8, 12, 0));
    expect(r.meta.notBefore).toEqual(new Date(2026, 11, 2, 0, 0));
    expect(r.meta.locked).toBe(true);
    expect(r.meta.urgent).toBe(true);
    expect(r.meta.important).toBe(true);
    expect(r.meta.labels).toEqual(['work', 'errand']);
    expect(r.meta.status).toBe('done');
  });

  it('keeps the previous value and warns when a value cannot be read', () => {
    const fallback = task({ durationMin: 30, hardDeadline: new Date(2026, 11, 7, 12) });
    const p = parseDescription('--- Planner ---\nDuration: forever\nHard deadline: next friday\nUrgent: maybe');
    const r = readTaskMeta(p.fields, fallback);
    expect(r.meta.durationMin).toBe(30);
    expect(r.meta.hardDeadline).toEqual(new Date(2026, 11, 7, 12));
    expect(r.meta.urgent).toBe(false);
    expect(r.warnings).toHaveLength(3);
  });

  it('"none" clears a deadline', () => {
    const p = parseDescription('--- Planner ---\nHard deadline: none\nSoft deadline: -');
    const r = readTaskMeta(p.fields, task({ hardDeadline: new Date(), softDeadline: new Date() }));
    expect(r.meta.hardDeadline).toBeNull();
    expect(r.meta.softDeadline).toBeNull();
  });

  it('ignores lines after the end marker (help text)', () => {
    const p = parseDescription('--- Planner ---\nUrgent: yes\n---------------\nUrgent: no');
    expect(p.fields.urgent).toBe('yes');
  });

  it('without a block everything is notes', () => {
    const p = parseDescription('Just some text\nwith: a colon');
    expect(p.hasBlock).toBe(false);
    expect(p.fields).toEqual({});
    expect(p.notes).toBe('Just some text\nwith: a colon');
  });
});

describe('HTML descriptions (Google Calendar web editor)', () => {
  const html =
    'Bring <b>laptop</b> &amp; charger<br><br>--- Planner ---<br>Type: task<br>Duration: 45m<br>Urgent:&nbsp;yes<br>Labels: Work<br>---------------<br>help';

  it('converts html to text', () => {
    expect(htmlToText('a<br>b<div>c</div>d&nbsp;e &lt;x&gt; &#39;q&#39;')).toBe("a\nbc\nd e <x> 'q'");
    expect(htmlToText('plain & simple')).toBe('plain & simple');
  });

  it('parses fields and keeps the raw html notes', () => {
    const p = parseDescription(html);
    expect(p.isHtml).toBe(true);
    expect(p.notes).toBe('Bring laptop & charger');
    expect(p.notesRaw).toBe('Bring <b>laptop</b> &amp; charger');
    const r = readTaskMeta(p.fields, defaultTaskMeta());
    expect(r.meta.durationMin).toBe(45);
    expect(r.meta.urgent).toBe(true);
    expect(r.meta.labels).toEqual(['Work']);
  });

  it('re-serializes in html mode, keeping the formatted notes', () => {
    const p = parseDescription(html);
    const out = serializeTask(p.notesRaw, readTaskMeta(p.fields, defaultTaskMeta()).meta, true);
    expect(out.startsWith('Bring <b>laptop</b> &amp; charger<br><br>--- Planner ---<br>')).toBe(true);
    expect(parseDescription(out).fields.duration).toBe('45m');
  });

  it('handles <div> paragraphs', () => {
    const p = parseDescription('<div>--- Planner ---</div><div>Duration: 1h</div><div>Important: yes</div>');
    expect(p.fields.duration).toBe('1h');
    expect(p.fields.important).toBe('yes');
  });
});

describe('value parsers', () => {
  it('parseBool', () => {
    expect(parseBool('Yes')).toBe(true);
    expect(parseBool('✓')).toBe(true);
    expect(parseBool('no')).toBe(false);
    expect(parseBool('')).toBe(false);
    expect(parseBool('perhaps')).toBeNull();
  });

  it('parseDays', () => {
    expect(parseDays('Mon, Thu')).toEqual([1, 4]);
    expect(parseDays('monday thursday')).toEqual([1, 4]);
    expect(parseDays('Fri/Mon')).toEqual([1, 5]);
    expect(parseDays('Tue and Sat')).toEqual([2, 6]);
    expect(parseDays('weekdays')).toEqual([1, 2, 3, 4, 5]);
    expect(parseDays('weekends')).toEqual([0, 6]);
    expect(parseDays('any')).toEqual([]);
    expect(parseDays('Mon, Funday')).toBeNull();
  });

  it('parseTimes', () => {
    expect(parseTimes('07:00')).toEqual([420]);
    expect(parseTimes('07:00, 19:30')).toEqual([420, 1170]);
    expect(parseTimes('any')).toEqual([]);
    expect(parseTimes('25:00')).toBeNull();
  });

  it('parseWindow', () => {
    expect(parseWindow('06:30-09:00')).toEqual({ start: 390, end: 540 });
    expect(parseWindow('6:30 – 9')).toEqual({ start: 390, end: 540 });
    expect(parseWindow('18:00 to 22:00')).toEqual({ start: 1080, end: 1320 });
    expect(parseWindow('any')).toBeNull();
    expect(parseWindow('09:00-08:00')).toBeUndefined();
    expect(parseWindow('morning')).toBeUndefined();
  });

  it('parseRepeat', () => {
    expect(parseRepeat('weekly')).toEqual({ repeat: 'weekly', intervalDays: 7 });
    expect(parseRepeat('Daily')).toEqual({ repeat: 'daily', intervalDays: 1 });
    expect(parseRepeat('every 3 days')).toEqual({ repeat: 'interval', intervalDays: 3 });
    expect(parseRepeat('every 1 day')).toEqual({ repeat: 'daily', intervalDays: 1 });
    expect(parseRepeat('fortnightly')).toBeNull();
  });

  it('parseLabels de-duplicates case-insensitively', () => {
    expect(parseLabels('Work, work, Health')).toEqual(['Work', 'Health']);
    expect(parseLabels('none')).toEqual([]);
  });

  it('cleanTitle strips status prefixes', () => {
    expect(cleanTitle('✓ Write report')).toBe('Write report');
    expect(cleanTitle('⚠ Write report')).toBe('Write report');
    expect(cleanTitle('🔁 Running')).toBe('Running');
    expect(cleanTitle('')).toBe('(untitled)');
  });
});

describe('routine description', () => {
  const base: RoutineMeta = {
    ...defaultRoutineMeta(new Date(2026, 11, 1), 45),
    repeat: 'weekly',
    timesPerPeriod: 2,
    days: [1, 3, 5],
    window: { start: 390, end: 540 },
    minRestDays: 1,
    labels: ['Health'],
    important: true,
  };

  it('round trips', () => {
    const desc = serializeRoutine('Easy pace.', base);
    expect(desc).toContain('Repeat: weekly');
    expect(desc).toContain('Times per week: 2');
    expect(desc).toContain('Days: Mon, Wed, Fri');
    expect(desc).toContain('Window: 06:30-09:00');
    expect(desc).toContain('Time: any');
    expect(desc).toContain('From: 2026-12-01');
    const p = parseDescription(desc);
    const r = readRoutineMeta(p.fields, defaultRoutineMeta(new Date(2020, 0, 1)));
    expect(r.warnings).toEqual([]);
    expect(r.meta).toEqual(base);
  });

  it('round trips interval routines with fixed times and an end date', () => {
    const m: RoutineMeta = { ...base, repeat: 'interval', intervalDays: 3, days: [], fixedTimes: [420, 1140], timesPerPeriod: 1, until: new Date(2027, 0, 31) };
    const r = readRoutineMeta(parseDescription(serializeRoutine('', m)).fields, defaultRoutineMeta(new Date()));
    expect(r.meta).toEqual(m);
  });

  it('accepts human edits', () => {
    const p = parseDescription('--- Planner routine ---\nRepeat: daily\nTimes per day: 3\nTime: 9:00, 13:00, 17:00\nDays: weekdays\nPaused: yes');
    const r = readRoutineMeta(p.fields, base);
    expect(r.meta.repeat).toBe('daily');
    expect(r.meta.timesPerPeriod).toBe(3);
    expect(r.meta.fixedTimes).toEqual([540, 780, 1020]);
    expect(r.meta.days).toEqual([1, 2, 3, 4, 5]);
    expect(r.meta.paused).toBe(true);
  });

  it('warns on invalid values and keeps the old ones', () => {
    const p = parseDescription('--- Planner routine ---\nRepeat: sometimes\nTimes per week: lots\nDays: Mon, Blursday\nWindow: whenever');
    const r = readRoutineMeta(p.fields, base);
    expect(r.meta.repeat).toBe('weekly');
    expect(r.meta.timesPerPeriod).toBe(2);
    expect(r.meta.days).toEqual([1, 3, 5]);
    expect(r.meta.window).toEqual(base.window);
    expect(r.warnings).toHaveLength(4);
  });
});

describe('session description', () => {
  it('round trips locked/status and keeps session notes', () => {
    const ctx = { routineTitle: 'Running', periodLabel: 'week of 2026-11-30', index: 1, timesPerPeriod: 2, masterDate: new Date(2026, 11, 1) };
    const desc = serializeOccurrence('felt great', { type: 'occurrence', locked: true, status: 'done' }, ctx);
    expect(desc).toContain('Session: 2 of 2 (week of 2026-11-30)');
    expect(desc).toContain('main entry (all-day event on 2026-12-01)');
    const p = parseDescription(desc);
    expect(p.notes).toBe('felt great');
    expect(readOccurrenceMeta(p.fields, { type: 'occurrence', locked: false, status: 'open' }).meta).toEqual({ type: 'occurrence', locked: true, status: 'done' });
  });
});

describe('JSON snapshot', () => {
  it('round trips dates', () => {
    const m = task({ hardDeadline: new Date(2026, 11, 7, 23, 0), labels: ['x'] });
    expect(metaFromJson(metaToJson(m), 'task')).toEqual(m);
    const r = defaultRoutineMeta(new Date(2026, 11, 1));
    expect(metaFromJson(metaToJson(r), 'routine')).toEqual(r);
  });

  it('rejects wrong type / garbage', () => {
    expect(metaFromJson(metaToJson(task()), 'routine')).toBeNull();
    expect(metaFromJson('{oops', 'task')).toBeNull();
    expect(metaFromJson(undefined, 'task')).toBeNull();
  });

  it('is omitted when larger than the 1024 char property limit', () => {
    expect(snapshot(task())).toBeDefined();
    expect(snapshot(task({ labels: Array.from({ length: 100 }, (_, i) => `label-number-${i}`) }))).toBeUndefined();
  });
});
