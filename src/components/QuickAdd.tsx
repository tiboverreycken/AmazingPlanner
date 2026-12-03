import { useState } from 'react';
import { useAction, useCtx, usePlannerState } from '../state/context';
import { parseQuickAdd } from '../lib/quickAdd';
import { findLabel } from '../lib/settings';
import { formatDuration, humanDateTime } from '../lib/time';
import { Toggle } from './ui';

export function QuickAdd() {
  const state = usePlannerState();
  const { service, openEditor, now } = useCtx();
  const run = useAction();
  const [text, setText] = useState('');
  const [urgent, setUrgent] = useState(false);
  const [important, setImportant] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lastPlaced, setLastPlaced] = useState('');
  const parsed = parseQuickAdd(text, now);
  const duration = parsed.durationMin ?? state.settings.defaultDurationMin;

  const submit = async () => {
    if (!parsed.title || parsed.errors.length) return;
    setBusy(true);
    const unknown = parsed.labels.filter((l) => !findLabel(state.settings, l));
    const ok = await run(async () => {
      for (const l of unknown) await service.addLabel(l, '8');
      const labels = parsed.labels.map((l) => findLabel(service.getState().settings, l)?.name ?? l);
      await service.saveTask({
        title: parsed.title,
        durationMin: duration,
        urgent: urgent || parsed.urgent,
        important: important || parsed.important,
        labels,
        hardDeadline: parsed.hardDeadline,
        softDeadline: parsed.softDeadline,
        notBefore: parsed.notBefore,
        fixedStart: parsed.fixedStart,
        energy: parsed.energy,
      });
    });
    setBusy(false);
    if (ok) {
      const t = [...service.getState().model.tasks].sort((a, b) => b.createdAt - a.createdAt)[0];
      setText('');
      setUrgent(false);
      setImportant(false);
      if (t?.start && !t.placeholder) {
        // small confirmation of where it went
        setLastPlaced(`“${t.title}” → ${humanDateTime(t.start, new Date())}`);
      } else if (t) setLastPlaced(`“${t.title}” couldn't be scheduled – see “Needs attention”`);
    }
  };

  return (
    <div className="quickadd">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input
          className="qa-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Add a task…  e.g. “Write report 90m !! #Work by:fri 17:00”"
          aria-label="Quick add task"
          disabled={busy}
        />
        <Toggle checked={urgent || parsed.urgent} onChange={setUrgent} label="Urgent" tone="t-urgent" />
        <Toggle checked={important || parsed.important} onChange={setImportant} label="Important" tone="t-important" />
        <button type="submit" className="btn primary" disabled={!parsed.title || busy || parsed.errors.length > 0}>
          {busy ? 'Planning…' : 'Add'}
        </button>
        <button type="button" className="btn ghost" onClick={() => openEditor({ type: 'task', draft: { title: parsed.title } })}>
          More…
        </button>
      </form>
      <div className="qa-hint">
        {text ? (
          parsed.errors.length ? (
            <span className="err">{parsed.errors.join(' · ')}</span>
          ) : (
            <span>
              {formatDuration(duration)}
              {parsed.labels.length > 0 && ` · ${parsed.labels.map((l) => `#${l}`).join(' ')}`}
              {parsed.hardDeadline && ` · must finish by ${humanDateTime(parsed.hardDeadline, now)}`}
              {parsed.softDeadline && ` · due ${humanDateTime(parsed.softDeadline, now)}`}
              {parsed.fixedStart && ` · fixed at ${humanDateTime(parsed.fixedStart, now)}`}
              {parsed.notBefore && ` · not before ${humanDateTime(parsed.notBefore, now)}`}
              {parsed.energy != null && ` · ⚡ energy ${parsed.energy}`}
            </span>
          )
        ) : lastPlaced ? (
          <span className="ok">Planned {lastPlaced}</span>
        ) : (
          <span className="muted">
            Shortcuts: <code>45m</code> <code>1h30</code> · <code>!</code> urgent · <code>*</code> important · <code>!!</code> both · <code>#label</code> · <code>by:</code>hard deadline ·{' '}
            <code>due:</code>soft · <code>at:</code>fixed start · <code>after:</code>not before · <code>⚡60</code> or <code>e:60</code> energy
          </span>
        )}
      </div>
    </div>
  );
}
