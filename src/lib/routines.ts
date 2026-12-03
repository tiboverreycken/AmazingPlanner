/**
 * Routine expansion: turns a routine rule ("2x per week, Mon/Wed/Fri, 07:00-09:00")
 * into concrete session demands for every period inside the planning horizon.
 *
 * Every session gets a deterministic Google event id derived from
 * (series, generation, period, index). That lets us
 *  - update the same event on every re-plan instead of duplicating it,
 *  - recognise sessions the user deleted in Google Calendar (they come back as
 *    "cancelled" with the same id) and not recreate them.
 * Structural changes to a routine bump its generation, which yields fresh ids.
 */
import type { RoutineMeta, TimeWindow } from './types';
import { addDays, addMonths, dateKey, dayNumber, fromDayNumber, startOfDay, startOfMonth, startOfWeek } from './time';

const B32 = '0123456789abcdefghijklmnopqrstuv';

export function base32hexEncode(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(buffer << (5 - bits)) & 31];
  return out;
}

export function base32hexDecode(input: string): string | null {
  let buffer = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const ch of input) {
    const v = B32.indexOf(ch);
    if (v < 0) return null;
    buffer = (buffer << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bytes.push((buffer >>> (bits - 8)) & 255);
      bits -= 8;
    }
    buffer &= (1 << bits) - 1;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

/** Random id valid as a Google Calendar event id (base32hex, 5-1024 chars). */
export function randomId(len = 20): string {
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => B32[b & 31]).join('');
}

export function isValidEventId(id: string): boolean {
  return /^[0-9a-v]{5,1024}$/.test(id);
}

export interface OccurrenceKey {
  seriesId: string;
  gen: number;
  periodKey: string;
  index: number;
}

export function occurrenceId(k: OccurrenceKey): string {
  return base32hexEncode(`o|${k.seriesId}|${k.gen}|${k.periodKey}|${k.index}`);
}

export function parseOccurrenceId(id: string): OccurrenceKey | null {
  const s = base32hexDecode(id);
  if (!s) return null;
  const m = /^o\|([0-9a-v]+)\|(\d+)\|([A-Z]\d+)\|(\d+)$/.exec(s);
  if (!m) return null;
  return { seriesId: m[1], gen: Number(m[2]), periodKey: m[3], index: Number(m[4]) };
}

export interface Demand extends OccurrenceKey {
  id: string;
  periodLabel: string;
  periodStart: Date;
  periodEnd: Date; // exclusive
  /** Period ∩ [from, until] */
  domainStart: Date;
  domainEnd: Date; // exclusive
  fixedDay: Date | null;
  allowedDays: number[];
  fixedTime: number | null;
  window: TimeWindow | null;
  /** Fully determined (day and time) -> created as a locked event. */
  locked: boolean;
  durationMin: number;
}

interface Period {
  key: string;
  label: string;
  start: Date;
  end: Date;
}

const compact = (d: Date) => dateKey(d).replace(/-/g, '');

function* periods(meta: RoutineMeta, from: Date, to: Date, weekStartsOn: number): Generator<Period> {
  const first = startOfDay(from < meta.from ? meta.from : from);
  switch (meta.repeat) {
    case 'daily': {
      for (let d = first; d < to; d = addDays(d, 1)) {
        yield { key: `D${compact(d)}`, label: dateKey(d), start: d, end: addDays(d, 1) };
      }
      return;
    }
    case 'weekly': {
      for (let w = startOfWeek(first, weekStartsOn); w < to; w = addDays(w, 7)) {
        yield { key: `W${compact(w)}`, label: `week of ${dateKey(w)}`, start: w, end: addDays(w, 7) };
      }
      return;
    }
    case 'monthly': {
      for (let m = startOfMonth(first); m < to; m = addMonths(m, 1)) {
        yield { key: `M${compact(m).slice(0, 6)}`, label: dateKey(m).slice(0, 7), start: m, end: addMonths(m, 1) };
      }
      return;
    }
    case 'interval': {
      const n = Math.max(2, meta.intervalDays);
      const base = dayNumber(meta.from);
      const k0 = Math.max(0, Math.floor((dayNumber(first) - base) / n));
      for (let k = k0; ; k++) {
        const s = fromDayNumber(base + k * n);
        if (s >= to) return;
        const e = fromDayNumber(base + (k + 1) * n);
        yield { key: `I${compact(s)}`, label: `${dateKey(s)} – ${dateKey(addDays(e, -1))}`, start: s, end: e };
      }
    }
  }
}

/** Order weekdays starting at weekStartsOn (so Mon, Wed with Monday weeks). */
export function orderDays(days: number[], weekStartsOn: number): number[] {
  return [...days].sort((a, b) => ((a - weekStartsOn + 7) % 7) - ((b - weekStartsOn + 7) % 7));
}

export interface ExpandOptions {
  seriesId: string;
  gen: number;
  /** Generate from this instant (periods fully in the past are skipped). */
  now: Date;
  /** Generate periods starting before this date. */
  horizonEnd: Date;
  weekStartsOn: number;
}

export function expandRoutine(meta: RoutineMeta, o: ExpandOptions): Demand[] {
  if (meta.paused) return [];
  const out: Demand[] = [];
  const today = startOfDay(o.now);
  const untilEnd = meta.until ? addDays(startOfDay(meta.until), 1) : null;
  const fixedDays = meta.repeat === 'weekly' && meta.days.length > 0 && meta.days.length === meta.timesPerPeriod;
  const weekOrder = orderDays(meta.days, o.weekStartsOn);

  for (const p of periods(meta, o.now, o.horizonEnd, o.weekStartsOn)) {
    const domainStart = p.start < meta.from ? startOfDay(meta.from) : p.start;
    const domainEnd = untilEnd && untilEnd < p.end ? untilEnd : p.end;
    if (domainEnd <= domainStart) continue;
    if (domainEnd <= o.now) continue; // fully in the past
    if (meta.repeat === 'daily' && meta.days.length && !meta.days.includes(p.start.getDay())) continue;

    for (let i = 0; i < meta.timesPerPeriod; i++) {
      let fixedDay: Date | null = null;
      if (meta.repeat === 'daily') fixedDay = p.start;
      else if (fixedDays) {
        const offset = (weekOrder[i] - o.weekStartsOn + 7) % 7;
        fixedDay = addDays(p.start, offset);
      }
      if (fixedDay && (fixedDay < domainStart || fixedDay >= domainEnd || fixedDay < today)) continue;

      let fixedTime: number | null = null;
      if (meta.fixedTimes.length) {
        if (meta.repeat === 'daily') fixedTime = meta.fixedTimes[i] ?? null;
        else fixedTime = meta.fixedTimes[i % meta.fixedTimes.length];
      }

      const key: OccurrenceKey = { seriesId: o.seriesId, gen: o.gen, periodKey: p.key, index: i };
      out.push({
        ...key,
        id: occurrenceId(key),
        periodLabel: p.label,
        periodStart: p.start,
        periodEnd: p.end,
        domainStart,
        domainEnd,
        fixedDay,
        allowedDays: fixedDay ? [] : meta.days,
        fixedTime,
        window: meta.window,
        locked: fixedDay != null && fixedTime != null,
        durationMin: meta.durationMin,
      });
    }
  }
  return out;
}

/** Fields whose change regenerates all future sessions (new generation). */
export function isStructuralChange(a: RoutineMeta, b: RoutineMeta): boolean {
  const pickS = (m: RoutineMeta) =>
    JSON.stringify([m.repeat, m.timesPerPeriod, m.intervalDays, m.days, m.fixedTimes, dateKey(m.from), m.until ? dateKey(m.until) : null, m.paused]);
  return pickS(a) !== pickS(b);
}

/** One-line human description, e.g. "2× per week · Mon, Wed, Fri · 07:00-09:00 · ≥1 rest day". */
export function describeRoutine(m: RoutineMeta): string {
  const per = m.repeat === 'interval' ? `every ${m.intervalDays} days` : `per ${m.repeat === 'daily' ? 'day' : m.repeat === 'weekly' ? 'week' : 'month'}`;
  const parts = [`${m.timesPerPeriod}× ${per}`];
  if (m.days.length) parts.push(m.days.length === 5 && !m.days.includes(0) && !m.days.includes(6) ? 'weekdays' : orderDays(m.days, 1).map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', '));
  if (m.fixedTimes.length) parts.push('at ' + m.fixedTimes.map((t) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`).join(', '));
  else if (m.window) parts.push(`${String(Math.floor(m.window.start / 60)).padStart(2, '0')}:${String(m.window.start % 60).padStart(2, '0')}–${String(Math.floor(m.window.end / 60)).padStart(2, '0')}:${String(m.window.end % 60).padStart(2, '0')}`);
  if (m.minRestDays > 0 && m.repeat !== 'daily') parts.push(`≥${m.minRestDays} rest day${m.minRestDays > 1 ? 's' : ''}`);
  if (m.commuteBeforeMin || m.commuteAfterMin) {
    const b = m.commuteBeforeMin ?? 0;
    const a = m.commuteAfterMin ?? 0;
    parts.push(b === a ? `🚗 ${b}m each way` : `🚗 ${b}m before, ${a}m after`);
  }
  if (m.paused) parts.push('paused');
  return parts.join(' · ');
}
