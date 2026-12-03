/**
 * Small dependency-free charts (HTML + CSS) used by the analytics tab.
 * Conventions: thin bars (≤24px) with a 4px rounded data end, 2px surface gaps
 * between stacked segments, hairline solid gridlines, text in text colours
 * (never the series colour), a legend for ≥2 series and a hover/focus tooltip.
 */
import { useState, type ReactNode } from 'react';

export interface Segment {
  key: string;
  name: string;
  color: string;
  value: number;
}

export interface Column {
  key: string;
  label: string;
  segments: Segment[];
  tooltip: ReactNode;
}

/** Round axis maximum and ~4 ticks (1, 2, 5 × 10^k steps). */
export function niceTicks(max: number, target = 4): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  const ticks: number[] = [];
  for (let v = 0; v < max + step * 0.999; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return ticks;
}

export function Legend({ items }: { items: { key: string; name: string; color: string }[] }) {
  if (items.length < 2) return null;
  return (
    <ul className="chart-legend">
      {items.map((i) => (
        <li key={i.key}>
          <span className="swatch-dot" style={{ background: i.color }} aria-hidden />
          {i.name}
        </li>
      ))}
    </ul>
  );
}

/**
 * Vertical columns, optionally stacked. One baseline, one y-axis.
 * `reference` draws a labelled hairline (e.g. the daily energy budget).
 */
export function ColumnChart(props: {
  columns: Column[];
  formatTick: (v: number) => string;
  height?: number;
  reference?: { value: number; label: string };
  ariaLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const totals = props.columns.map((c) => c.segments.reduce((a, s) => a + s.value, 0));
  const max = Math.max(...totals, props.reference?.value ?? 0, 0);
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1] || 1;
  const n = props.columns.length;
  const labelEvery = Math.max(1, Math.ceil(n / 12));
  const height = props.height ?? 180;
  return (
    <div className="cc" role="img" aria-label={props.ariaLabel} onMouseLeave={() => setHover(null)}>
      <div className="cc-y" style={{ height }}>
        {ticks.map((t) => (
          <span key={t} style={{ bottom: `${(t / top) * 100}%` }}>
            {props.formatTick(t)}
          </span>
        ))}
      </div>
      <div className="cc-plot" style={{ height }}>
        {ticks.map((t) => (
          <div key={t} className="cc-grid" style={{ bottom: `${(t / top) * 100}%` }} />
        ))}
        {props.reference && props.reference.value > 0 && (
          <div className="cc-ref" style={{ bottom: `${(props.reference.value / top) * 100}%` }}>
            <span>{props.reference.label}</span>
          </div>
        )}
        <div className="cc-cols">
          {props.columns.map((c, i) => {
            const total = totals[i];
            const segs = c.segments.filter((s) => s.value > 0);
            return (
              <div
                key={c.key}
                className={`cc-col ${hover === i ? 'hover' : ''}`}
                tabIndex={0}
                onMouseEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
              >
                {total > 0 && (
                  <div className="cc-stack" style={{ height: `${(total / top) * 100}%` }}>
                    {segs.map((s) => (
                      <span key={s.key} style={{ flexGrow: s.value, background: s.color }} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {hover != null && (
          <div className="chart-tip" style={{ left: `${((hover + 0.5) / n) * 100}%` }} role="tooltip">
            {props.columns[hover].tooltip}
          </div>
        )}
      </div>
      <div className="cc-x">
        {props.columns.map((c, i) => (
          <span key={c.key}>{i % labelEvery === 0 ? c.label : ''}</span>
        ))}
      </div>
    </div>
  );
}

export interface DivergingColumn {
  key: string;
  label: string;
  /** Drawn above the baseline. */
  up: number;
  /** Drawn below the baseline (positive number). */
  down: number;
  tooltip: ReactNode;
}

/**
 * Columns above and below one zero baseline (e.g. minutes more / less than planned).
 * Same scale both ways; one axis labelled +x / −x; 2px gap at the baseline.
 */
export function DivergingChart(props: {
  columns: DivergingColumn[];
  upColor: string;
  downColor: string;
  formatTick: (v: number) => string;
  height?: number;
  ariaLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(0, ...props.columns.map((c) => Math.max(c.up, c.down)));
  const ticks = niceTicks(max, 2);
  const top = ticks[ticks.length - 1] || 1;
  const n = props.columns.length;
  const labelEvery = Math.max(1, Math.ceil(n / 12));
  const height = props.height ?? 200;
  const pos = (v: number) => `${50 + (v / top) * 50}%`;
  return (
    <div className="cc dc" role="img" aria-label={props.ariaLabel} onMouseLeave={() => setHover(null)}>
      <div className="cc-y" style={{ height }}>
        {ticks.map((t) => (
          <span key={`u${t}`} style={{ bottom: pos(t) }}>
            {t === 0 ? '0' : `+${props.formatTick(t)}`}
          </span>
        ))}
        {ticks
          .filter((t) => t > 0)
          .map((t) => (
            <span key={`d${t}`} style={{ bottom: pos(-t) }}>
              −{props.formatTick(t)}
            </span>
          ))}
      </div>
      <div className="cc-plot" style={{ height }}>
        {ticks
          .filter((t) => t > 0)
          .flatMap((t) => [t, -t])
          .map((t) => (
            <div key={t} className="cc-grid" style={{ bottom: pos(t) }} />
          ))}
        <div className="dc-zero" style={{ bottom: '50%' }} />
        <div className="cc-cols">
          {props.columns.map((c, i) => (
            <div
              key={c.key}
              className={`cc-col dc-col ${hover === i ? 'hover' : ''}`}
              tabIndex={0}
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
            >
              {c.up > 0 && <span className="dc-bar up" style={{ height: `calc(${(c.up / top) * 50}% - 1px)`, background: props.upColor }} />}
              {c.down > 0 && <span className="dc-bar down" style={{ height: `calc(${(c.down / top) * 50}% - 1px)`, background: props.downColor }} />}
            </div>
          ))}
        </div>
        {hover != null && (
          <div className="chart-tip" style={{ left: `${((hover + 0.5) / n) * 100}%` }} role="tooltip">
            {props.columns[hover].tooltip}
          </div>
        )}
      </div>
      <div className="cc-x">
        {props.columns.map((c, i) => (
          <span key={c.key}>{i % labelEvery === 0 ? c.label : ''}</span>
        ))}
      </div>
    </div>
  );
}

/** Horizontal bars, value at the tip. */
export function BarList(props: { rows: { key: string; name: string; color: string; value: number; display: string; sub?: string }[]; ariaLabel: string }) {
  const max = Math.max(1, ...props.rows.map((r) => r.value));
  return (
    <ul className="bar-list" aria-label={props.ariaLabel}>
      {props.rows.map((r) => (
        <li key={r.key}>
          <span className="bl-name" title={r.name}>
            <span className="swatch-dot" style={{ background: r.color }} aria-hidden />
            {r.name}
          </span>
          <span className="bl-track" title={`${r.name}: ${r.display}${r.sub ? ` · ${r.sub}` : ''}`}>
            <span className="bl-bar" style={{ width: `${(r.value / max) * 100}%`, background: r.color }} />
            <span className="bl-val">
              {r.display}
              {r.sub && <span className="muted"> · {r.sub}</span>}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Weekday × hour grid, one hue light → dark. */
export function Heatmap(props: { rows: { key: string; label: string; cells: number[] }[]; colLabels: string[]; format: (v: number) => string; describe: (row: number, col: number) => string }) {
  const [hover, setHover] = useState<{ r: number; c: number } | null>(null);
  const max = Math.max(1, ...props.rows.flatMap((r) => r.cells));
  return (
    <div className="heatmap-wrap" onMouseLeave={() => setHover(null)}>
      <div className="heatmap" style={{ gridTemplateColumns: `40px repeat(${props.colLabels.length}, minmax(14px, 1fr))` }} role="img" aria-label="When your planned time falls in the week">
        <span />
        {props.colLabels.map((l, i) => (
          <span key={i} className="hm-col">
            {l}
          </span>
        ))}
        {props.rows.map((row, r) => (
          <div key={row.key} className="hm-row">
            <span className="hm-label">{row.label}</span>
            {row.cells.map((v, c) => (
              <span
                key={c}
                className={`hm-cell ${hover?.r === r && hover.c === c ? 'hover' : ''}`}
                style={{ ['--a' as string]: v > 0 ? 0.12 + 0.88 * (v / max) : 0 }}
                onMouseEnter={() => setHover({ r, c })}
              />
            ))}
          </div>
        ))}
      </div>
      <p className="hm-caption" aria-live="polite">
        {hover ? `${props.describe(hover.r, hover.c)}: ${props.format(props.rows[hover.r].cells[hover.c])}` : 'Hover a cell for details. Darker = more planned time.'}
      </p>
    </div>
  );
}

export function StatTile(props: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'ok' | 'warn' | 'bad' }) {
  return (
    <div className={`stat-tile ${props.tone ? `t-${props.tone}` : ''}`}>
      <span className="st-label">{props.label}</span>
      <span className="st-value">{props.value}</span>
      {props.sub && <span className="st-sub">{props.sub}</span>}
    </div>
  );
}
