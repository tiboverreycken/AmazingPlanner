import { useMemo, useState } from 'react';
import { useAction, useCtx, usePlannerState } from '../state/context';
import { CommuteInput, DateTimeInput, DurationInput, EnergyInput, Field, LabelPicker, Modal, QuadrantBadge, Segmented, Toggle } from './ui';
import { TimeLogPanel } from './TimeLog';

type DoneState = 'open' | 'done' | 'continued';
import { formatDuration, humanDateTime } from '../lib/time';
import { findLabel } from '../lib/settings';

export function TaskEditor({ id, draft }: { id?: string; draft?: { title?: string; fixedStart?: Date } }) {
  const { service, openEditor, now } = useCtx();
  const state = usePlannerState();
  const run = useAction();
  const task = id ? state.model.tasks.find((t) => t.id === id) : undefined;

  const [title, setTitle] = useState(task?.title ?? draft?.title ?? '');
  const [notes, setNotes] = useState(task?.notes ?? '');
  const [duration, setDuration] = useState(task?.meta.durationMin ?? state.settings.defaultDurationMin);
  const [urgent, setUrgent] = useState(task?.meta.urgent ?? false);
  const [important, setImportant] = useState(task?.meta.important ?? false);
  const [soft, setSoft] = useState<Date | null>(task?.meta.softDeadline ?? null);
  const [hard, setHard] = useState<Date | null>(task?.meta.hardDeadline ?? null);
  const [notBefore, setNotBefore] = useState<Date | null>(task?.meta.notBefore ?? null);
  const [fixed, setFixed] = useState(task ? task.meta.locked : !!draft?.fixedStart);
  const [fixedStart, setFixedStart] = useState<Date | null>(task?.meta.locked ? task.start : draft?.fixedStart ?? null);
  const [labels, setLabels] = useState<string[]>(task?.meta.labels ?? []);
  const [doneState, setDoneState] = useState<DoneState>(task?.meta.status !== 'done' ? 'open' : task.meta.continued ? 'continued' : 'done');
  const done = doneState !== 'open';
  const [energy, setEnergy] = useState<number | null>(task?.meta.energy ?? null);
  const [commute, setCommute] = useState({ before: task?.meta.commuteBeforeMin ?? 0, after: task?.meta.commuteAfterMin ?? 0 });
  const [saving, setSaving] = useState(false);

  const issues = useMemo(() => state.issues.filter((i) => i.itemId === id), [state.issues, id]);
  const errors: string[] = [];
  if (!title.trim()) errors.push('Give the task a title.');
  if (fixed && !fixedStart) errors.push('Pick the fixed start time (or let Planner choose).');
  const warnings: string[] = [];
  if (soft && hard && soft > hard) warnings.push('The soft deadline is after the hard deadline.');
  if (hard && hard < now) warnings.push('The hard deadline is in the past.');
  const labelWins = labels.map((l) => findLabel(state.settings, l)).filter((l) => l?.window);
  if (labelWins.length) warnings.push(`Only scheduled inside the time window of: ${labelWins.map((l) => l!.name).join(', ')}.`);

  const close = () => openEditor(null);
  const save = async () => {
    if (errors.length) return;
    setSaving(true);
    const ok = await run(
      () =>
        service.saveTask({
          id,
          title,
          notes,
          durationMin: duration,
          urgent,
          important,
          softDeadline: soft,
          hardDeadline: hard,
          notBefore: fixed ? null : notBefore,
          fixedStart: fixed ? fixedStart : null,
          labels,
          status: done ? 'done' : 'open',
          continued: doneState === 'continued',
          energy,
          commuteBeforeMin: commute.before,
          commuteAfterMin: commute.after,
        }),
      id ? 'Task updated' : 'Task planned',
    );
    setSaving(false);
    if (ok) close();
  };

  return (
    <Modal
      title={id ? 'Edit task' : 'New task'}
      onClose={close}
      footer={
        <>
          {task && (
            <button
              type="button"
              className="btn danger ghost"
              onClick={async () => {
                if (!window.confirm(`Delete “${task.title}”? This also removes it from Google Calendar.`)) return;
                if (await run(() => service.deleteTask(task.id), 'Task deleted')) close();
              }}
            >
              Delete
            </button>
          )}
          {task?.htmlLink && (
            <a className="btn ghost" href={task.htmlLink} target="_blank" rel="noreferrer">
              Open in Google Calendar
            </a>
          )}
          <span className="spacer" />
          <button type="button" className="btn ghost" onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!!errors.length || saving} onClick={save}>
            {saving ? 'Saving…' : id ? 'Save' : 'Plan it'}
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
        {task && (
          <div className="slot-info">
            {task.placeholder ? (
              <span className="warn-text">Not scheduled yet (no free slot found)</span>
            ) : task.start ? (
              <div className="row center wrap">
                <span>
                  {task.meta.status === 'done' ? 'Done' : task.meta.locked ? '🔒 Pinned' : 'Planned by Planner'}: <strong>{humanDateTime(task.start, now)}</strong> · {formatDuration(task.meta.durationMin)}
                </span>
                {task.meta.status === 'open' && (
                  <button
                    type="button"
                    className="btn small"
                    onClick={async () => {
                      const lock = !task.meta.locked;
                      if (await run(() => service.setTaskLocked(task.id, lock), lock ? 'Pinned – re-planning will never move it' : 'Unpinned – Planner may move it again')) {
                        setFixed(lock);
                        setFixedStart(lock ? task.start : null);
                      }
                    }}
                  >
                    {task.meta.locked ? 'Unpin' : '📌 Pin at this time'}
                  </button>
                )}
                {!task.meta.locked && task.meta.status === 'open' && task.start.getTime() < now.getTime() + state.settings.freezeMinutes * 60_000 && task.end && task.end > now && (
                  <span className="muted small">Starts within {Math.round(state.settings.freezeMinutes / 6) / 10} h, so Planner won't reshuffle it on its own – your changes here still apply.</span>
                )}
              </div>
            ) : null}
            {issues.map((i) => (
              <div key={i.message} className={`issue-line k-${i.kind}`}>
                {i.message}
              </div>
            ))}
          </div>
        )}
        <Field label="Title">{(fid) => <input id={fid} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What needs doing?" autoFocus />}</Field>
        <div className="row">
          <Field label="Duration" className="grow">
            {(fid) => <DurationInput id={fid} value={duration} onChange={setDuration} />}
          </Field>
        </div>
        <Field
          label="Commute margin (optional)"
          hint="Travel time to get there and back. Planner keeps it free before and after the task; the Google Calendar event only covers the task itself."
        >
          {() => <CommuteInput before={commute.before} after={commute.after} onChange={(before, after) => setCommute({ before, after })} />}
        </Field>
        <div className="row">
          <Field label="Energy needed (optional)" hint="How draining this is, 0–100. Adds up in the day view's energy overview." className="grow">
            {(fid) => <EnergyInput id={fid} value={energy} onChange={setEnergy} />}
          </Field>
        </div>
        <div className="field">
          <span className="label">Priority</span>
          <div className="row center">
            <Toggle checked={urgent} onChange={setUrgent} label="Urgent" tone="t-urgent" />
            <Toggle checked={important} onChange={setImportant} label="Important" tone="t-important" />
            <QuadrantBadge urgent={urgent} important={important} />
          </div>
        </div>
        <div className="row">
          <Field label="Soft deadline" hint="Preferred finish. Used for ordering; missing it is only flagged." className="grow">
            {(fid) => <DateTimeInput id={fid} label="Soft deadline" defaultMinutes={17 * 60} value={soft} onChange={setSoft} />}
          </Field>
          <Field label="Hard deadline" hint="Must finish by then – Planner reshuffles to make it." className="grow">
            {(fid) => <DateTimeInput id={fid} label="Hard deadline" defaultMinutes={17 * 60} value={hard} onChange={setHard} />}
          </Field>
        </div>
        <div className="field">
          <span className="label">When</span>
          <div className="segmented" role="radiogroup" aria-label="When">
            <button type="button" role="radio" aria-checked={!fixed} className={!fixed ? 'active' : ''} onClick={() => setFixed(false)}>
              Let Planner find a slot
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={fixed}
              className={fixed ? 'active' : ''}
              onClick={() => {
                setFixed(true);
                if (!fixedStart) setFixedStart(task?.start && !task.placeholder ? task.start : null);
              }}
            >
              Fixed start
            </button>
          </div>
        </div>
        {fixed ? (
          <Field label="Fixed start" hint="Pinned: never moved by Planner. Moving it in Google Calendar also pins it.">
            {(fid) => <DateTimeInput id={fid} label="Fixed start" value={fixedStart} onChange={setFixedStart} clearable={false} />}
          </Field>
        ) : (
          <Field label="Not before (optional)" hint="Earliest moment Planner may schedule it.">
            {(fid) => <DateTimeInput id={fid} label="Not before" defaultMinutes={0} value={notBefore} onChange={setNotBefore} />}
          </Field>
        )}
        <div className="field">
          <span className="label">Labels</span>
          <LabelPicker
            settings={state.settings}
            value={labels}
            onChange={setLabels}
            onCreate={(name) => {
              if (!findLabel(state.settings, name)) void run(() => service.addLabel(name, '8'), `Label “${name}” added`);
            }}
          />
        </div>
        <Field label="Notes">{(fid) => <textarea id={fid} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Shown in the Google Calendar event" />}</Field>
        {task && (
          <div className="field">
            <span className="label">Status</span>
            <Segmented<DoneState>
              ariaLabel="Status"
              value={doneState}
              onChange={setDoneState}
              options={[
                { value: 'open', label: 'Open' },
                { value: 'done', label: '✓ Done' },
                { value: 'continued', label: '↻ Done, needs continuing' },
              ]}
            />
            <div className="hint">
              {doneState === 'continued'
                ? 'You expected to finish but need more time later – counted in Analytics as an underestimate. Plan the follow-up as a new task.'
                : 'Done just means the task is finished.'}
            </div>
          </div>
        )}
        {task && (
          <div className="field">
            <span className="label">Time log (statistics only)</span>
            <div className="hint">
              How it really went: + when it took longer (disruptions), − when it took less (breaks, done early). Never changes the plan – it feeds the
              estimate insights in Analytics.
            </div>
            <TimeLogPanel task={task} />
          </div>
        )}
        {[...errors, ...warnings].length > 0 && (
          <ul className="form-msgs">
            {errors.map((e) => (
              <li key={e} className="err">
                {e}
              </li>
            ))}
            {warnings.map((w) => (
              <li key={w} className="warn">
                {w}
              </li>
            ))}
          </ul>
        )}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
