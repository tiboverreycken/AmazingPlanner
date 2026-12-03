import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { EVENT_COLORS, findLabel } from '../lib/settings';
import { atMinutes, formatDuration, formatHM, minutesOfDay, parseDateKey, parseDuration, parseTime24, startOfDay, toInputDate, WEEKDAYS_SHORT } from '../lib/time';
import { QUADRANTS, quadrantOf } from '../lib/priority';
import type { Settings } from '../lib/types';

export const DEFAULT_COLOR = '#4f6bed';

export function colorHex(colorId: string | undefined): string {
  return (colorId && EVENT_COLORS[colorId]?.hex) || DEFAULT_COLOR;
}

export function labelColor(settings: Settings, labels: string[]): string {
  for (const l of labels) {
    const found = findLabel(settings, l);
    if (found) return colorHex(found.colorId);
  }
  return DEFAULT_COLOR;
}

export function Modal(props: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    window.addEventListener('keydown', onKey);
    ref.current?.querySelector<HTMLElement>('input, textarea, select, button')?.focus();
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={`modal ${props.wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={props.title} ref={ref}>
        <header className="modal-head">
          <h2>{props.title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={props.onClose}>
            ✕
          </button>
        </header>
        <div className="modal-body">{props.children}</div>
        {props.footer && <footer className="modal-foot">{props.footer}</footer>}
      </div>
    </div>
  );
}

export function Field(props: { label: string; hint?: ReactNode; children: (id: string) => ReactNode; className?: string }) {
  const id = useId();
  return (
    <div className={`field ${props.className ?? ''}`}>
      <label htmlFor={id}>{props.label}</label>
      {props.children(id)}
      {props.hint && <div className="hint">{props.hint}</div>}
    </div>
  );
}

export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; tone?: string; title?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      title={props.title}
      className={`toggle ${props.checked ? 'on' : ''} ${props.tone ?? ''}`}
      onClick={() => props.onChange(!props.checked)}
    >
      <span className="toggle-dot" />
      {props.label}
    </button>
  );
}

const PRESETS = [15, 30, 45, 60, 90, 120];

export function DurationInput(props: { id?: string; value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(formatDuration(props.value));
  const [bad, setBad] = useState(false);
  const committed = useRef(props.value);
  useEffect(() => {
    if (props.value === committed.current) return;
    committed.current = props.value;
    setText(formatDuration(props.value));
    setBad(false);
  }, [props.value]);
  return (
    <div className="duration">
      <input
        id={props.id}
        className={bad ? 'invalid' : ''}
        value={text}
        aria-invalid={bad}
        onChange={(e) => {
          setText(e.target.value);
          const d = parseDuration(e.target.value);
          setBad(d == null || d > 24 * 60);
          if (d != null && d <= 24 * 60) {
            committed.current = d;
            props.onChange(d);
          }
        }}
        onBlur={() => !bad && setText(formatDuration(props.value))}
        placeholder="e.g. 45m, 1h 30m"
      />
      <div className="chips">
        {PRESETS.map((p) => (
          <button type="button" key={p} className={`chip ${props.value === p ? 'active' : ''}`} onClick={() => props.onChange(p)}>
            {formatDuration(p)}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * 24-hour time field (HH:MM). Native <input type="time"> follows the OS locale and shows AM/PM
 * in many setups, so this is a plain text field that only accepts 24-hour times.
 * Arrow up/down change the time by `step` minutes.
 */
export function TimeInput(props: {
  id?: string;
  value: number | null;
  onChange: (v: number | null) => void;
  'aria-label'?: string;
  disabled?: boolean;
  /** Allow 24:00 (end of day). */
  allowEndOfDay?: boolean;
  /** Empty = null allowed. */
  optional?: boolean;
  step?: number;
}) {
  const show = (v: number | null) => (v == null ? '' : formatHM(v));
  const [text, setText] = useState(show(props.value));
  const [bad, setBad] = useState(false);
  /** Last value this field reported: only reformat the text when the value changes from outside (not while typing). */
  const committed = useRef<number | null>(props.value);
  useEffect(() => {
    if (props.value === committed.current) return;
    committed.current = props.value;
    setText(show(props.value));
    setBad(false);
  }, [props.value]);
  const max = props.allowEndOfDay ? 1440 : 1439;
  const commit = (t: string) => {
    setText(t);
    if (!t.trim()) {
      setBad(!props.optional);
      if (props.optional) {
        committed.current = null;
        props.onChange(null);
      }
      return;
    }
    const v = parseTime24(t);
    const ok = v != null && v <= max;
    setBad(!ok);
    if (ok) {
      committed.current = v;
      props.onChange(v);
    }
  };
  return (
    <input
      id={props.id}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      className={`time-input ${bad ? 'invalid' : ''}`}
      placeholder="HH:MM"
      maxLength={5}
      aria-label={props['aria-label']}
      aria-invalid={bad}
      title="24-hour time, e.g. 08:30 or 17:45"
      disabled={props.disabled}
      value={text}
      onChange={(e) => commit(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        const step = props.step ?? 15;
        const cur = props.value ?? 9 * 60;
        const next = e.key === 'ArrowUp' ? Math.floor(cur / step) * step + step : Math.ceil(cur / step) * step - step;
        const v = Math.max(0, Math.min(max, next));
        setText(formatHM(v));
        setBad(false);
        committed.current = v;
        props.onChange(v);
      }}
      onBlur={() => {
        if (!bad) setText(show(props.value));
      }}
    />
  );
}

/** Date + 24-hour time. `label` names the time part for screen readers ("<label> time"). */
export function DateTimeInput(props: { id?: string; value: Date | null; onChange: (v: Date | null) => void; clearable?: boolean; label?: string; defaultMinutes?: number }) {
  const v = props.value;
  const time = v ? minutesOfDay(v) : null;
  return (
    <div className="dt">
      <input
        id={props.id}
        type="date"
        value={toInputDate(v)}
        onChange={(e) => {
          const day = parseDateKey(e.target.value);
          if (!e.target.value) return props.onChange(null);
          if (day) props.onChange(atMinutes(day, time ?? props.defaultMinutes ?? 9 * 60));
        }}
      />
      <TimeInput
        aria-label={`${props.label ?? 'Date'} time`}
        value={time}
        optional
        onChange={(m) => {
          if (m == null) return;
          props.onChange(atMinutes(v ? startOfDay(v) : startOfDay(new Date()), m));
        }}
      />
      {props.clearable !== false && v && (
        <button type="button" className="link-btn" onClick={() => props.onChange(null)}>
          clear
        </button>
      )}
    </div>
  );
}

const COMMUTE_PRESETS = [0, 10, 15, 20, 30, 45, 60];

/** One commute duration: "" / "0" / "none" = no commute. */
function CommuteDuration(props: { value: number; onChange: (v: number) => void; label: string }) {
  const fmt = (v: number) => (v ? formatDuration(v) : '');
  const [text, setText] = useState(fmt(props.value));
  const [bad, setBad] = useState(false);
  const committed = useRef(props.value);
  useEffect(() => {
    if (props.value === committed.current) return;
    committed.current = props.value;
    setText(fmt(props.value));
    setBad(false);
  }, [props.value]);
  return (
    <label className="inline commute-dur">
      {props.label}
      <input
        className={bad ? 'invalid' : ''}
        value={text}
        aria-invalid={bad}
        aria-label={`Commute ${props.label}`}
        placeholder="none"
        onChange={(e) => {
          setText(e.target.value);
          const raw = e.target.value.trim().toLowerCase();
          const d = !raw || raw === 'none' || /^0+\s*m?$/.test(raw) ? 0 : parseDuration(raw);
          const ok = d != null && d <= 12 * 60;
          setBad(!ok);
          if (ok) {
            committed.current = d!;
            props.onChange(d!);
          }
        }}
        onBlur={() => !bad && setText(fmt(props.value))}
      />
    </label>
  );
}

/** Commute margin: travel time reserved before and after an item (planner only, not in Google Calendar). */
export function CommuteInput(props: { before: number; after: number; onChange: (before: number, after: number) => void }) {
  const [linked, setLinked] = useState(props.before === props.after);
  const set = (before: number, after: number) => props.onChange(before, after);
  return (
    <div className="commute-input">
      <div className="row center wrap">
        <CommuteDuration label="before" value={props.before} onChange={(v) => set(v, linked ? v : props.after)} />
        <button
          type="button"
          className={`link-toggle ${linked ? 'on' : ''}`}
          aria-pressed={linked}
          title={linked ? 'Same time there and back – click to set them separately' : 'Use the same time there and back'}
          onClick={() => {
            if (!linked) set(props.before, props.before);
            setLinked(!linked);
          }}
        >
          {linked ? '⇄ same both ways' : '⇄ separate'}
        </button>
        <CommuteDuration label="after" value={props.after} onChange={(v) => set(linked ? v : props.before, v)} />
      </div>
      <div className="chips">
        {COMMUTE_PRESETS.map((p) => (
          <button
            type="button"
            key={p}
            className={`chip ${props.before === p && props.after === p ? 'active' : ''}`}
            onClick={() => {
              setLinked(true);
              set(p, p);
            }}
          >
            {p ? `${formatDuration(p)} each way` : 'none'}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Energy 0-100 (optional): slider + number, with "not rated" state. */
export function EnergyInput(props: { id?: string; value: number | null; onChange: (v: number | null) => void }) {
  const v = props.value;
  return (
    <div className="energy-input">
      {v == null ? (
        <button type="button" className="btn small" onClick={() => props.onChange(50)}>
          ⚡ Rate energy
        </button>
      ) : (
        <>
          <input
            id={props.id}
            type="range"
            min={0}
            max={100}
            step={5}
            value={v}
            aria-label="Energy needed"
            aria-valuetext={`${v} of 100`}
            onChange={(e) => props.onChange(Number(e.target.value))}
          />
          <NumberInput min={0} max={100} value={v} onChange={props.onChange} aria-label="Energy needed (0-100)" />
          <span className="energy-word">{energyWord(v)}</span>
          <button type="button" className="link-btn" onClick={() => props.onChange(null)}>
            clear
          </button>
        </>
      )}
    </div>
  );
}

export function energyWord(v: number): string {
  return v < 20 ? 'very light' : v < 40 ? 'light' : v < 60 ? 'moderate' : v < 80 ? 'demanding' : 'exhausting';
}

export function CommuteTag({ before, after }: { before?: number; after?: number }) {
  const b = before ?? 0;
  const a = after ?? 0;
  if (!b && !a) return null;
  const text = b === a ? `${formatDuration(b)} each way` : `${b ? formatDuration(b) : '0m'} / ${a ? formatDuration(a) : '0m'}`;
  return (
    <span className="tag commute-tag" title={`Commute margin: ${b ? formatDuration(b) : 'none'} before, ${a ? formatDuration(a) : 'none'} after – kept free by Planner, not in the Google Calendar event`}>
      🚗 {text}
    </span>
  );
}

export function EnergyTag({ value }: { value: number | null | undefined }) {
  if (value == null) return null;
  return (
    <span className="tag energy-tag" title={`Energy needed: ${value}/100 (${energyWord(value)})`}>
      ⚡ {value}
    </span>
  );
}

export function LabelChips({ labels, settings }: { labels: string[]; settings: Settings }) {
  if (!labels.length) return null;
  return (
    <span className="label-chips">
      {labels.map((l) => {
        const found = findLabel(settings, l);
        return (
          <span key={l} className="label-chip" style={{ ['--c' as string]: found ? colorHex(found.colorId) : '#9aa0a6' }}>
            {found?.name ?? l}
          </span>
        );
      })}
    </span>
  );
}

export function LabelPicker(props: { settings: Settings; value: string[]; onChange: (v: string[]) => void; onCreate?: (name: string) => void }) {
  const [adding, setAdding] = useState('');
  const has = (n: string) => props.value.some((v) => v.toLowerCase() === n.toLowerCase());
  const unknown = props.value.filter((v) => !findLabel(props.settings, v));
  return (
    <div className="label-picker">
      {props.settings.labels.map((l) => (
        <button
          type="button"
          key={l.id}
          className={`label-chip selectable ${has(l.name) ? 'selected' : ''}`}
          style={{ ['--c' as string]: colorHex(l.colorId) }}
          aria-pressed={has(l.name)}
          onClick={() => props.onChange(has(l.name) ? props.value.filter((v) => v.toLowerCase() !== l.name.toLowerCase()) : [...props.value, l.name])}
        >
          {l.name}
        </button>
      ))}
      {unknown.map((u) => (
        <button type="button" key={u} className="label-chip selectable selected" style={{ ['--c' as string]: '#9aa0a6' }} onClick={() => props.onChange(props.value.filter((v) => v !== u))}>
          {u} ✕
        </button>
      ))}
      {props.onCreate && (
        <span className="label-add">
          <input
            value={adding}
            onChange={(e) => setAdding(e.target.value)}
            placeholder="+ new label"
            aria-label="New label name"
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              // Not a nested <form>: its submit would bubble to the editor's form and save the whole task.
              e.preventDefault();
              e.stopPropagation();
              const n = adding.trim();
              if (!n) return;
              props.onCreate!(n);
              if (!has(n)) props.onChange([...props.value, n]);
              setAdding('');
            }}
          />
        </span>
      )}
    </div>
  );
}

export function QuadrantBadge({ urgent, important }: { urgent: boolean; important: boolean }) {
  const q = QUADRANTS.find((x) => x.id === quadrantOf(urgent, important))!;
  return (
    <span className={`quadrant-badge q-${q.id}`} title={`${q.subtitle} – priority ${q.rank + 1}`}>
      {q.title}
    </span>
  );
}

export function WeekdayPicker(props: { value: number[]; onChange: (v: number[]) => void; weekStartsOn: number }) {
  const order = [0, 1, 2, 3, 4, 5, 6].map((i) => (i + props.weekStartsOn) % 7);
  return (
    <div className="weekday-picker" role="group" aria-label="Days">
      {order.map((d) => {
        const on = props.value.includes(d);
        return (
          <button
            type="button"
            key={d}
            aria-pressed={on}
            className={`chip ${on ? 'active' : ''}`}
            onClick={() => props.onChange(on ? props.value.filter((x) => x !== d) : [...props.value, d].sort((a, b) => a - b))}
          >
            {WEEKDAYS_SHORT[d]}
          </button>
        );
      })}
    </div>
  );
}

export function Segmented<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; ariaLabel: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={props.ariaLabel}>
      {props.options.map((o) => (
        <button type="button" role="radio" aria-checked={props.value === o.value} key={o.value} className={props.value === o.value ? 'active' : ''} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Number field that can be cleared and retyped; only commits valid values. */
export function NumberInput(props: { id?: string; value: number; min: number; max: number; onChange: (v: number) => void; 'aria-label'?: string }) {
  const [text, setText] = useState(String(props.value));
  useEffect(() => setText(String(props.value)), [props.value]);
  const valid = (t: string) => /^\d+$/.test(t.trim()) && Number(t) >= props.min && Number(t) <= props.max;
  return (
    <input
      id={props.id}
      type="number"
      inputMode="numeric"
      min={props.min}
      max={props.max}
      aria-label={props['aria-label']}
      className={valid(text) ? '' : 'invalid'}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        if (valid(e.target.value)) props.onChange(Number(e.target.value));
      }}
      onBlur={() => setText(String(props.value))}
    />
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
