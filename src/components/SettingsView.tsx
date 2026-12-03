import { useEffect, useState } from 'react';
import { useAction, useCtx, usePlannerState } from '../state/context';
import { colorHex, Field, NumberInput, TimeInput, WeekdayPicker } from './ui';
import { EVENT_COLORS, MAX_LABEL_BREAK_MIN } from '../lib/settings';
import { WEEKDAYS_LONG } from '../lib/time';
import type { Label, Settings } from '../lib/types';

function ColorSelect({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="color-select" role="radiogroup" aria-label={label}>
      {Object.entries(EVENT_COLORS).map(([id, c]) => (
        <button
          type="button"
          key={id}
          role="radio"
          aria-checked={value === id}
          aria-label={c.name}
          title={c.name}
          className={`swatch ${value === id ? 'active' : ''}`}
          style={{ background: c.hex }}
          onClick={() => onChange(id)}
        />
      ))}
    </div>
  );
}

function LabelRow({ label, weekStartsOn }: { label: Label; weekStartsOn: number }) {
  const { service } = useCtx();
  const run = useAction();
  const [name, setName] = useState(label.name);
  const [winOn, setWinOn] = useState(!!label.window);
  const [win, setWin] = useState(label.window ?? { days: [1, 2, 3, 4, 5], start: 9 * 60, end: 17 * 60 });
  const [breakMin, setBreakMin] = useState(label.breakMin);
  useEffect(() => setName(label.name), [label.name]);
  useEffect(() => setBreakMin(label.breakMin), [label.breakMin]);
  const dirty = name.trim() !== label.name || breakMin !== label.breakMin || winOn !== !!label.window || (winOn && JSON.stringify(win) !== JSON.stringify(label.window));
  return (
    <li className="label-row">
      <span className="label-dot" style={{ background: colorHex(label.colorId) }} />
      <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Label name" />
      <ColorSelect value={label.colorId} label={`Colour of ${label.name}`} onChange={(c) => run(() => service.updateLabel(label.id, { colorId: c }))} />
      <label
        className="inline small label-break"
        title={`Planner keeps at least this much time between two items that both have “${label.name}” (0 = back to back is fine)`}
      >
        break between two
        <NumberInput min={0} max={MAX_LABEL_BREAK_MIN} value={breakMin} onChange={setBreakMin} aria-label={`Break between two ${label.name} items (minutes)`} />
        min
      </label>
      <label className="check small">
        <input type="checkbox" checked={winOn} onChange={(e) => setWinOn(e.target.checked)} /> only at certain times
      </label>
      {winOn && (
        <div className="label-window">
          <WeekdayPicker value={win.days} onChange={(days) => setWin({ ...win, days })} weekStartsOn={weekStartsOn} />
          <TimeInput aria-label="From" value={win.start} onChange={(v) => v != null && setWin({ ...win, start: v })} />
          <span>–</span>
          <TimeInput aria-label="To" allowEndOfDay value={win.end} onChange={(v) => v != null && setWin({ ...win, end: v })} />
        </div>
      )}
      <span className="spacer" />
      {dirty && (
        <button
          type="button"
          className="btn small primary"
          onClick={() => run(() => service.updateLabel(label.id, { name: name.trim(), window: winOn ? win : null, breakMin }), 'Label saved')}
        >
          Save
        </button>
      )}
      <button
        type="button"
        className="icon-btn"
        aria-label={`Delete label ${label.name}`}
        onClick={() => window.confirm(`Delete label “${label.name}”? It is removed from all tasks and routines.`) && run(() => service.deleteLabel(label.id), 'Label deleted')}
      >
        🗑
      </button>
    </li>
  );
}

export function LabelsSection() {
  const state = usePlannerState();
  const { service } = useCtx();
  const run = useAction();
  const [name, setName] = useState('');
  const [color, setColor] = useState('7');
  return (
    <section className="card" aria-label="Labels">
      <h3>Labels</h3>
      <p className="muted small">
        Labels colour your events in Google Calendar. A label can also restrict when its tasks are scheduled (e.g. Work: Mon–Fri 09:00–17:00), and keep a break
        between two of its items (e.g. Studies: 15 min between two study blocks). Breaks only apply between items that share the label.
      </p>
      <ul className="label-list">
        {state.settings.labels.map((l) => (
          <LabelRow key={l.id} label={l} weekStartsOn={state.settings.weekStartsOn} />
        ))}
      </ul>
      <form
        className="row center wrap"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run(() => service.addLabel(name, color), `Label “${name.trim()}” added`)) setName('');
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New label, e.g. Deep work" aria-label="New label name" />
        <ColorSelect value={color} onChange={setColor} label="Colour for the new label" />
        <button type="submit" className="btn" disabled={!name.trim()}>
          Add label
        </button>
      </form>
    </section>
  );
}

export function SettingsView() {
  const state = usePlannerState();
  const { service } = useCtx();
  const run = useAction();
  const [s, setS] = useState<Settings>(state.settings);
  useEffect(() => setS(state.settings), [state.settings]);
  const set = (patch: Partial<Settings>) => setS((x) => ({ ...x, ...patch }));
  const dirty = JSON.stringify({ ...s, labels: [] }) !== JSON.stringify({ ...state.settings, labels: [] });
  const order = [0, 1, 2, 3, 4, 5, 6].map((i) => (i + s.weekStartsOn) % 7);
  const otherCalendars = state.calendars.filter((c) => c.id !== state.calendarId);

  const num = (key: keyof Settings, label: string, hint: string, min: number, max: number) => (
    <Field label={label} hint={hint} className="narrow">
      {(id) => <NumberInput id={id} min={min} max={max} value={s[key] as number} onChange={(v) => set({ [key]: v } as Partial<Settings>)} />}
    </Field>
  );

  return (
    <div className="settings">
      <section className="card" aria-label="Working hours">
        <h3>Working hours</h3>
        <p className="muted small">Flexible tasks and sessions are only placed inside these hours. Fixed items and routine time windows may go outside.</p>
        <table className="hours">
          <tbody>
            {order.map((d) => {
              const h = s.workingHours[d];
              const upd = (p: Partial<typeof h>) => set({ workingHours: s.workingHours.map((x, i) => (i === d ? { ...x, ...p } : x)) });
              return (
                <tr key={d}>
                  <td>
                    <label className="check">
                      <input type="checkbox" checked={h.enabled} onChange={(e) => upd({ enabled: e.target.checked })} /> {WEEKDAYS_LONG[d]}
                    </label>
                  </td>
                  <td>
                    <TimeInput aria-label={`${WEEKDAYS_LONG[d]} start`} disabled={!h.enabled} value={h.start} onChange={(v) => v != null && upd({ start: v })} />
                  </td>
                  <td>–</td>
                  <td>
                    <TimeInput aria-label={`${WEEKDAYS_LONG[d]} end`} allowEndOfDay disabled={!h.enabled} value={h.end} onChange={(v) => v != null && upd({ end: v })} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <button type="button" className="link-btn" onClick={() => set({ workingHours: s.workingHours.map(() => ({ ...s.workingHours[order[0]] })) })}>
          Copy {WEEKDAYS_LONG[order[0]]} to all days
        </button>
      </section>

      <section className="card" aria-label="Scheduling">
        <h3>Scheduling</h3>
        <div className="grid2">
          <Field label="Slot size" hint="Start times snap to this grid." className="narrow">
            {(id) => (
              <select id={id} value={s.slotMinutes} onChange={(e) => set({ slotMinutes: Number(e.target.value) })}>
                {[5, 10, 15, 20, 30, 60].map((m) => (
                  <option key={m} value={m}>
                    {m} min
                  </option>
                ))}
              </select>
            )}
          </Field>
          {num('bufferMinutes', 'Buffer between items (min)', 'Breathing room around everything.', 0, 120)}
          {num('defaultDurationMin', 'Default duration (min)', 'For new tasks.', 5, 1440)}
          {num('horizonDays', 'Plan routines ahead (days)', 'At least a month is recommended.', 7, 180)}
          {num('searchDays', 'Place tasks up to (days ahead)', 'If no slot is free in this range the task is flagged.', 14, 365)}
          <Field label="Never re-plan items starting within (hours)" hint="Planner never reshuffles anything that starts this soon on its own. Your own edits always apply. Default 8. 0 = only running items." className="narrow">
            {(id) => <NumberInput id={id} min={0} max={24} value={Math.round(s.freezeMinutes / 60)} onChange={(v) => set({ freezeMinutes: v * 60 })} />}
          </Field>
          {num('autoUrgentHours', 'Auto-urgent before deadline (hours)', 'Tasks become urgent this close to a deadline. 0 = off.', 0, 720)}
          {num('autoSyncMinutes', 'Auto re-plan every (min)', 'While the app is open. 0 = only on changes.', 0, 120)}
          {num('dailyEnergyBudget', 'Daily energy budget', 'Sum of item energies (0–100 each) you can handle per day. Shown in the day view and analytics. 0 = no budget.', 0, 5000)}
          <Field label="Week starts on" className="narrow">
            {(id) => (
              <select id={id} value={s.weekStartsOn} onChange={(e) => set({ weekStartsOn: Number(e.target.value) as 0 | 1 })}>
                <option value={1}>Monday</option>
                <option value={0}>Sunday</option>
              </select>
            )}
          </Field>
        </div>
        <label className="check">
          <input type="checkbox" checked={s.lockOnManualMove} onChange={(e) => set({ lockOnManualMove: e.target.checked })} /> Moving an item in Google Calendar pins it there
        </label>
        <label className="check">
          <input type="checkbox" checked={s.autoRescheduleMissed} onChange={(e) => set({ autoRescheduleMissed: e.target.checked })} /> Automatically reschedule tasks whose time passed without being marked done
        </label>
      </section>

      <section className="card" aria-label="Busy calendars">
        <h3>Avoid busy times from</h3>
        <p className="muted small">Events in “{state.calendarName}” always block time. Pick other calendars whose busy times should be avoided too.</p>
        {otherCalendars.length === 0 && <p className="muted small">No other calendars found.</p>}
        <ul className="cal-list">
          {otherCalendars.map((c) => (
            <li key={c.id}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={s.busyCalendarIds.includes(c.id)}
                  onChange={(e) => set({ busyCalendarIds: e.target.checked ? [...s.busyCalendarIds, c.id] : s.busyCalendarIds.filter((x) => x !== c.id) })}
                />
                <span className="label-dot" style={{ background: c.backgroundColor ?? '#9aa0a6' }} /> {c.summary}
                {c.primary ? ' (primary)' : ''}
              </label>
            </li>
          ))}
        </ul>
      </section>

      <div className="sticky-save">
        <button type="button" className="btn ghost" disabled={!dirty} onClick={() => setS(state.settings)}>
          Revert
        </button>
        <button type="button" className="btn primary" disabled={!dirty} onClick={() => run(() => service.saveSettings(s), 'Settings saved – plan updated')}>
          Save settings
        </button>
      </div>

      <LabelsSection />
    </div>
  );
}
