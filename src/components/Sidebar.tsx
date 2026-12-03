import { useState } from 'react';
import { useAction, useCtx, usePlannerState } from '../state/context';
import type { IssueKind } from '../lib/planner';
import { formatHM, minutesOfDay } from '../lib/time';

const GROUPS: { kind: IssueKind; title: string }[] = [
  { kind: 'conflict', title: 'Overlaps' },
  { kind: 'late', title: 'Will miss a hard deadline' },
  { kind: 'unplaced', title: "Couldn't fit" },
  { kind: 'missed', title: 'Did you do these?' },
  { kind: 'soft-late', title: 'Past soft deadline' },
  { kind: 'warning', title: 'Unreadable values in Google Calendar' },
];

export function IssuesPanel() {
  const state = usePlannerState();
  const { service, openEditor } = useCtx();
  const run = useAction();
  const open = (id?: string) => {
    if (!id) return;
    if (state.model.tasks.some((t) => t.id === id)) openEditor({ type: 'task', id });
    else if (state.model.routines.some((r) => r.id === id)) openEditor({ type: 'routine', id });
    else if (state.model.occurrences.some((o) => o.id === id)) openEditor({ type: 'session', id });
  };
  const total = state.issues.length;
  return (
    <section className="panel" aria-label="Needs attention">
      <h3>
        Needs attention {total > 0 && <span className="count bad">{total}</span>}
      </h3>
      {total === 0 && <p className="muted small">All good – everything fits. ✨</p>}
      {GROUPS.map((g) => {
        const items = state.issues.filter((i) => i.kind === g.kind);
        if (!items.length) return null;
        return (
          <div key={g.kind} className={`issue-group k-${g.kind}`}>
            <h4>{g.title}</h4>
            <ul>
              {items.map((i, n) => (
                <li key={`${i.itemId}${n}`}>
                  <button type="button" className="link-btn issue-text" onClick={() => open(i.itemId)}>
                    {i.message}
                  </button>
                  {g.kind === 'missed' && i.itemId && (
                    <span className="row">
                      <button type="button" className="btn small" onClick={() => run(() => service.setTaskDone(i.itemId!, true), 'Done ✓')}>
                        Done
                      </button>
                      <button type="button" className="btn small" onClick={() => run(() => service.rescheduleTask(i.itemId!), 'Rescheduled')}>
                        Reschedule
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}

export function ActivityPanel() {
  const state = usePlannerState();
  const [all, setAll] = useState(false);
  const log = all ? state.log : state.log.slice(0, 12);
  return (
    <section className="panel" aria-label="Activity">
      <h3>Activity</h3>
      {log.length === 0 && <p className="muted small">Changes Planner makes show up here.</p>}
      <ul className="activity">
        {log.map((l, i) => (
          <li key={i} className={`a-${l.kind}`}>
            <time>{formatHM(minutesOfDay(l.at))}</time> {l.text}
          </li>
        ))}
      </ul>
      {state.log.length > 12 && (
        <button type="button" className="link-btn" onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show all ${state.log.length}`}
        </button>
      )}
    </section>
  );
}
