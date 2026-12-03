import { useState } from 'react';
import { useAction, useCtx } from '../state/context';
import type { Task } from '../lib/model';
import { formatAdjust, MAX_TIME_ADJUST_MIN, timeLogTotals } from '../lib/metadata';
import { formatDuration, parseDuration } from '../lib/time';

const QUICK = [-10, -5, 5, 10];

/**
 * Log how the task really went, for statistics only: "+10" = took 10 min more than planned
 * (a disruption), "−5" = 5 min less (a break, done early). The plan never changes.
 */
export function TimeLogPanel({ task }: { task: Task }) {
  const { service } = useCtx();
  const run = useAction();
  const [custom, setCustom] = useState('');
  const log = task.meta.timeLog ?? [];
  const t = timeLogTotals(log);
  const customMin = custom.trim() ? parseDuration(custom) : null;
  const customOk = customMin != null && customMin <= MAX_TIME_ADJUST_MIN;
  const add = (d: number) => run(() => service.adjustTaskTime(task.id, d), `${formatAdjust(d)} logged for “${task.title}”`);
  const planned = task.meta.durationMin;
  const actual = Math.max(0, planned + t.net);

  return (
    <div className="time-log" aria-label="Time log">
      <div className="row center wrap">
        {QUICK.map((d) => (
          <button type="button" key={d} className={`btn small tl-btn ${d > 0 ? 'more' : 'less'}`} onClick={() => add(d)} aria-label={`Log ${d > 0 ? d + ' minutes more' : -d + ' minutes less'}`}>
            {formatAdjust(d)}
          </button>
        ))}
        <span className="tl-custom">
          <input
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="any, e.g. 25m"
            aria-label="Custom amount"
            aria-invalid={!!custom.trim() && !customOk}
            className={custom.trim() && !customOk ? 'invalid' : ''}
          />
          <button type="button" className="btn small tl-btn less" disabled={!customOk} onClick={() => customOk && add(-customMin!).then((ok) => ok && setCustom(''))} aria-label="Log custom amount less">
            −
          </button>
          <button type="button" className="btn small tl-btn more" disabled={!customOk} onClick={() => customOk && add(customMin!).then((ok) => ok && setCustom(''))} aria-label="Log custom amount more">
            +
          </button>
        </span>
      </div>
      {log.length > 0 ? (
        <>
          <ul className="tl-entries" aria-label="Logged adjustments">
            {log.map((d, i) => (
              <li key={i} className={d > 0 ? 'more' : 'less'}>
                {formatAdjust(d)}
                <button type="button" className="tl-x" aria-label={`Remove ${formatAdjust(d)}`} title="Remove (e.g. a mis-tap)" onClick={() => run(() => service.removeTaskTimeEntry(task.id, i))}>
                  ×
                </button>
              </li>
            ))}
          </ul>
          <p className="tl-summary">
            Planned {formatDuration(planned)} · <span className="tl-more">+{formatDuration(t.plus)}</span> / <span className="tl-less">−{formatDuration(t.minus)}</span> →{' '}
            <strong>about {formatDuration(actual)} really spent</strong>
            {t.net !== 0 && ` (${formatAdjust(t.net)}, ${t.net > 0 ? '+' : '−'}${Math.round((Math.abs(t.net) / planned) * 100)}%)`}
          </p>
        </>
      ) : (
        <p className="hint">Nothing logged yet.</p>
      )}
    </div>
  );
}
