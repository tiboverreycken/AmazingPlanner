import { useEffect, useMemo, useState } from 'react';
import { useCtx, usePlannerState } from '../state/context';
import { computeAnalytics, formatHours, type Analytics, type EstimateGroup, type EstimateTask, type GroupBy } from '../lib/analytics';
import type { Model } from '../lib/model';
import { addDays, humanDate, startOfDay, WEEKDAYS_LONG, WEEKDAYS_SHORT } from '../lib/time';
import { BarList, ColumnChart, DivergingChart, Heatmap, Legend, StatTile, type Column, type DivergingColumn } from './charts';
import { Empty, Segmented } from './ui';

type RangeId = '7d' | '30d' | '90d' | '365d' | 'next30';

const RANGES: { value: RangeId; label: string }[] = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: '365d', label: 'Last 12 months' },
  { value: 'next30', label: 'Next 30 days' },
];

function rangeDates(id: RangeId, now: Date): { from: Date; to: Date } {
  const today = startOfDay(now);
  if (id === 'next30') return { from: today, to: addDays(today, 30) };
  const n = id === '7d' ? 7 : id === '30d' ? 30 : id === '90d' ? 90 : 365;
  return { from: addDays(today, -(n - 1)), to: addDays(today, 1) };
}

const pct = (x: number | null) => (x == null ? '–' : `${Math.round(x * 100)}%`);
const hoursTick = (h: number) => `${h}h`;
/** Diverging pair: + more time than planned (green) vs − less (red). */
const OVER = '#2f9e55';
const UNDER = '#ec4647';
const signedPct = (x: number | null) => (x == null ? '–' : x === 0 ? '±0%' : `${x > 0 ? '+' : '−'}${Math.round(Math.abs(x) * 100)}%`);
const signedMin = (m: number) => (m === 0 ? '±0' : `${m > 0 ? '+' : '−'}${formatHours(Math.abs(m))}`);
const minutesTick = (m: number) => (m >= 60 && m % 30 === 0 ? formatHours(m) : `${Math.round(m)}m`);

function EstimateTable({ rows, first, label }: { rows: EstimateGroup[]; first: string; label: string }) {
  return (
    <div className="table-scroll">
      <table className="estimate-table" aria-label={label}>
        <thead>
          <tr>
            <th>{first}</th>
            <th title="Tasks done or with something logged">Tasks</th>
            <th>Planned</th>
            <th>+ more</th>
            <th>− less</th>
            <th title="Net logged time compared to the planned time">vs plan</th>
            <th title="Done tasks that needed continuing">Needs continuing</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((g) => (
            <tr key={g.key}>
              <td>
                <span className="swatch-dot" style={{ background: g.color }} aria-hidden /> {g.name}
              </td>
              <td>{g.tracked}</td>
              <td>{formatHours(g.plannedMin)}</td>
              <td className="tl-more">{g.plus ? `+${formatHours(g.plus)}` : ''}</td>
              <td className="tl-less">{g.minus ? `−${formatHours(g.minus)}` : ''}</td>
              <td className={g.netShare == null || Math.abs(g.netShare) < 0.1 ? '' : g.netShare > 0 ? 'tl-more' : 'tl-less'}>
                <span className="vs-plan">
                  <span className="vs-track" aria-hidden>
                    {g.netShare != null && g.netShare !== 0 && (
                      <span className={g.netShare > 0 ? 'vs-bar over' : 'vs-bar under'} style={{ width: `${Math.min(50, Math.abs(g.netShare) * 100)}%`, background: g.netShare > 0 ? OVER : UNDER }} />
                    )}
                  </span>
                  {signedPct(g.netShare)}
                </span>
              </td>
              <td>{g.done ? `${g.continued} / ${g.done}${g.continuationRate ? ` (${pct(g.continuationRate)})` : ''}` : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MissList({ title, tasks }: { title: string; tasks: EstimateTask[] }) {
  return (
    <div className="miss-list">
      <h4>{title}</h4>
      {tasks.length === 0 ? (
        <p className="muted small">None.</p>
      ) : (
        <ul>
          {tasks.map((t) => (
            <li key={t.id}>
              <span className="swatch-dot" style={{ background: t.color }} aria-hidden />
              <span className="ml-title" title={t.title}>
                {t.title}
              </span>
              <span className="muted small">{humanDate(t.start).replace(/^\w+ /, '')}</span>
              <span className={t.net > 0 ? 'tl-more' : t.net < 0 ? 'tl-less' : 'muted'}>
                {signedMin(t.net)} of {formatHours(t.plannedMin)}
              </span>
              {t.continued && <span className="tag continued-tag">↻ continued</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Time log (+ / −) and "needs continuing": how good your estimates are. Statistics only. */
function EstimatesSection({ a, grainNoun }: { a: Analytics; grainNoun: string }) {
  const e = a.estimates;
  const t = e.totals;
  const columns: DivergingColumn[] = e.periods.map((p) => ({
    key: String(p.start.getTime()),
    label: a.grain === 'day' ? (e.periods.length <= 31 ? `${p.start.getDate()}` : p.start.getDate() === 1 ? p.label : '') : p.label,
    up: p.plus,
    down: p.minus,
    tooltip: (
      <>
        <strong>{a.grain === 'day' ? humanDate(p.start) : a.grain === 'week' ? `Week of ${humanDate(p.start)}` : p.label}</strong>
        <span className="tip-row">
          <span className="swatch-dot" style={{ background: OVER }} aria-hidden />+{formatHours(p.plus)} more than planned
        </span>
        <span className="tip-row">
          <span className="swatch-dot" style={{ background: UNDER }} aria-hidden />−{formatHours(p.minus)} less than planned
        </span>
        <span>
          net {signedMin(p.plus - p.minus)} · {p.tasks} task{p.tasks === 1 ? '' : 's'} logged
        </span>
      </>
    ),
  }));
  const groupNoun = a.groupBy === 'priority' ? 'priority' : 'label';

  return (
    <section className="card estimates wide" aria-label="Estimates">
      <h3>Estimates – time log & needs continuing</h3>
      {t.tracked === 0 ? (
        <p className="muted small">
          Nothing tracked in this period. Open a task and log how it went (−10, −5, +5, +10 or any amount), or mark it “↻ Done, needs continuing”. It's statistics
          only and never changes your plan.
        </p>
      ) : (
        <>
          <div className="stat-tiles">
            <StatTile label="More than planned" value={<span className="tl-more">+{formatHours(t.plus)}</span>} sub={t.avgPlusPerDay != null ? `avg +${formatHours(t.avgPlusPerDay)} per logged day` : 'nothing logged'} />
            <StatTile label="Less than planned" value={<span className="tl-less">−{formatHours(t.minus)}</span>} sub={t.avgMinusPerDay != null ? `avg −${formatHours(t.avgMinusPerDay)} per logged day` : 'nothing logged'} />
            <StatTile
              label="Net vs plan"
              value={signedMin(t.net)}
              sub={`${signedPct(t.plannedMin ? t.net / t.plannedMin : null)} of ${formatHours(t.plannedMin)} planned · ${t.tracked} task${t.tracked === 1 ? '' : 's'}`}
            />
            <StatTile
              label="Needs continuing"
              value={`${t.continued} / ${t.done}`}
              sub={t.done ? `${pct(t.continuationRate)} of done tasks needed a follow-up` : 'no done tasks yet'}
              tone={t.continuationRate == null ? undefined : t.continuationRate <= 0.1 ? 'ok' : t.continuationRate <= 0.3 ? 'warn' : 'bad'}
            />
            <StatTile
              label="On target"
              value={pct(t.onTargetShare)}
              sub="within ±10% and finished"
              tone={t.onTargetShare == null ? undefined : t.onTargetShare >= 0.7 ? 'ok' : t.onTargetShare >= 0.4 ? 'warn' : 'bad'}
            />
          </div>

          {e.insights.length > 0 && (
            <ul className="insights" aria-label="Estimate insights">
              {e.insights.map((i) => (
                <li key={i.text} className={`insight i-${i.tone}`}>
                  <span aria-hidden>{i.tone === 'over' ? '▲' : i.tone === 'under' ? '▼' : '✓'}</span> {i.text}
                </li>
              ))}
            </ul>
          )}

          <div className="analytics-grid">
            <section className="chart-card wide" aria-label="Logged time per period">
              <h4>
                Logged + and − per {grainNoun}
              </h4>
              <Legend
                items={[
                  { key: 'over', name: '+ more time than planned (disruptions, overruns)', color: OVER },
                  { key: 'under', name: '− less time than planned (breaks, done early)', color: UNDER },
                ]}
              />
              {t.logged === 0 ? (
                <p className="muted small">No + or − logged in this period yet.</p>
              ) : (
                <DivergingChart columns={columns} upColor={OVER} downColor={UNDER} formatTick={minutesTick} ariaLabel={`Minutes more and less than planned per ${grainNoun}`} />
              )}
              <details className="table-view">
                <summary>Show as table</summary>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>{grainNoun}</th>
                        <th>+ more</th>
                        <th>− less</th>
                        <th>Net</th>
                        <th>Tasks logged</th>
                      </tr>
                    </thead>
                    <tbody>
                      {e.periods
                        .filter((p) => p.tasks > 0)
                        .map((p) => (
                          <tr key={p.start.getTime()}>
                            <td>{a.grain === 'day' ? humanDate(p.start) : p.label}</td>
                            <td>{p.plus ? `+${formatHours(p.plus)}` : ''}</td>
                            <td>{p.minus ? `−${formatHours(p.minus)}` : ''}</td>
                            <td>{signedMin(p.plus - p.minus)}</td>
                            <td>{p.tasks}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </section>

            <section className="chart-card wide" aria-label={`Estimates by ${groupNoun}`}>
              <h4>By {groupNoun}</h4>
              <EstimateTable rows={e.groups} first={groupNoun === 'label' ? 'Label' : 'Priority'} label={`Estimates by ${groupNoun}`} />
            </section>

            <section className="chart-card wide" aria-label="Estimates by planned length">
              <h4>By planned length</h4>
              <EstimateTable rows={e.lengths} first="Planned" label="Estimates by planned length" />
            </section>

            <section className="chart-card" aria-label="Biggest overruns">
              <MissList title="Took longest beyond the plan" tasks={e.over} />
            </section>
            <section className="chart-card" aria-label="Biggest underruns">
              <MissList title="Finished most below the plan" tasks={e.under} />
            </section>
          </div>
          <p className="hint">
            Counts tasks that are done or have something logged, by the day they were planned. “vs plan” = net logged time ÷ planned time. Routine sessions aren't tracked.
          </p>
        </>
      )}
    </section>
  );
}

const SPENT_FILTER_KEY = 'planner.spentFilter';

/** "2h − 5m = 1h 55m": planned, the logged compensation, and the time really spent. */
function SpentSum({ planned, adjust, spent }: { planned: number; adjust: number; spent: number }) {
  return (
    <span className="spent-sum">
      <span className="ss-planned" title="Planned">
        {formatHours(planned)}
      </span>
      <span className={`ss-adjust ${adjust > 0 ? 'tl-more' : adjust < 0 ? 'tl-less' : 'muted'}`} title="Logged">
        {adjust > 0 ? '+' : adjust < 0 ? '−' : '±'} {adjust === 0 ? '0' : formatHours(Math.abs(adjust))}
      </span>
      <span className="ss-eq" aria-hidden>
        =
      </span>
      <strong className="ss-spent" title="Spent">
        {formatHours(spent)}
      </strong>
    </span>
  );
}

function readSpentFilter(): Partial<Record<GroupBy, string[]>> {
  try {
    const v = JSON.parse(localStorage.getItem(SPENT_FILTER_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Partial<Record<GroupBy, string[]>>) : {};
  } catch {
    return {};
  }
}

/** Time really spent (duration ± logged compensation) per day / period, filterable to some categories. */
function SpentSection({ a, grainNoun }: { a: Analytics; grainNoun: string }) {
  const [filters, setFilters] = useState(readSpentFilter);
  useEffect(() => localStorage.setItem(SPENT_FILTER_KEY, JSON.stringify(filters)), [filters]);
  const cats = a.categories.filter((c) => c.count > 0);
  const picked = (filters[a.groupBy] ?? []).filter((k) => cats.some((c) => c.key === k));
  const shown = picked.length ? cats.filter((c) => picked.includes(c.key)) : cats;
  const keys = shown.map((c) => c.key);
  const setPicked = (next: string[]) => setFilters((f) => ({ ...f, [a.groupBy]: next }));
  const toggle = (k: string) => setPicked(picked.includes(k) ? picked.filter((x) => x !== k) : [...picked, k]);

  const sumOf = (rec: Record<string, number>) => keys.reduce((t, k) => t + (rec[k] ?? 0), 0);
  const total = shown.reduce((t, c) => t + c.spent, 0);
  // Set-out durations (not calendar lengths cut short by marking a task done early).
  const planned = a.dailySpent.reduce((t, d) => t + d.items.reduce((u, i) => u + (keys.includes(i.category) ? i.planned : 0), 0), 0);
  const perDay = a.dailySpent.map((d) => ({ day: d.day, min: sumOf(d.spent) }));
  const active = perDay.filter((d) => d.min > 0);
  const busiest = active.reduce<{ day: Date; min: number } | null>((b, d) => (!b || d.min > b.min ? d : b), null);
  const what = a.groupBy === 'label' ? 'labels' : a.groupBy === 'priority' ? 'priorities' : 'types';
  const adjust = total - planned;
  // Per day, only the items of the categories shown.
  const days = a.dailySpent
    .map((d) => {
      const items = d.items.filter((i) => keys.includes(i.category));
      return {
        day: d.day,
        items,
        planned: items.reduce((t, i) => t + i.planned, 0),
        spent: items.reduce((t, i) => t + i.spent, 0),
      };
    })
    .filter((d) => d.items.length > 0)
    .map((d) => ({ ...d, adjust: d.spent - d.planned }));

  const columns: Column[] = a.buckets.map((b) => ({
    key: String(b.start.getTime()),
    label: b.label,
    segments: shown.map((c) => ({ key: c.key, name: c.name, color: c.color, value: (b.spent[c.key] ?? 0) / 60 })),
    tooltip: (
      <>
        <strong>{a.grain === 'day' ? humanDate(b.start) : a.grain === 'week' ? `Week of ${humanDate(b.start)}` : b.label}</strong>
        <span className="tip-row tip-spent">
          <span className="tip-name">Total</span>
          <SpentSum planned={sumOf(b.spentPlanned)} adjust={sumOf(b.spent) - sumOf(b.spentPlanned)} spent={sumOf(b.spent)} />
        </span>
        {shown
          .filter((c) => (b.spentPlanned[c.key] ?? 0) > 0 || (b.spent[c.key] ?? 0) > 0)
          .map((c) => (
            <span key={c.key} className="tip-row tip-spent">
              <span className="tip-name">
                <span className="swatch-dot" style={{ background: c.color }} aria-hidden />
                {c.name}
              </span>
              <SpentSum planned={b.spentPlanned[c.key] ?? 0} adjust={(b.spent[c.key] ?? 0) - (b.spentPlanned[c.key] ?? 0)} spent={b.spent[c.key] ?? 0} />
            </span>
          ))}
      </>
    ),
  }));

  return (
    <section className="card chart-card wide spent" aria-label="Time spent">
      <h3>Time spent per {grainNoun}</h3>
      <div className="spent-filter" role="group" aria-label={`Only count these ${what}`}>
        <button type="button" className={`chip ${picked.length === 0 ? 'active' : ''}`} aria-pressed={picked.length === 0} onClick={() => setPicked([])}>
          All
        </button>
        {cats.map((c) => (
          <button
            type="button"
            key={c.key}
            className={`label-chip selectable ${picked.includes(c.key) ? 'selected' : ''}`}
            style={{ ['--c' as string]: c.color }}
            aria-pressed={picked.includes(c.key)}
            onClick={() => toggle(c.key)}
          >
            {c.name}
          </button>
        ))}
      </div>
      <div className="stat-tiles">
        <StatTile
          label={picked.length ? `Spent on ${picked.length === 1 ? shown[0]?.name : `${picked.length} ${what}`}` : 'Time spent'}
          value={formatHours(total)}
          sub={
            <>
              {formatHours(planned)} planned <span className={adjust > 0 ? 'tl-more' : adjust < 0 ? 'tl-less' : ''}>{signedMin(adjust)}</span> logged
            </>
          }
        />
        <StatTile label="Per day" value={active.length ? formatHours(Math.round(total / active.length)) : '–'} sub={`average over ${active.length} day${active.length === 1 ? '' : 's'} with something`} />
        <StatTile label="Most in one day" value={busiest ? formatHours(busiest.min) : '–'} sub={busiest ? humanDate(busiest.day) : undefined} />
      </div>
      <Legend items={shown} />
      {total === 0 ? (
        <p className="muted small">Nothing spent on {picked.length ? 'these' : 'any'} {what} in this period.</p>
      ) : (
        <ColumnChart columns={columns} formatTick={hoursTick} ariaLabel={`Hours spent per ${grainNoun}`} />
      )}
      <section className="spent-days" aria-label="Time spent per day">
        <h4>Per day</h4>
        {days.length === 0 ? (
          <p className="muted small">No items in this period.</p>
        ) : (
          <ul>
            {days.map((d) => (
              <li key={d.day.getTime()}>
                <details>
                  <summary>
                    <span className="sd-day">{humanDate(d.day)}</span>
                    <SpentSum planned={d.planned} adjust={d.adjust} spent={d.spent} />
                  </summary>
                  <ul className="sd-items">
                    {d.items.map((i) => (
                      <li key={i.id}>
                        <span className="swatch-dot" style={{ background: i.color }} aria-hidden />
                        <span className="sd-title" title={i.title}>
                          {i.kind === 'session' && '🔁 '}
                          {i.title}
                        </span>
                        <SpentSum planned={i.planned} adjust={i.adjust} spent={i.spent} />
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="hint">
        Time spent = each item's set duration (even when you marked it done early), plus or minus the time you logged for it (+5m, −10m …). Open a day to see its items. Pick {what} above to count only
        those.
      </p>
    </section>
  );
}

export function AnalyticsView() {
  const { service, now } = useCtx();
  const state = usePlannerState();
  const [range, setRange] = useState<RangeId>(() => (localStorage.getItem('planner.analyticsRange') as RangeId) || '30d');
  const [groupBy, setGroupBy] = useState<GroupBy>(() => (localStorage.getItem('planner.analyticsGroup') as GroupBy) || 'label');
  const [model, setModel] = useState<Model | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  useEffect(() => localStorage.setItem('planner.analyticsRange', range), [range]);
  useEffect(() => localStorage.setItem('planner.analyticsGroup', groupBy), [groupBy]);

  const dayKey = startOfDay(now).getTime();
  const { from, to } = useMemo(() => rangeDates(range, new Date(dayKey)), [range, dayKey]);

  // Load the range from Google Calendar (the regular sync only covers recent weeks); reload after each sync.
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    service
      .loadRange(from, to)
      .then((m) => alive && setModel(m))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [service, from, to, state.lastSync]);

  const a = useMemo(() => (model ? computeAnalytics(model, { from, to, now, settings: state.settings, groupBy }) : null), [model, from, to, now, state.settings, groupBy]);

  const toolbar = (
    <div className="analytics-toolbar">
      <Segmented<RangeId> ariaLabel="Date range" value={range} onChange={setRange} options={RANGES} />
      <label className="inline">
        Group by
        <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)} aria-label="Group by">
          <option value="label">Label</option>
          <option value="priority">Priority</option>
          <option value="type">Tasks vs routines</option>
        </select>
      </label>
      <span className="muted small">
        {humanDate(from)} – {humanDate(addDays(to, -1))}
        {loading && ' · loading…'}
      </span>
    </div>
  );

  if (error) {
    return (
      <section className="analytics" aria-label="Analytics">
        {toolbar}
        <p className="err">Couldn't load statistics: {error}</p>
      </section>
    );
  }
  if (!a) {
    return (
      <section className="analytics" aria-label="Analytics">
        {toolbar}
        <p className="muted">Loading statistics…</p>
      </section>
    );
  }

  const t = a.totals;
  const budget = state.settings.dailyEnergyBudget;
  const grainNoun = a.grain === 'day' ? 'day' : a.grain === 'week' ? 'week' : 'month';
  const future = range === 'next30';

  const timeColumns: Column[] = a.buckets.map((b) => ({
    key: String(b.start.getTime()),
    label: b.label,
    // In hours so the axis gets round ticks (0 / 2.5 / 5h …).
    segments: a.categories.map((c) => ({ key: c.key, name: c.name, color: c.color, value: (b.minutes[c.key] ?? 0) / 60 })),
    tooltip: (
      <>
        <strong>
          {a.grain === 'day' ? humanDate(b.start) : a.grain === 'week' ? `Week of ${humanDate(b.start)}` : b.label}
        </strong>
        <span>
          {formatHours(b.totalMin)} · {b.count} item{b.count === 1 ? '' : 's'}
          {b.energy > 0 ? ` · ⚡${b.energy}` : ''}
        </span>
        {a.categories
          .filter((c) => (b.minutes[c.key] ?? 0) > 0)
          .map((c) => (
            <span key={c.key} className="tip-row">
              <span className="swatch-dot" style={{ background: c.color }} aria-hidden />
              {c.name}: {formatHours(b.minutes[c.key])}
            </span>
          ))}
      </>
    ),
  }));

  const energyColumns: Column[] = a.dailyEnergy.map((d) => ({
    key: String(d.day.getTime()),
    label: a.dailyEnergy.length <= 31 ? `${d.day.getDate()}` : d.day.getDate() === 1 ? humanDate(d.day).replace(/^\w+ \d+ /, '') : '',
    segments: [{ key: 'e', name: 'Energy', color: 'var(--accent)', value: d.energy }],
    tooltip: (
      <>
        <strong>{humanDate(d.day)}</strong>
        <span>
          Energy {d.energy}
          {budget > 0 ? ` of ${budget}${d.energy > budget ? ' – over budget' : ''}` : ''}
        </span>
      </>
    ),
  }));

  // Heatmap: only the hours that have something (at least 07–21).
  const activeHours = a.heat[0].map((_, h) => a.heat.some((row) => row[h] > 0));
  const firstH = Math.min(7, activeHours.indexOf(true) < 0 ? 7 : activeHours.indexOf(true));
  const lastH = Math.max(21, activeHours.lastIndexOf(true));
  const hours = Array.from({ length: lastH - firstH + 1 }, (_, i) => firstH + i);
  const weekdays = [0, 1, 2, 3, 4, 5, 6].map((i) => (i + state.settings.weekStartsOn) % 7);

  return (
    <section className="analytics" aria-label="Analytics">
      {toolbar}

      {t.items === 0 ? (
        <Empty>No tasks or routine sessions in this period yet.</Empty>
      ) : (
        <>
          <div className="stat-tiles">
            <StatTile label={future ? 'Time planned' : 'Time scheduled'} value={formatHours(t.minutes)} sub={`${t.tasks} task${t.tasks === 1 ? '' : 's'} · ${t.sessions} session${t.sessions === 1 ? '' : 's'}`} />
            <StatTile
              label="Completed"
              value={future ? '–' : `${t.pastDone} / ${t.pastItems}`}
              sub={future ? 'nothing has happened yet' : `${pct(t.completionRate)} of past items marked done`}
              tone={t.completionRate == null ? undefined : t.completionRate >= 0.7 ? 'ok' : t.completionRate >= 0.4 ? 'warn' : 'bad'}
            />
            <StatTile
              label="Missed tasks"
              value={future ? '–' : t.missedTasks}
              sub={t.deadlinesMet + t.deadlinesMissed > 0 ? `hard deadlines: ${t.deadlinesMet} met, ${t.deadlinesMissed} missed` : 'past tasks not marked done'}
              tone={future ? undefined : t.missedTasks === 0 ? 'ok' : 'warn'}
            />
            <StatTile
              label="Avg. daily energy"
              value={t.avgDailyEnergy ?? '–'}
              sub={t.avgDailyEnergy == null ? 'rate items to see energy' : budget > 0 ? `budget ${budget} · ${t.overBudgetDays} day${t.overBudgetDays === 1 ? '' : 's'} over` : `${pct(t.ratedShare)} of items rated`}
              tone={t.avgDailyEnergy == null || budget <= 0 ? undefined : t.overBudgetDays === 0 ? 'ok' : 'warn'}
            />
            <StatTile
              label="Busiest"
              value={t.busiestWeekday != null ? WEEKDAYS_LONG[t.busiestWeekday] : '–'}
              sub={t.busiestHour != null ? `most planned around ${String(t.busiestHour).padStart(2, '0')}:00` : undefined}
            />
            <StatTile label="Fixed events" value={formatHours(t.fixedMinutes)} sub="other events in your Planning calendar" />
          </div>

          <div className="analytics-grid">
            <SpentSection a={a} grainNoun={grainNoun} />

            <EstimatesSection a={a} grainNoun={grainNoun} />

            <section className="card chart-card wide" aria-label="Time over time">
              <h3>
                Time per {grainNoun} by {groupBy === 'label' ? 'label' : groupBy === 'priority' ? 'priority' : 'type'}
              </h3>
              <Legend items={a.categories} />
              <ColumnChart columns={timeColumns} formatTick={hoursTick} ariaLabel={`Hours per ${grainNoun}, stacked by ${groupBy}`} />
              <details className="table-view">
                <summary>Show as table</summary>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>{grainNoun}</th>
                        {a.categories.map((c) => (
                          <th key={c.key}>{c.name}</th>
                        ))}
                        <th>Total</th>
                        <th>Energy</th>
                      </tr>
                    </thead>
                    <tbody>
                      {a.buckets.map((b) => (
                        <tr key={b.start.getTime()}>
                          <td>{a.grain === 'day' ? humanDate(b.start) : b.label}</td>
                          {a.categories.map((c) => (
                            <td key={c.key}>{b.minutes[c.key] ? formatHours(b.minutes[c.key]) : ''}</td>
                          ))}
                          <td>{formatHours(b.totalMin)}</td>
                          <td>{b.energy || ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </section>

            <section className="card chart-card" aria-label="Breakdown">
              <h3>Where the time goes</h3>
              <BarList
                ariaLabel={`Time by ${groupBy}`}
                rows={a.categories.map((c) => ({
                  key: c.key,
                  name: c.name,
                  color: c.color,
                  value: c.minutes,
                  display: formatHours(c.minutes),
                  sub: `${pct(c.share)}${c.count ? ` · ${c.count} item${c.count === 1 ? '' : 's'}` : ''}`,
                }))}
              />
              {groupBy === 'label' && <p className="hint">Items count under their first label (the one that colours the event).</p>}
            </section>

            <section className="card chart-card" aria-label="Energy by category">
              <h3>Energy by {groupBy === 'label' ? 'label' : groupBy === 'priority' ? 'priority' : 'type'}</h3>
              {t.energy === 0 ? (
                <p className="muted small">No energy ratings in this period. Rate tasks and routines (0–100) in their editor or with ⚡60 in quick add.</p>
              ) : (
                <BarList
                  ariaLabel="Energy by category"
                  rows={a.categories
                    .filter((c) => c.energy > 0)
                    .sort((x, y) => y.energy - x.energy)
                    .map((c) => ({ key: c.key, name: c.name, color: c.color, value: c.energy, display: `⚡${c.energy}`, sub: c.minutes ? `${Math.round((c.energy / (c.minutes / 60)) * 10) / 10} per hour` : undefined }))}
                />
              )}
            </section>

            <section className="card chart-card wide" aria-label="Daily energy">
              <h3>Daily energy</h3>
              {t.energy === 0 ? (
                <p className="muted small">No energy ratings in this period yet.</p>
              ) : (
                <>
                  <ColumnChart columns={energyColumns} formatTick={(v) => String(v)} reference={budget > 0 ? { value: budget, label: `budget ${budget}` } : undefined} ariaLabel="Energy per day" />
                  <p className="hint">
                    {t.peakDay && `Peak: ${humanDate(t.peakDay.day)} (⚡${t.peakDay.energy}). `}
                    {budget > 0 && `${t.overBudgetDays} day${t.overBudgetDays === 1 ? '' : 's'} over your daily budget of ${budget}.`}
                  </p>
                </>
              )}
            </section>

            <section className="card chart-card wide" aria-label="Week rhythm">
              <h3>Your week rhythm</h3>
              <Heatmap
                rows={weekdays.map((d) => ({ key: String(d), label: WEEKDAYS_SHORT[d], cells: hours.map((h) => a.heat[d][h]) }))}
                colLabels={hours.map((h) => (h % 3 === 0 ? String(h).padStart(2, '0') : ''))}
                format={(v) => formatHours(Math.round(v))}
                describe={(r, c) => `${WEEKDAYS_LONG[weekdays[r]]} ${String(hours[c]).padStart(2, '0')}:00–${String(hours[c] + 1).padStart(2, '0')}:00`}
              />
            </section>

            <section className="card chart-card" aria-label="Priorities">
              <h3>Time by priority</h3>
              <BarList
                ariaLabel="Time by priority quadrant"
                rows={a.quadrants.map((q, i) => ({
                  key: q.id,
                  name: q.subtitle,
                  color: ['#d4433a', '#d9821a', '#3451d1', '#858892'][i],
                  value: q.minutes,
                  display: formatHours(q.minutes),
                  sub: pct(q.share),
                }))}
              />
              <p className="hint">Healthy plans spend most time on “Important, not urgent”.</p>
            </section>

            <section className="card chart-card" aria-label="Routines">
              <h3>Routine adherence</h3>
              {a.routines.length === 0 ? (
                <p className="muted small">No routine sessions in this period.</p>
              ) : (
                <table className="routine-table">
                  <thead>
                    <tr>
                      <th>Routine</th>
                      <th>Done</th>
                      <th>Rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {a.routines.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <span className="swatch-dot" style={{ background: r.color }} aria-hidden /> {r.title}
                        </td>
                        <td>
                          {r.done} / {r.past}
                          {r.upcoming > 0 && <span className="muted small"> (+{r.upcoming} ahead)</span>}
                        </td>
                        <td className="rate-cell">
                          {r.rate == null ? (
                            <span className="muted">–</span>
                          ) : (
                            <>
                              <span className="hbar small" aria-hidden>
                                <span style={{ width: `${r.rate * 100}%` }} />
                              </span>
                              {pct(r.rate)}
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="hint">A session counts as done when you mark it done.</p>
            </section>
          </div>
        </>
      )}
    </section>
  );
}
