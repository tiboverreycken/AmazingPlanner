import { useAction, useCtx, usePlannerState } from '../state/context';
import { Empty, LabelChips, QuadrantBadge } from './ui';
import { describeRoutine } from '../lib/routines';
import { formatDuration, humanDate, humanDateTime } from '../lib/time';
import { occurrencesOf } from '../lib/planner';

export function RoutinesView() {
  const state = usePlannerState();
  const { service, openEditor, now } = useCtx();
  const run = useAction();
  const routines = state.model.routines;
  return (
    <section aria-label="Routines">
      <div className="toolbar">
        <p className="muted small">
          Routines create sessions {state.settings.horizonDays} days ahead. Each routine has one main entry (an all-day event on its start date) – edit it here or in Google Calendar.
        </p>
        <span className="spacer" />
        <button type="button" className="btn primary" onClick={() => openEditor({ type: 'routine' })}>
          + New routine
        </button>
      </div>
      {routines.length === 0 && (
        <Empty>
          No routines yet. Try “Running – 2× per week, at least 1 rest day, 07:00–20:00” or “Lunch break – daily on weekdays, 12:00–14:00”.
        </Empty>
      )}
      <div className="routine-grid">
        {routines.map((r) => {
          const occ = occurrencesOf(state.model, r);
          const upcoming = occ.filter((o) => o.end > now && !o.placeholder).slice(0, 5);
          const unplaced = state.issues.filter((i) => i.kind === 'unplaced' && i.itemId === r.id);
          const sessionIds = new Set(occ.map((o) => o.id));
          const conflicts = state.issues.filter((i) => i.kind === 'conflict' && !!i.itemId && sessionIds.has(i.itemId));
          const doneCount = occ.filter((o) => o.meta.status === 'done').length;
          return (
            <article key={r.id} className={`routine-card ${r.meta.paused ? 'paused' : ''}`}>
              <header>
                <h3>🔁 {r.title}</h3>
                <QuadrantBadge urgent={r.meta.urgent} important={r.meta.important} />
              </header>
              <p className="rule">
                {describeRoutine(r.meta)} · {formatDuration(r.meta.durationMin)}
              </p>
              <p className="muted small">
                Since {humanDate(r.meta.from)}
                {r.meta.until ? ` until ${humanDate(r.meta.until)}` : ''} · {doneCount} done
              </p>
              <LabelChips labels={r.meta.labels} settings={state.settings} />
              {unplaced.length > 0 && (
                <p className="warn-text small">
                  {unplaced.length} session{unplaced.length > 1 ? 's' : ''} couldn't fit – widen the window/days or free some time.
                </p>
              )}
              {conflicts.length > 0 && (
                <p className="warn-text small">
                  ⚠ {conflicts.length} session{conflicts.length > 1 ? 's' : ''} overlap{conflicts.length > 1 ? '' : 's'} other items – move one of them or widen the window/days.
                </p>
              )}
              <ul className="upcoming">
                {upcoming.map((o) => (
                  <li key={o.id}>
                    <button type="button" className="link-btn" onClick={() => openEditor({ type: 'session', id: o.id })}>
                      {o.meta.locked ? '🔒 ' : ''}
                      {o.meta.status === 'done' ? '✓ ' : ''}
                      {humanDateTime(o.start, now)}
                    </button>
                  </li>
                ))}
                {upcoming.length === 0 && !r.meta.paused && <li className="muted small">No upcoming sessions</li>}
              </ul>
              <footer>
                <button type="button" className="btn small" onClick={() => openEditor({ type: 'routine', id: r.id })}>
                  Edit
                </button>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => run(() => service.setRoutinePaused(r.id, !r.meta.paused), r.meta.paused ? 'Routine resumed' : 'Routine paused')}
                >
                  {r.meta.paused ? 'Resume' : 'Pause'}
                </button>
                {r.htmlLink && (
                  <a className="btn small ghost" href={r.htmlLink} target="_blank" rel="noreferrer">
                    Main entry ↗
                  </a>
                )}
              </footer>
            </article>
          );
        })}
      </div>
    </section>
  );
}
