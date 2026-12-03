import { useMemo, useState } from 'react';
import { useAction, useCtx, usePlannerState } from '../state/context';
import { CommuteTag, EnergyTag, Empty, LabelChips, QuadrantBadge } from './ui';
import { formatDuration, humanDateTime } from '../lib/time';
import { effectiveUrgent, rankOf } from '../lib/priority';
import type { Task } from '../lib/model';
import { timeLogTotals } from '../lib/metadata';

type Filter = 'open' | 'done' | 'all';

export function TaskRow({ task }: { task: Task }) {
  const state = usePlannerState();
  const { service, openEditor, now } = useCtx();
  const run = useAction();
  const done = task.meta.status === 'done';
  const flags = state.issues.filter((i) => i.itemId === task.id);
  const late = flags.some((f) => f.kind === 'late');
  const softLate = flags.some((f) => f.kind === 'soft-late');
  const missed = flags.some((f) => f.kind === 'missed');
  const log = timeLogTotals(task.meta.timeLog);
  const autoUrgent = !task.meta.urgent && effectiveUrgent(false, [task.meta.hardDeadline, task.meta.softDeadline], now, state.settings.autoUrgentHours);
  return (
    <li className={`task-row ${done ? 'done' : ''}`}>
      <input
        type="checkbox"
        className="done-box"
        checked={done}
        aria-label={done ? `Mark “${task.title}” as not done` : `Mark “${task.title}” as done`}
        onChange={() => run(() => service.setTaskDone(task.id, !done), done ? undefined : 'Done ✓')}
      />
      <button type="button" className="task-main" onClick={() => openEditor({ type: 'task', id: task.id })}>
        <span className="task-title">
          {task.meta.locked && <span title="Fixed – never moved by Planner">🔒 </span>}
          {task.title}
        </span>
        <span className="task-meta">
          <QuadrantBadge urgent={task.meta.urgent || autoUrgent} important={task.meta.important} />
          {autoUrgent && <span className="tag" title="Deadline is close">auto-urgent</span>}
          <span className="tag">{formatDuration(task.meta.durationMin)}</span>
          <EnergyTag value={task.meta.energy} />
          <CommuteTag before={task.meta.commuteBeforeMin} after={task.meta.commuteAfterMin} />
          {done && task.meta.continued && (
            <span className="tag continued-tag" title="Done, but not finished – needs a follow-up">
              ↻ needs continuing
            </span>
          )}
          {(log.plus > 0 || log.minus > 0) && (
            <span className="tag timelog-tag" title={`Time log (statistics only): +${formatDuration(log.plus)} more, −${formatDuration(log.minus)} less than planned`}>
              {log.plus > 0 && <span className="tl-more">+{formatDuration(log.plus)}</span>}
              {log.plus > 0 && log.minus > 0 && ' / '}
              {log.minus > 0 && <span className="tl-less">−{formatDuration(log.minus)}</span>}
            </span>
          )}
          {task.meta.hardDeadline && <span className={`tag ${late ? 'bad' : ''}`}>⏰ {humanDateTime(task.meta.hardDeadline, now)}</span>}
          {task.meta.softDeadline && <span className={`tag ${softLate ? 'warn' : ''}`}>due {humanDateTime(task.meta.softDeadline, now)}</span>}
          <LabelChips labels={task.meta.labels} settings={state.settings} />
        </span>
      </button>
      <span className={`task-when ${task.placeholder ? 'warn-text' : ''}`}>
        {task.placeholder ? 'No slot found' : task.start ? humanDateTime(task.start, now) : ''}
      </span>
      <span className="task-actions">
        {missed && !done && (
          <button type="button" className="btn small" onClick={() => run(() => service.rescheduleTask(task.id), 'Rescheduled')}>
            Reschedule
          </button>
        )}
        {!done && (
          <button
            type="button"
            className="icon-btn"
            title="Done for now, but needs continuing (you'll plan a follow-up) – counted as an underestimate in Analytics"
            aria-label={`Mark “${task.title}” done, needs continuing`}
            onClick={() => run(() => service.setTaskDone(task.id, true, true), 'Done for now ↻ – plan the follow-up when it suits you')}
          >
            ↻
          </button>
        )}
        {!done && !task.placeholder && task.start && (
          <button
            type="button"
            className="icon-btn"
            title={task.meta.locked ? 'Unpin (let Planner move it)' : 'Pin at this time'}
            aria-label={task.meta.locked ? 'Unpin' : 'Pin'}
            onClick={() => run(() => service.setTaskLocked(task.id, !task.meta.locked), task.meta.locked ? 'Unpinned' : 'Pinned')}
          >
            {task.meta.locked ? '🔓' : '📌'}
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label={`Delete “${task.title}”`}
          title="Delete"
          onClick={() => window.confirm(`Delete “${task.title}”?`) && run(() => service.deleteTask(task.id), 'Deleted')}
        >
          🗑
        </button>
      </span>
    </li>
  );
}

export function TasksView() {
  const state = usePlannerState();
  const { now, openEditor } = useCtx();
  const [filter, setFilter] = useState<Filter>('open');
  const [label, setLabel] = useState('');
  const [q, setQ] = useState('');

  const groups = useMemo(() => {
    const tasks = state.model.tasks.filter(
      (t) =>
        (filter === 'all' || (filter === 'done') === (t.meta.status === 'done')) &&
        (!label || t.meta.labels.some((l) => l.toLowerCase() === label.toLowerCase())) &&
        (!q || `${t.title} ${t.notes}`.toLowerCase().includes(q.toLowerCase())),
    );
    const missedIds = new Set(state.issues.filter((i) => i.kind === 'missed').map((i) => i.itemId));
    const byStart = (a: Task, b: Task) => (a.start?.getTime() ?? Infinity) - (b.start?.getTime() ?? Infinity);
    const open = tasks.filter((t) => t.meta.status === 'open');
    return [
      { key: 'missed', title: 'Past – did you do these?', items: open.filter((t) => missedIds.has(t.id)).sort(byStart) },
      { key: 'unplaced', title: 'Could not be scheduled', items: open.filter((t) => t.placeholder) },
      {
        key: 'planned',
        title: 'Planned',
        items: open.filter((t) => !t.placeholder && !missedIds.has(t.id)).sort(byStart),
      },
      { key: 'done', title: 'Done', items: tasks.filter((t) => t.meta.status === 'done').sort((a, b) => byStart(b, a)) },
    ].filter((g) => g.items.length);
  }, [state.model.tasks, state.issues, filter, label, q]);

  const total = state.model.tasks.filter((t) => t.meta.status === 'open').length;
  const plannedToday = state.model.tasks.filter((t) => t.meta.status === 'open' && t.start && !t.placeholder && t.start.toDateString() === now.toDateString());
  const minutesToday = plannedToday.reduce((s, t) => s + t.meta.durationMin, 0);

  return (
    <section aria-label="Tasks">
      <div className="toolbar">
        <div className="segmented" role="radiogroup" aria-label="Filter">
          {(['open', 'done', 'all'] as Filter[]).map((f) => (
            <button type="button" key={f} role="radio" aria-checked={filter === f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
              {f[0].toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>
        <select value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Filter by label">
          <option value="">All labels</option>
          {state.settings.labels.map((l) => (
            <option key={l.id} value={l.name}>
              {l.name}
            </option>
          ))}
        </select>
        <input type="search" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search tasks" />
        <span className="spacer" />
        <span className="muted small">
          {total} open · {formatDuration(minutesToday || 0)} planned today
        </span>
        <button type="button" className="btn primary" onClick={() => openEditor({ type: 'task' })}>
          + New task
        </button>
      </div>
      {groups.length === 0 ? (
        <Empty>
          No tasks here. Add one above – Planner finds the earliest slot that fits its priority, between your working hours.
        </Empty>
      ) : (
        groups.map((g) => (
          <div key={g.key} className={`task-group g-${g.key}`}>
            <h3>
              {g.title} <span className="count">{g.items.length}</span>
            </h3>
            <ul className="task-list">
              {g.items.map((t) => (
                <TaskRow key={t.id} task={t} />
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}

export const taskRank = (t: Task, now: Date, autoUrgentHours: number) =>
  rankOf(effectiveUrgent(t.meta.urgent, [t.meta.hardDeadline, t.meta.softDeadline], now, autoUrgentHours), t.meta.important);
