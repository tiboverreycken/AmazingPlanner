import { useMemo, useState } from 'react';
import { useAction, useCtx, usePlannerState } from '../state/context';
import { CommuteInput, DurationInput, EnergyInput, Field, LabelPicker, Modal, NumberInput, QuadrantBadge, Segmented, TimeInput, Toggle, WeekdayPicker } from './ui';
import { defaultRoutineMeta, normalizeRoutineMeta, periodNoun } from '../lib/metadata';
import { describeRoutine, expandRoutine } from '../lib/routines';
import { addDays, parseDateKey, startOfDay, toInputDate } from '../lib/time';
import type { Repeat, RoutineMeta } from '../lib/types';
import { findLabel } from '../lib/settings';

type TimeMode = 'any' | 'window' | 'fixed';

export function validateRoutine(m: RoutineMeta): string[] {
  const errs: string[] = [];
  if (m.repeat !== 'daily' && m.days.length > 0 && m.timesPerPeriod > m.days.length && m.repeat === 'weekly') {
    errs.push(`${m.timesPerPeriod} sessions per week need at least ${m.timesPerPeriod} allowed days.`);
  }
  if (m.repeat === 'weekly' && m.days.length === 0 && m.timesPerPeriod > 7) errs.push('At most 7 sessions per week (one per day).');
  if (m.repeat === 'weekly' && m.days.length === 0 && m.timesPerPeriod * (m.minRestDays + 1) > 7 + m.minRestDays) {
    errs.push(`${m.timesPerPeriod} sessions with ${m.minRestDays} rest day(s) in between do not fit in one week.`);
  }
  if (m.repeat === 'interval' && m.timesPerPeriod > m.intervalDays) errs.push(`At most ${m.intervalDays} sessions per ${m.intervalDays}-day block.`);
  if (m.window && m.window.end - m.window.start < m.durationMin) errs.push('The time window is shorter than the session.');
  if (m.repeat === 'daily' && m.fixedTimes.length > 0 && m.fixedTimes.length !== m.timesPerPeriod) errs.push(`Give ${m.timesPerPeriod} fixed time(s), one per session.`);
  if (m.repeat === 'daily' && m.fixedTimes.length > 1) {
    const sorted = [...m.fixedTimes].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) if (sorted[i] - sorted[i - 1] < m.durationMin) errs.push('Fixed times overlap each other.');
  }
  if (m.until && m.until < m.from) errs.push('“Until” is before “From”.');
  return [...new Set(errs)];
}

export function RoutineEditor({ id }: { id?: string }) {
  const { service, openEditor, now } = useCtx();
  const state = usePlannerState();
  const run = useAction();
  const routine = id ? state.model.routines.find((r) => r.id === id) : undefined;
  const initial = routine?.meta ?? { ...defaultRoutineMeta(now, 30), durationMin: state.settings.defaultDurationMin > 60 ? 60 : state.settings.defaultDurationMin };

  const [title, setTitle] = useState(routine?.title ?? '');
  const [notes, setNotes] = useState(routine?.notes ?? '');
  const [m, setM] = useState<RoutineMeta>(initial);
  const [timeMode, setTimeMode] = useState<TimeMode>(initial.fixedTimes.length ? 'fixed' : initial.window ? 'window' : 'any');
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<RoutineMeta>) => setM((x) => ({ ...x, ...patch }));

  const effective: RoutineMeta = useMemo(() => {
    const out = { ...m };
    if (timeMode !== 'fixed') out.fixedTimes = [];
    if (timeMode !== 'window') out.window = null;
    if (timeMode === 'fixed' && out.repeat !== 'daily') out.fixedTimes = out.fixedTimes.slice(0, 1);
    if (out.repeat === 'daily') out.minRestDays = 0;
    return normalizeRoutineMeta(out);
  }, [m, timeMode]);

  const errors = [...(title.trim() ? [] : ['Give the routine a name.']), ...validateRoutine(effective)];
  if (timeMode === 'fixed' && effective.fixedTimes.length === 0) errors.push('Enter a fixed time.');
  if (timeMode === 'window' && !effective.window) errors.push('Enter a valid time window.');

  const preview = useMemo(() => {
    const horizonEnd = addDays(startOfDay(now), state.settings.horizonDays);
    return expandRoutine(effective, { seriesId: 'preview', gen: 0, now, horizonEnd, weekStartsOn: state.settings.weekStartsOn }).length;
  }, [effective, now, state.settings.horizonDays, state.settings.weekStartsOn]);

  const fixedTimeCount = effective.repeat === 'daily' ? effective.timesPerPeriod : 1;
  const fixedDays = effective.repeat === 'weekly' && effective.days.length > 0 && effective.days.length === effective.timesPerPeriod;
  const close = () => openEditor(null);

  const save = async () => {
    if (errors.length) return;
    setSaving(true);
    const ok = await run(() => service.saveRoutine({ id, title, notes, meta: effective }), id ? 'Routine updated' : 'Routine created');
    setSaving(false);
    if (ok) close();
  };

  return (
    <Modal
      wide
      title={id ? 'Edit routine' : 'New routine'}
      onClose={close}
      footer={
        <>
          {routine && (
            <button
              type="button"
              className="btn danger ghost"
              onClick={async () => {
                if (!window.confirm(`Delete the routine “${routine.title}” and all its future sessions?`)) return;
                if (await run(() => service.deleteRoutine(routine.id), 'Routine deleted')) close();
              }}
            >
              Delete
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn ghost" onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!!errors.length || saving} onClick={save}>
            {saving ? 'Saving…' : id ? 'Save routine' : 'Create routine'}
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Name">{(fid) => <input id={fid} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Running" autoFocus />}</Field>
        <Field label="Session length">{(fid) => <DurationInput id={fid} value={m.durationMin} onChange={(v) => set({ durationMin: v })} />}</Field>
        <Field
          label="Commute margin (optional)"
          hint="Travel time to get there and back, kept free before and after every session. The Google Calendar events only cover the sessions themselves."
        >
          {() => <CommuteInput before={m.commuteBeforeMin ?? 0} after={m.commuteAfterMin ?? 0} onChange={(before, after) => set({ commuteBeforeMin: before, commuteAfterMin: after })} />}
        </Field>
        <div className="field">
          <span className="label">Repeat</span>
          <div className="row center wrap">
            <Segmented<Repeat>
              ariaLabel="Repeat"
              value={m.repeat}
              onChange={(v) => set({ repeat: v, intervalDays: v === 'interval' ? Math.max(2, m.intervalDays === 7 ? 2 : m.intervalDays) : m.intervalDays })}
              options={[
                { value: 'daily', label: 'Daily' },
                { value: 'weekly', label: 'Weekly' },
                { value: 'monthly', label: 'Monthly' },
                { value: 'interval', label: 'Every N days' },
              ]}
            />
            {m.repeat === 'interval' && (
              <label className="inline">
                every
                <NumberInput min={2} max={365} value={m.intervalDays} onChange={(v) => set({ intervalDays: v })} aria-label="Interval in days" />
                days
              </label>
            )}
          </div>
        </div>
        <div className="row">
          <Field label={`Sessions per ${periodNoun(m.repeat)}`} className="narrow">
            {(fid) => <NumberInput id={fid} min={1} max={31} value={m.timesPerPeriod} onChange={(v) => set({ timesPerPeriod: v })} />}
          </Field>
          {m.repeat !== 'daily' && (
            <Field label="Min. rest days between sessions" className="narrow" hint="0 = consecutive days allowed">
              {(fid) => <NumberInput id={fid} min={0} max={30} value={m.minRestDays} onChange={(v) => set({ minRestDays: v })} />}
            </Field>
          )}
        </div>
        <div className="field">
          <span className="label">Days</span>
          <WeekdayPicker value={m.days} onChange={(v) => set({ days: v })} weekStartsOn={state.settings.weekStartsOn} />
          <div className="hint">
            {m.days.length === 0
              ? 'Any day.'
              : fixedDays
                ? 'One session on each selected day (fixed days).'
                : m.repeat === 'daily'
                  ? 'Only on the selected days.'
                  : `Planner picks ${m.timesPerPeriod} of the selected days.`}
          </div>
        </div>
        <div className="field">
          <span className="label">Time of day</span>
          <Segmented<TimeMode>
            ariaLabel="Time of day"
            value={timeMode}
            onChange={setTimeMode}
            options={[
              { value: 'any', label: 'Any time (working hours)' },
              { value: 'window', label: 'Time window' },
              { value: 'fixed', label: 'Fixed time' },
            ]}
          />
          {timeMode === 'window' && (
            <div className="row center">
              <label className="inline">
                from
                <TimeInput value={m.window?.start ?? 7 * 60} onChange={(v) => v != null && set({ window: { start: v, end: m.window?.end ?? 9 * 60 } })} aria-label="Window start" />
              </label>
              <label className="inline">
                to
                <TimeInput allowEndOfDay value={m.window?.end ?? 9 * 60} onChange={(v) => v != null && set({ window: { start: m.window?.start ?? 7 * 60, end: v } })} aria-label="Window end" />
              </label>
              {!m.window && (
                <button type="button" className="link-btn" onClick={() => set({ window: { start: 7 * 60, end: 9 * 60 } })}>
                  use 07:00–09:00
                </button>
              )}
            </div>
          )}
          {timeMode === 'fixed' && (
            <div className="row center wrap">
              {Array.from({ length: fixedTimeCount }, (_, i) => (
                <TimeInput
                  key={i}
                  optional
                  aria-label={`Fixed time ${i + 1}`}
                  value={m.fixedTimes[i] ?? null}
                  onChange={(t) => {
                    const next = [...m.fixedTimes];
                    if (t == null) next.splice(i, 1);
                    else next[i] = t;
                    set({ fixedTimes: next.filter((x) => x != null) });
                  }}
                />
              ))}
              <span className="hint">{fixedDays || m.repeat === 'daily' ? 'Sessions are locked at this time (also outside working hours).' : 'Planner picks the day, the time is fixed.'}</span>
            </div>
          )}
        </div>
        <div className="row">
          <Field label="From" className="narrow">
            {(fid) => <input id={fid} type="date" value={toInputDate(m.from)} onChange={(e) => set({ from: parseDateKey(e.target.value) ?? m.from })} />}
          </Field>
          <Field label="Until (optional)" className="narrow">
            {(fid) => <input id={fid} type="date" value={toInputDate(m.until)} onChange={(e) => set({ until: e.target.value ? parseDateKey(e.target.value) : null })} />}
          </Field>
        </div>
        <div className="field">
          <span className="label">Priority</span>
          <div className="row center">
            <Toggle checked={m.urgent} onChange={(v) => set({ urgent: v })} label="Urgent" tone="t-urgent" />
            <Toggle checked={m.important} onChange={(v) => set({ important: v })} label="Important" tone="t-important" />
            <QuadrantBadge urgent={m.urgent} important={m.important} />
          </div>
        </div>
        <div className="field">
          <span className="label">Labels</span>
          <LabelPicker
            settings={state.settings}
            value={m.labels}
            onChange={(v) => set({ labels: v })}
            onCreate={(name) => {
              if (!findLabel(state.settings, name)) void run(() => service.addLabel(name, '8'), `Label “${name}” added`);
            }}
          />
        </div>
        <Field label="Energy per session (optional)" hint="How draining one session is, 0–100. Adds up in the day view's energy overview.">
          {(fid) => <EnergyInput id={fid} value={m.energy ?? null} onChange={(v) => set({ energy: v })} />}
        </Field>
        <Field label="Notes">{(fid) => <textarea id={fid} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
        <div className="preview">
          <strong>{describeRoutine(effective)}</strong>
          <span>
            → {preview} session{preview === 1 ? '' : 's'} in the next {state.settings.horizonDays} days. The main entry is an all-day event on {toInputDate(effective.from)} where you can also edit the routine.
          </span>
        </div>
        {errors.length > 0 && (
          <ul className="form-msgs">
            {errors.map((e) => (
              <li key={e} className="err">
                {e}
              </li>
            ))}
          </ul>
        )}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
