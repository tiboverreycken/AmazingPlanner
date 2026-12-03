import { defaultTaskMeta, serializeTask } from './metadata';
import { buildModel, PROP, slotSignature } from './model';
import { computePlan, diffEvent, taskEventBody } from './planner';
import { defaultSettings } from './settings';
import { toRfc3339 } from './time';
import type { GEvent } from './types';

const NOW = new Date(2026, 11, 1, 10, 0);
const ctx = () => ({ settings: defaultSettings(), now: NOW, extraBusy: [], timeZone: 'Europe/Luxembourg' });

function ev(id: string, start: Date, end: Date, extra: Partial<GEvent> = {}): GEvent {
  return { id, status: 'confirmed', summary: id, start: { dateTime: toRfc3339(start) }, end: { dateTime: toRfc3339(end) }, ...extra };
}

describe('diffEvent', () => {
  const base = ev('a', new Date(2026, 11, 1, 10), new Date(2026, 11, 1, 11), {
    description: serializeTask('', defaultTaskMeta(60)),
    transparency: 'opaque',
    colorId: '9',
    extendedProperties: { private: { planner: '1', other: 'keep' } },
  });

  it('returns null when nothing changed (also with equivalent time formats)', () => {
    const same = { ...base, start: { dateTime: '2026-12-01T09:00:00Z' }, end: { dateTime: '2026-12-01T10:00:00.000Z' } };
    expect(diffEvent(base, same)).toBeNull();
  });

  it('only includes changed fields and keeps foreign private properties', () => {
    const d = diffEvent(base, { ...base, summary: 'b', extendedProperties: { private: { planner: '1', [PROP.slot]: 'x' } } })!;
    expect(Object.keys(d).sort()).toEqual(['extendedProperties', 'summary']);
    expect(d.extendedProperties!.private).toEqual({ planner: '1', other: 'keep', [PROP.slot]: 'x' });
  });

  it('ignores cosmetic differences in the description (HTML, help text)', () => {
    const html = base.description!.split('\n').join('<br>').replace('Edit the values', 'Change the values');
    expect(diffEvent({ ...base, description: html }, base)).toBeNull();
  });

  it('detects a meta change inside the description', () => {
    const changed = base.description!.replace('Urgent: no', 'Urgent: yes');
    expect(diffEvent(base, { ...base, description: changed })).toEqual({ description: changed });
  });

  it('switches between all-day and timed, clearing the other field for PATCH', () => {
    const d = diffEvent(base, { ...base, start: { date: '2026-12-01' }, end: { date: '2026-12-02' } })!;
    expect(d.start).toEqual({ date: '2026-12-01', dateTime: null, timeZone: null });
    const back = diffEvent({ ...base, start: { date: '2026-12-01' }, end: { date: '2026-12-02' } }, base)!;
    expect(back.start).toEqual({ dateTime: base.start!.dateTime, timeZone: undefined, date: null });
  });
});

describe('computePlan', () => {
  it('plans tasks from events and produces a minimal set of ops', () => {
    const t = { ...defaultTaskMeta(60), urgent: true };
    const body = taskEventBody(
      { id: 'aaaaa', title: 'A', notes: '', notesRaw: '', isHtml: false, meta: t, start: null, end: null, placeholder: false, createdAt: 1, warnings: [] },
      { start: new Date(2026, 11, 1, 10), end: new Date(2026, 11, 1, 11) },
      ctx(),
    );
    const events = new Map([[body.id, body]]);
    const model = buildModel(events.values(), { settings: defaultSettings(), now: NOW });
    expect(computePlan(model, events, ctx()).ops).toEqual([]);
  });

  it('treats a manual move as a pin and writes it back', () => {
    const body = taskEventBody(
      { id: 'bbbbb', title: 'B', notes: '', notesRaw: '', isHtml: false, meta: defaultTaskMeta(60), start: null, end: null, placeholder: false, createdAt: 1, warnings: [] },
      { start: new Date(2026, 11, 1, 10), end: new Date(2026, 11, 1, 11) },
      ctx(),
    );
    const moved = { ...body, start: { dateTime: toRfc3339(new Date(2026, 11, 2, 15)) }, end: { dateTime: toRfc3339(new Date(2026, 11, 2, 16)) } };
    const events = new Map([[moved.id, moved]]);
    const model = buildModel(events.values(), { settings: defaultSettings(), now: NOW });
    expect(model.tasks[0].meta.locked).toBe(true);
    expect(model.changes).toHaveLength(1);
    const plan = computePlan(model, events, ctx());
    expect(plan.ops).toHaveLength(1);
    const op = plan.ops[0];
    expect(op.type).toBe('patch');
    if (op.type === 'patch') {
      expect(op.body.start).toBeUndefined();
      expect(op.body.description).toContain('Locked: yes');
      expect(op.body.extendedProperties!.private![PROP.slot]).toBe(slotSignature(moved.start, moved.end));
    }
  });

  it('foreign recurring instances are blockers, not tasks', () => {
    const e = ev('ccccc', new Date(2026, 11, 1, 10), new Date(2026, 11, 1, 11), { recurringEventId: 'r', description: '--- Planner ---\nDuration: 1h' });
    const model = buildModel([e], { settings: defaultSettings(), now: NOW });
    expect(model.tasks).toEqual([]);
    expect(model.blockers).toHaveLength(1);
  });

  it('all-day busy events block the whole day, free ones do not', () => {
    const busy: GEvent = { id: 'ddddd', summary: 'Trip', start: { date: '2026-12-01' }, end: { date: '2026-12-02' }, transparency: 'opaque' };
    const model = buildModel([busy], { settings: defaultSettings(), now: NOW });
    model.tasks.push({ id: 'eeeee', title: 'T', notes: '', notesRaw: '', isHtml: false, meta: defaultTaskMeta(30), start: null, end: null, placeholder: false, createdAt: 1, isNew: true, warnings: [] });
    const plan = computePlan(model, new Map([[busy.id, busy]]), ctx());
    expect(plan.taskSlots.get('eeeee')!.start).toEqual(new Date(2026, 11, 2, 8, 30));
  });
});
