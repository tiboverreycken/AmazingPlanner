import { useState } from 'react';
import { useAction, useCtx, usePlannerState } from '../state/context';
import { LabelChips } from './ui';
import { QUADRANTS, effectiveUrgent, quadrantOf } from '../lib/priority';
import { formatDuration, humanDateTime } from '../lib/time';
import type { Quadrant } from '../lib/types';
import { describeRoutine } from '../lib/routines';

/** Eisenhower matrix: rows = important / not important, columns = urgent / not urgent. */
const LAYOUT: Quadrant[] = ['urgent-important', 'important', 'urgent', 'other'];

export function MatrixView() {
  const state = usePlannerState();
  const { service, openEditor, now } = useCtx();
  const run = useAction();
  const [dragOver, setDragOver] = useState<Quadrant | null>(null);
  const [showRoutines, setShowRoutines] = useState(false);
  const open = state.model.tasks.filter((t) => t.meta.status === 'open');

  const quadrantOfTask = (t: (typeof open)[number]) =>
    quadrantOf(effectiveUrgent(t.meta.urgent, [t.meta.hardDeadline, t.meta.softDeadline], now, state.settings.autoUrgentHours), t.meta.important);

  const drop = (q: Quadrant, id: string) => {
    const def = QUADRANTS.find((x) => x.id === q)!;
    const t = state.model.tasks.find((x) => x.id === id);
    if (!t || (t.meta.urgent === def.urgent && t.meta.important === def.important)) return;
    void run(() => service.setTaskPriority(id, def.urgent, def.important), `Moved to “${def.title}”`);
  };

  return (
    <section aria-label="Urgent / important matrix">
      <div className="toolbar">
        <p className="muted small">
          Drag tasks between quadrants. Planner schedules quadrant 1 first, then 2, 3 and 4 – each as early as possible.
        </p>
        <span className="spacer" />
        <label className="check small">
          <input type="checkbox" checked={showRoutines} onChange={(e) => setShowRoutines(e.target.checked)} /> show routines
        </label>
      </div>
      <div className="matrix">
        <div className="mx-axis mx-top">
          <span>Urgent</span>
          <span>Not urgent</span>
        </div>
        <div className="mx-axis mx-left">
          <span>Important</span>
          <span>Not important</span>
        </div>
        {LAYOUT.map((qid) => {
          const q = QUADRANTS.find((x) => x.id === qid)!;
          const items = open.filter((t) => quadrantOfTask(t) === qid).sort((a, b) => (a.start?.getTime() ?? Infinity) - (b.start?.getTime() ?? Infinity));
          const routines = showRoutines ? state.model.routines.filter((r) => quadrantOf(r.meta.urgent, r.meta.important) === qid) : [];
          return (
            <div
              key={qid}
              className={`quadrant q-${qid} ${dragOver === qid ? 'drag-over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(qid);
              }}
              onDragLeave={() => setDragOver((d) => (d === qid ? null : d))}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(null);
                const id = e.dataTransfer.getData('text/plain');
                if (id) drop(qid, id);
              }}
              data-testid={`quadrant-${qid}`}
            >
              <header>
                <span className="q-rank">{q.rank + 1}</span>
                <div>
                  <h3>{q.title}</h3>
                  <span className="muted small">{q.subtitle}</span>
                </div>
                <span className="count">{items.length}</span>
              </header>
              <ul>
                {items.map((t) => (
                  <li
                    key={t.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', t.id);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    className="mx-card"
                  >
                    <button type="button" onClick={() => openEditor({ type: 'task', id: t.id })}>
                      <span className="task-title">{t.title}</span>
                      <span className="task-meta">
                        <span className="tag">{formatDuration(t.meta.durationMin)}</span>
                        <span className="tag">{t.placeholder ? 'no slot' : t.start ? humanDateTime(t.start, now) : ''}</span>
                        {t.meta.hardDeadline && <span className="tag">⏰ {humanDateTime(t.meta.hardDeadline, now)}</span>}
                        <LabelChips labels={t.meta.labels} settings={state.settings} />
                      </span>
                    </button>
                    {t.start && !t.placeholder && (
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={t.meta.locked ? `Unpin “${t.title}”` : `Pin “${t.title}”`}
                        title={t.meta.locked ? 'Pinned – click to let Planner move it again' : 'Pin at its planned time'}
                        onClick={() => run(() => service.setTaskLocked(t.id, !t.meta.locked), t.meta.locked ? 'Unpinned' : 'Pinned – re-planning will never move it')}
                      >
                        {t.meta.locked ? '🔒' : '📌'}
                      </button>
                    )}
                    <select
                      aria-label={`Move “${t.title}” to quadrant`}
                      className="mx-move"
                      value={qid}
                      onChange={(e) => drop(e.target.value as Quadrant, t.id)}
                    >
                      {QUADRANTS.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.rank + 1}. {x.title}
                        </option>
                      ))}
                    </select>
                  </li>
                ))}
                {routines.map((r) => (
                  <li key={r.id} className="mx-card routine">
                    <button type="button" onClick={() => openEditor({ type: 'routine', id: r.id })}>
                      <span className="task-title">🔁 {r.title}</span>
                      <span className="task-meta">
                        <span className="tag">{describeRoutine(r.meta)}</span>
                      </span>
                    </button>
                  </li>
                ))}
                {items.length === 0 && routines.length === 0 && <li className="mx-empty">Drop tasks here</li>}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}
