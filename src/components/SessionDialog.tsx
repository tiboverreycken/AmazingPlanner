import { useAction, useCtx, usePlannerState } from '../state/context';
import { CommuteTag, EnergyTag, Modal } from './ui';
import { formatHM, humanDateTime, minutesOfDay } from '../lib/time';
import { parseOccurrenceId } from '../lib/routines';

export function SessionDialog({ id }: { id: string }) {
  const { service, openEditor, now } = useCtx();
  const state = usePlannerState();
  const run = useAction();
  const o = state.model.occurrences.find((x) => x.id === id);
  const routine = o ? state.model.routines.find((r) => r.seriesId === o.seriesId) : undefined;
  const close = () => openEditor(null);
  if (!o) {
    return (
      <Modal title="Session" onClose={close}>
        <p>This session no longer exists.</p>
      </Modal>
    );
  }
  const key = parseOccurrenceId(o.id);
  const demand = state.demands.find((d) => d.id === o.id);
  const done = o.meta.status === 'done';
  return (
    <Modal
      title={`🔁 ${o.title}`}
      onClose={close}
      footer={
        <>
          {routine && (
            <button type="button" className="btn ghost" onClick={() => openEditor({ type: 'routine', id: routine.id })}>
              Edit routine
            </button>
          )}
          {o.htmlLink && (
            <a className="btn ghost" href={o.htmlLink} target="_blank" rel="noreferrer">
              Open in Google Calendar
            </a>
          )}
          <span className="spacer" />
          <button type="button" className="btn ghost" onClick={close}>
            Close
          </button>
        </>
      }
    >
      <div className="session-info">
        <p>
          {o.placeholder ? (
            <span className="warn-text">Couldn't be placed in its period.</span>
          ) : (
            <>
              <strong>{humanDateTime(o.start, now)}</strong> – {formatHM(minutesOfDay(o.end))}
            </>
          )}
        </p>
        <p className="muted">
          Session {(key?.index ?? o.index) + 1}
          {routine ? ` of ${routine.meta.timesPerPeriod}` : ''}
          {demand ? ` · ${demand.periodLabel}` : ''}
          {o.meta.locked ? ' · pinned' : ''}
          {done ? ' · done' : ''}
          {routine?.meta.energy != null && (
            <>
              {' · '}
              <EnergyTag value={routine.meta.energy} />
            </>
          )}
          {routine && (routine.meta.commuteBeforeMin || routine.meta.commuteAfterMin) ? (
            <>
              {' · '}
              <CommuteTag before={routine.meta.commuteBeforeMin} after={routine.meta.commuteAfterMin} />
            </>
          ) : null}
        </p>
        <div className="row wrap">
          <button type="button" className="btn" onClick={() => run(() => service.setOccurrenceDone(o.id, !done), done ? 'Marked as not done' : 'Nice! Marked as done').then((ok) => ok && close())}>
            {done ? 'Mark not done' : '✓ Done'}
          </button>
          <button type="button" className="btn" onClick={() => run(() => service.setOccurrenceLocked(o.id, !o.meta.locked), o.meta.locked ? 'Unpinned' : 'Pinned')}>
            {o.meta.locked ? 'Unpin (let Planner move it)' : '📌 Pin here'}
          </button>
          <button
            type="button"
            className="btn danger ghost"
            onClick={() => run(() => service.skipOccurrence(o.id), 'Session skipped').then((ok) => ok && close())}
          >
            Skip this session
          </button>
        </div>
        <p className="hint">
          {o.meta.locked
            ? 'Pinned: re-planning never moves this session.'
            : o.start.getTime() < now.getTime() + state.settings.freezeMinutes * 60_000 && o.end > now
              ? `Planned by Planner. It starts within ${Math.round(state.settings.freezeMinutes / 6) / 10} h, so Planner won't reshuffle it on its own (editing the routine still applies).`
              : 'Planned by Planner: it may move when priorities change. Pin it to keep it here.'}{' '}
          Drag it in the week view (or in Google Calendar) to move it – it gets pinned and the rest of the routine re-plans around it.
        </p>
      </div>
    </Modal>
  );
}
