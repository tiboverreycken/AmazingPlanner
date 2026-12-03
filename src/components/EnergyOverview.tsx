import { useCtx, usePlannerState } from '../state/context';
import { dayEnergy, energyLevel, ENERGY_LEVEL_TEXT, type PlanItem } from '../lib/energy';
import { formatHM, humanDate, minutesOfDay, WEEKDAYS_LONG } from '../lib/time';
import { energyWord, labelColor } from './ui';

const LEVEL_ICON = { none: '', ok: '✓', high: '!', over: '⚠' } as const;

/** Day view sidebar: how much energy the day's tasks and sessions take, against your daily budget. */
export function EnergyOverview({ day, items }: { day: Date; items: PlanItem[] }) {
  const { now, openEditor } = useCtx();
  const { settings } = usePlannerState();
  const e = dayEnergy(items, day, settings.dailyEnergyBudget, now);
  const level = energyLevel(e.total, e.budget);
  const fill = e.ratio == null ? 0 : Math.min(1, e.ratio);
  const maxPart = Math.max(1, ...e.parts.map((p) => p.energy));
  const open = (i: PlanItem) => openEditor(i.kind === 'task' ? { type: 'task', id: i.id } : { type: 'session', id: i.id });

  return (
    <aside className="energy-panel card" aria-label="Daily energy overview">
      <h3>
        Energy · {WEEKDAYS_LONG[day.getDay()]} {humanDate(day).replace(/^\w+ /, '')}
      </h3>

      <div className="energy-hero">
        <span className="energy-total">{e.total}</span>
        <span className="muted">{e.budget > 0 ? `of ${e.budget} budget` : 'energy planned'}</span>
      </div>
      {e.budget > 0 && (
        <>
          <div
            className={`energy-meter e-${level}`}
            role="meter"
            aria-label="Energy used of daily budget"
            aria-valuemin={0}
            aria-valuemax={e.budget}
            aria-valuenow={e.total}
            aria-valuetext={`${e.total} of ${e.budget}${level !== 'none' ? `, ${ENERGY_LEVEL_TEXT[level]}` : ''}`}
          >
            <span style={{ width: `${fill * 100}%` }} />
          </div>
          {level !== 'none' && (
            <p className={`energy-status e-${level}`}>
              {LEVEL_ICON[level]} {ENERGY_LEVEL_TEXT[level]}
              {level === 'over' ? ` by ${e.total - e.budget}` : ` · ${e.budget - e.total} left`}
            </p>
          )}
        </>
      )}

      <dl className="energy-stats">
        <div>
          <dt>Done</dt>
          <dd>{e.done}</dd>
        </div>
        <div>
          <dt>Still ahead</dt>
          <dd>{e.remaining}</dd>
        </div>
        <div>
          <dt>Items</dt>
          <dd>
            {e.items.length}
            {e.unrated.length > 0 && <span className="muted small"> ({e.unrated.length} unrated)</span>}
          </dd>
        </div>
        <div>
          <dt>Average</dt>
          <dd>{e.rated.length ? Math.round(e.total / e.rated.length) : '–'}</dd>
        </div>
      </dl>

      {e.rated.length > 0 && (
        <>
          <h4>By part of the day</h4>
          <ul className="energy-parts">
            {e.parts.map((p) => (
              <li key={p.id} title={`${p.label}: ${p.energy} energy in ${p.count} item${p.count === 1 ? '' : 's'}`}>
                <span className="part-name">{p.label.replace(/ \(.*\)/, '')}</span>
                <span className="hbar">
                  <span style={{ width: `${(p.energy / maxPart) * 100}%` }} />
                </span>
                <span className="part-val">{p.energy}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      <h4>Items</h4>
      {e.items.length === 0 ? (
        <p className="muted small">Nothing planned on this day.</p>
      ) : (
        <ul className="energy-items">
          {e.items.map((i) => (
            <li key={i.id} className={i.done ? 'done' : ''}>
              <button type="button" className="energy-item" onClick={() => open(i)} title={i.energy != null ? `${i.title}: ${i.energy}/100 (${energyWord(i.energy)})` : `${i.title}: not rated – click to rate`}>
                <span className="ei-time">{formatHM(minutesOfDay(i.start))}</span>
                <span className="ei-dot" style={{ background: labelColor(settings, i.labels) }} aria-hidden />
                <span className="ei-title">
                  {i.kind === 'session' && '🔁 '}
                  {i.done && '✓ '}
                  {i.title}
                </span>
                {i.energy != null ? (
                  <>
                    <span className="ei-bar" aria-hidden>
                      <span style={{ width: `${i.energy}%` }} />
                    </span>
                    <span className="ei-val">{i.energy}</span>
                  </>
                ) : (
                  <span className="ei-unrated">rate</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {e.items.length > 0 && e.rated.length === 0 && (
        <p className="hint">Give tasks and routines an energy (0–100) in their editor – or type ⚡60 in quick add – to see your daily load.</p>
      )}
      {e.peak && (
        <p className="hint">
          Most demanding: <strong>{e.peak.title}</strong> ({e.peak.energy}).
        </p>
      )}
    </aside>
  );
}
