/**
 * Human-readable, human-editable metadata stored in the event description.
 *
 * Example (task):
 *
 *   My notes...
 *
 *   --- Planner ---
 *   Type: task
 *   Duration: 1h 30m
 *   Soft deadline: 2026-12-05 17:00
 *   Hard deadline: none
 *   ...
 *   ---------------
 *   (help text)
 *
 * The block is the source of truth: editing a value in Google Calendar changes
 * the task. A JSON snapshot in the event's private extended properties is used
 * as a fallback when the block is missing or a value cannot be read.
 */
import type { OccurrenceMeta, Repeat, RoutineMeta, Status, TaskMeta, TimeWindow } from './types';
import { dateKey, formatDateTime, formatDuration, formatHM, parseDateKey, parseDuration, parseHM, parseLocalDateTime, startOfDay, WEEKDAYS_SHORT } from './time';

const BLOCK_START = /^\s*-{2,}\s*planner\b[^\n]*$/im;
const BLOCK_END = /^\s*-{3,}\s*$/;
const END_LINE = '---------------';

export const TASK_HELP = 'Edit the values above to change how Planner schedules this task. Moving this event in Google Calendar pins it (Locked: yes).';
export const ROUTINE_HELP = 'This is the main entry of a routine. Edit the values above to change all future sessions.';

// ---------------------------------------------------------------- HTML -> text

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

export function looksLikeHtml(s: string): boolean {
  return /<\/?(br|p|div|span|b|i|u|a|ul|ol|li|strong|em|html|body)\b[^>]*>/i.test(s);
}

/** Google Calendar's web editor stores descriptions as HTML. Convert to plain text. */
export function htmlToText(s: string): string {
  if (!looksLikeHtml(s) && !/&(nbsp|amp|lt|gt|quot|apos|#\d+);/.test(s)) return s;
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|[a-z]+);/gi, (m, e: string) => {
      if (ENTITIES[e.toLowerCase()] !== undefined) return ENTITIES[e.toLowerCase()];
      if (e.startsWith('#')) return String.fromCharCode(Number(e.slice(1)));
      return m;
    })
    .replace(/ /g, ' ')
    .replace(/\r\n?/g, '\n');
}

// ---------------------------------------------------------------- block parsing

export interface ParsedDescription {
  /** Plain-text notes (text before the block). */
  notes: string;
  /** Notes exactly as stored (may be HTML). */
  notesRaw: string;
  /** Normalized key (lowercase, no spaces) -> raw value. */
  fields: Record<string, string>;
  hasBlock: boolean;
  isHtml: boolean;
}

export const normKey = (k: string) => k.toLowerCase().replace(/[^a-z]/g, '');

export function parseDescription(description: string | null | undefined): ParsedDescription {
  const raw = description ?? '';
  const isHtml = looksLikeHtml(raw);
  const text = htmlToText(raw);
  const m = BLOCK_START.exec(text);
  if (!m) {
    return { notes: text.trim(), notesRaw: raw.trim(), fields: {}, hasBlock: false, isHtml };
  }
  const notes = text.slice(0, m.index).trim();
  // Locate the block start in the raw string to keep raw (HTML) notes intact.
  const rawIdx = raw.search(/-{2,}\s*planner\b/i);
  const notesRaw = rawIdx >= 0 ? stripTrailingBreaks(raw.slice(0, rawIdx)) : notes;
  const fields: Record<string, string> = {};
  const lines = text.slice(m.index + m[0].length).split('\n');
  for (const line of lines) {
    if (BLOCK_END.test(line)) break;
    const kv = /^\s*([A-Za-z][A-Za-z \-]*?)\s*:\s*(.*?)\s*$/.exec(line);
    if (kv) fields[normKey(kv[1])] = kv[2];
  }
  return { notes, notesRaw, fields, hasBlock: true, isHtml };
}

function stripTrailingBreaks(s: string): string {
  let out = s;
  for (;;) {
    const next = out.replace(/(\s|<br\s*\/?>|&nbsp;)+$/i, '');
    if (next === out) return out;
    out = next;
  }
}

// ---------------------------------------------------------------- value parsers

export function parseBool(v: string | undefined): boolean | null {
  if (v == null) return null;
  const s = v.trim().toLowerCase();
  if (['yes', 'y', 'true', '1', 'on', 'x', '✓', '✔', 'ja', 'oui'].includes(s)) return true;
  if (['no', 'n', 'false', '0', 'off', 'none', '', '-', 'nein', 'non'].includes(s)) return false;
  return null;
}

const isNone = (v: string) => /^(none|no|-|—|n\/a|never|)$/i.test(v.trim());

/** Days list: "Mon, Thu", "weekdays", "weekends", "any". Returns null if invalid. */
export function parseDays(v: string | undefined): number[] | null {
  if (v == null) return null;
  const s = v.trim().toLowerCase();
  if (!s || ['any', 'all', 'every day', 'everyday', 'daily', 'any day'].includes(s)) return [];
  if (s === 'weekdays' || s === 'workdays') return [1, 2, 3, 4, 5];
  if (s === 'weekends' || s === 'weekend') return [0, 6];
  const out = new Set<number>();
  for (const tok of s.split(/[\s,;/&+]+|\band\b/).filter(Boolean)) {
    if (tok === 'and') continue;
    const idx = ['su', 'mo', 'tu', 'we', 'th', 'fr', 'sa'].findIndex((p) => tok.startsWith(p));
    if (idx < 0 || tok.length < 2) return null;
    out.add(idx);
  }
  return [...out].sort((a, b) => a - b);
}

export function formatDays(days: number[]): string {
  if (!days.length) return 'any';
  const order = [1, 2, 3, 4, 5, 6, 0];
  return order.filter((d) => days.includes(d)).map((d) => WEEKDAYS_SHORT[d]).join(', ');
}

export function parseTimes(v: string | undefined): number[] | null {
  if (v == null) return null;
  const s = v.trim().toLowerCase();
  if (!s || s === 'any' || s === 'flexible' || isNone(s)) return [];
  const out: number[] = [];
  for (const tok of s.split(/[,;]+|\s+and\s+/).map((t) => t.trim()).filter(Boolean)) {
    const hm = parseHM(tok);
    if (hm == null || hm >= 1440) return null;
    out.push(hm);
  }
  return out;
}

export function parseWindow(v: string | undefined): TimeWindow | null | undefined {
  // undefined = invalid, null = none
  if (v == null) return undefined;
  const s = v.trim().toLowerCase();
  if (!s || s === 'any' || isNone(s)) return null;
  const parts = s.split(/\s*(?:-|–|—|to|until)\s*/).filter(Boolean);
  if (parts.length !== 2) return undefined;
  const a = parseHM(parts[0]);
  const b = parseHM(parts[1]);
  if (a == null || b == null || b <= a) return undefined;
  return { start: a, end: b };
}

export function formatWindow(w: TimeWindow | null): string {
  return w ? `${formatHM(w.start)}-${formatHM(w.end)}` : 'any';
}

export function parseRepeat(v: string | undefined): { repeat: Repeat; intervalDays: number } | null {
  if (v == null) return null;
  const s = v.trim().toLowerCase();
  if (s === 'daily' || s === 'every day') return { repeat: 'daily', intervalDays: 1 };
  if (s === 'weekly' || s === 'every week') return { repeat: 'weekly', intervalDays: 7 };
  if (s === 'monthly' || s === 'every month') return { repeat: 'monthly', intervalDays: 30 };
  const m = /^(?:every|interval)\s*(\d+)\s*(?:days?|d)?$/.exec(s);
  if (m) {
    const n = Number(m[1]);
    if (n === 1) return { repeat: 'daily', intervalDays: 1 };
    if (n >= 2 && n <= 365) return { repeat: 'interval', intervalDays: n };
  }
  return null;
}

export function formatRepeat(r: Repeat, intervalDays: number): string {
  return r === 'interval' ? `every ${intervalDays} days` : r;
}

export function periodNoun(r: Repeat): string {
  return r === 'daily' ? 'day' : r === 'weekly' ? 'week' : r === 'monthly' ? 'month' : 'block';
}

const fmtDeadline = (d: Date | null) => (d ? formatDateTime(d) : 'none');
const fmtBool = (b: boolean) => (b ? 'yes' : 'no');
const fmtLabels = (l: string[]) => (l.length ? l.join(', ') : 'none');

export function parseLabels(v: string): string[] {
  if (isNone(v)) return [];
  const seen = new Set<string>();
  return v
    .split(/[,;]/)
    .map((x) => x.trim().replace(/^#/, ''))
    .filter((x) => {
      if (!x || seen.has(x.toLowerCase())) return false;
      seen.add(x.toLowerCase());
      return true;
    });
}

/** Clamp to a whole number 0-100; null / NaN = not rated. */
export function normalizeEnergy(v: number | null | undefined): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  return Math.max(0, Math.min(100, Math.round(v)));
}

/** "60", "60%", "60/100" -> 60; "none" -> null; undefined = invalid. */
export function parseEnergy(v: string): number | null | undefined {
  const s = v.trim().toLowerCase();
  if (isNone(s)) return null;
  const m = /^(\d{1,3})\s*(?:%|\/\s*100)?$/.exec(s);
  if (!m) return undefined;
  const n = Number(m[1]);
  return n <= 100 ? n : undefined;
}

function readEnergy(fields: Record<string, string>, fallback: number | null, warnings: string[]): number | null {
  const v = fields['energy'];
  // The line is only written when an energy is set, so a block without it means "not rated".
  if (v === undefined) return null;
  const e = parseEnergy(v);
  if (e === undefined) {
    warnings.push(`Could not read Energy "${v}" (a number 0-100 or none)`);
    return fallback;
  }
  return e;
}

// ---------------------------------------------------------------- commute margin

export interface Commute {
  before: number;
  after: number;
}

export const MAX_COMMUTE_MIN = 12 * 60;

/** Clamp to whole minutes 0-12h. */
export function normalizeCommute(v: number | null | undefined): number {
  if (v == null || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(MAX_COMMUTE_MIN, Math.round(v)));
}

function parseCommuteDuration(v: string): number | null {
  const s = v.trim();
  if (/^0+\s*(m|min|mins|minutes?|h)?$/i.test(s) || isNone(s)) return 0;
  const d = parseDuration(s);
  return d != null && d <= MAX_COMMUTE_MIN ? d : null;
}

/**
 * "30m" (both ways), "30m before, 15m after", "before 30m / after 15m", "30m, 15m" (before, after), "none".
 * Returns undefined when it cannot be read.
 */
export function parseCommute(v: string): Commute | undefined {
  const s = v.trim().toLowerCase();
  if (isNone(s) || /^0+\s*(m|min|mins|minutes?)?$/.test(s)) return { before: 0, after: 0 };
  const parts = s.split(/\s*(?:[,;/&|+]|\band\b)\s*/).filter(Boolean);
  if (!parts.length || parts.length > 2) return undefined;
  const out: Partial<Commute> = {};
  const plain: number[] = [];
  for (const part of parts) {
    const dir = /\b(before|there|to|out|ahead)\b/.test(part) ? 'before' : /\b(after|back|return|home)\b/.test(part) ? 'after' : /\b(each way|both( ways)?)\b/.test(part) ? 'both' : null;
    const d = parseCommuteDuration(part.replace(/\b(before|there|to|out|ahead|after|back|return|home|each way|both ways|both)\b/g, '').replace(/^[\s:=-]+|[\s:=-]+$/g, ''));
    if (d == null) return undefined;
    if (dir === 'both') out.before = out.after = d;
    else if (dir) out[dir] = d;
    else plain.push(d);
  }
  if (parts.length === 1 && plain.length === 1) return { before: plain[0], after: plain[0] };
  for (const d of plain) {
    if (out.before === undefined) out.before = d;
    else if (out.after === undefined) out.after = d;
    else return undefined;
  }
  return { before: out.before ?? 0, after: out.after ?? 0 };
}

export function formatCommute(before: number, after: number): string {
  if (!before && !after) return 'none';
  return `${before ? formatDuration(before) : '0m'} before, ${after ? formatDuration(after) : '0m'} after`;
}

/** Only written when set, so existing events don't all change when the field was introduced. */
const commuteLine = (m: { commuteBeforeMin?: number; commuteAfterMin?: number }) =>
  m.commuteBeforeMin || m.commuteAfterMin ? [`Commute margin: ${formatCommute(m.commuteBeforeMin ?? 0, m.commuteAfterMin ?? 0)}`] : [];

function readCommute(fields: Fields, fallback: Commute, warnings: string[]): Commute {
  const key = ['commutemargin', 'commute', 'commutetime', 'travel', 'traveltime', 'travelmargin'].find((k) => fields[k] !== undefined);
  let out: Commute = { before: 0, after: 0 }; // the line is only written when set: no line = no commute
  if (key) {
    const c = parseCommute(fields[key]);
    if (c) out = c;
    else {
      warnings.push(`Could not read Commute margin "${fields[key]}" (e.g. 30m, or 30m before, 15m after)`);
      out = { ...fallback };
    }
  }
  // Separate lines also work: "Commute before: 30m", "Commute after: 15m".
  for (const [k, dir] of [['commutebefore', 'before'], ['commuteafter', 'after']] as const) {
    if (fields[k] === undefined) continue;
    const d = parseCommuteDuration(fields[k]);
    if (d == null) warnings.push(`Could not read Commute ${dir} "${fields[k]}" (e.g. 30m)`);
    else out[dir] = d;
  }
  return out;
}

// ---------------------------------------------------------------- time log (statistics only)

export const MAX_TIME_ADJUST_MIN = 12 * 60;
export const MAX_TIME_LOG_ENTRIES = 100;

/** Signed whole minutes, non-zero, within ±12h. */
export function normalizeTimeLog(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x): x is number => typeof x === 'number' && Number.isFinite(x))
    .map((x) => Math.max(-MAX_TIME_ADJUST_MIN, Math.min(MAX_TIME_ADJUST_MIN, Math.round(x))))
    .filter((x) => x !== 0)
    .slice(-MAX_TIME_LOG_ENTRIES);
}

export const formatAdjust = (m: number) => `${m > 0 ? '+' : '−'}${formatDuration(Math.abs(m))}`;

/** "+5m, -10m, +1h 15m" (also "+5 -5", "−10m"). none = empty. undefined = unreadable. */
export function parseTimeLog(v: string): number[] | undefined {
  const s = v.trim();
  if (isNone(s)) return [];
  const out: number[] = [];
  for (const tok of s.split(/[,;]|\s+(?=[+\-−–])/).map((t) => t.trim()).filter(Boolean)) {
    const m = /^([+\-−–])\s*(.+)$/.exec(tok);
    if (!m) return undefined;
    const d = parseDuration(m[2]);
    if (d == null || d > MAX_TIME_ADJUST_MIN) return undefined;
    out.push(m[1] === '+' ? d : -d);
  }
  return out;
}

export function timeLogTotals(log: readonly number[] | undefined): { plus: number; minus: number; net: number } {
  let plus = 0;
  let minus = 0;
  for (const x of log ?? []) {
    if (x > 0) plus += x;
    else minus -= x;
  }
  return { plus, minus, net: plus - minus };
}

/** Only written when something is logged, so existing events don't all change. */
const timeLogLine = (log: readonly number[] | undefined) => (log?.length ? [`Time log: ${log.map((x) => (x > 0 ? '+' : '-') + formatDuration(Math.abs(x))).join(', ')}`] : []);

function readTimeLog(fields: Fields, fallback: number[], warnings: string[]): number[] {
  const key = ['timelog', 'timeadjustments', 'adjustments', 'timeadjust'].find((k) => fields[k] !== undefined);
  if (!key) return [];
  const log = parseTimeLog(fields[key]);
  if (!log) {
    warnings.push(`Could not read Time log "${fields[key]}" (e.g. +10m, -5m)`);
    return [...fallback];
  }
  return normalizeTimeLog(log);
}

/** Task status: open, done, or done but needs continuing ("done (needs continuing)", "continue", ...). */
function readTaskStatus(fields: Fields, fallback: { status: Status; continued: boolean }, warnings: string[]): { status: Status; continued: boolean } {
  const v = fields['status'];
  if (v === undefined) return fallback;
  if (/contin|follow.?up|not finished|unfinished|partial/i.test(v)) return { status: 'done', continued: true };
  const status = readStatus(fields, fallback.status, warnings);
  return { status, continued: false };
}

const taskStatusText = (m: TaskMeta) => (m.status === 'done' && m.continued ? 'done (needs continuing)' : m.status);

// ---------------------------------------------------------------- reading typed meta

export interface ReadResult<T> {
  meta: T;
  warnings: string[];
}

type Fields = Record<string, string>;

function pick(fields: Fields, ...keys: string[]): string | undefined {
  for (const k of keys) if (fields[k] !== undefined) return fields[k];
  // also accept any key starting with the first key (e.g. "timesperweek")
  return undefined;
}

function readDate(fields: Fields, keys: string[], fallback: Date | null, warnings: string[], label: string, dateOnlyMinutes: number): Date | null {
  const v = pick(fields, ...keys);
  if (v === undefined) return fallback;
  if (isNone(v)) return null;
  const d = parseLocalDateTime(v, { dateOnlyMinutes });
  if (!d) {
    warnings.push(`Could not read ${label} "${v}" (use YYYY-MM-DD HH:MM)`);
    return fallback;
  }
  return d;
}

function readBool(fields: Fields, key: string, fallback: boolean, warnings: string[], label: string): boolean {
  const v = fields[key];
  if (v === undefined) return fallback;
  const b = parseBool(v);
  if (b == null) {
    warnings.push(`Could not read ${label} "${v}" (use yes/no)`);
    return fallback;
  }
  return b;
}

function readDuration(fields: Fields, fallback: number, warnings: string[]): number {
  const v = fields['duration'];
  if (v === undefined) return fallback;
  const d = parseDuration(v);
  if (d == null || d > 24 * 60) {
    warnings.push(`Could not read Duration "${v}" (e.g. 45m, 1h 30m)`);
    return fallback;
  }
  return d;
}

function readStatus(fields: Fields, fallback: Status, warnings: string[]): Status {
  const v = fields['status'];
  if (v === undefined) return fallback;
  const s = v.trim().toLowerCase();
  if (['done', 'complete', 'completed', 'finished', 'yes', '✓', '✔'].includes(s)) return 'done';
  if (['open', 'todo', 'to do', 'pending', 'scheduled', 'no', 'unscheduled', ''].includes(s) || s.startsWith('unscheduled')) return 'open';
  warnings.push(`Could not read Status "${v}" (use open/done)`);
  return fallback;
}

export function defaultTaskMeta(durationMin = 60): TaskMeta {
  return {
    type: 'task',
    durationMin,
    softDeadline: null,
    hardDeadline: null,
    notBefore: null,
    locked: false,
    urgent: false,
    important: false,
    labels: [],
    status: 'open',
    energy: null,
    commuteBeforeMin: 0,
    commuteAfterMin: 0,
    timeLog: [],
    continued: false,
  };
}

export function readTaskMeta(fields: Fields, fallback: TaskMeta): ReadResult<TaskMeta> {
  const w: string[] = [];
  const meta: TaskMeta = {
    type: 'task',
    durationMin: readDuration(fields, fallback.durationMin, w),
    softDeadline: readDate(fields, ['softdeadline', 'soft', 'due'], fallback.softDeadline, w, 'Soft deadline', 23 * 60 + 59),
    hardDeadline: readDate(fields, ['harddeadline', 'deadline', 'hard'], fallback.hardDeadline, w, 'Hard deadline', 23 * 60 + 59),
    notBefore: readDate(fields, ['notbefore', 'earliest', 'after'], fallback.notBefore, w, 'Not before', 0),
    locked: readBool(fields, 'locked', fallback.locked, w, 'Locked'),
    urgent: readBool(fields, 'urgent', fallback.urgent, w, 'Urgent'),
    important: readBool(fields, 'important', fallback.important, w, 'Important'),
    labels: fields['labels'] !== undefined ? parseLabels(fields['labels']) : fallback.labels,
    status: 'open',
    energy: readEnergy(fields, fallback.energy ?? null, w),
    commuteBeforeMin: 0,
    commuteAfterMin: 0,
    timeLog: readTimeLog(fields, fallback.timeLog ?? [], w),
    continued: false,
  };
  const st = readTaskStatus(fields, { status: fallback.status, continued: !!fallback.continued }, w);
  meta.status = st.status;
  meta.continued = st.status === 'done' && st.continued;
  const c = readCommute(fields, { before: fallback.commuteBeforeMin ?? 0, after: fallback.commuteAfterMin ?? 0 }, w);
  meta.commuteBeforeMin = c.before;
  meta.commuteAfterMin = c.after;
  if (fields['fixed'] !== undefined || fields['pinned'] !== undefined) {
    meta.locked = readBool(fields, fields['fixed'] !== undefined ? 'fixed' : 'pinned', meta.locked, w, 'Locked');
  }
  return { meta, warnings: w };
}

export function defaultRoutineMeta(from: Date, durationMin = 30): RoutineMeta {
  return {
    type: 'routine',
    durationMin,
    repeat: 'weekly',
    timesPerPeriod: 1,
    intervalDays: 7,
    days: [],
    fixedTimes: [],
    window: null,
    minRestDays: 0,
    from: startOfDay(from),
    until: null,
    urgent: false,
    important: false,
    labels: [],
    paused: false,
    energy: null,
    commuteBeforeMin: 0,
    commuteAfterMin: 0,
  };
}

export function readRoutineMeta(fields: Fields, fallback: RoutineMeta): ReadResult<RoutineMeta> {
  const w: string[] = [];
  const meta: RoutineMeta = { ...fallback, days: [...fallback.days], fixedTimes: [...fallback.fixedTimes], labels: [...fallback.labels] };
  meta.durationMin = readDuration(fields, fallback.durationMin, w);
  if (fields['repeat'] !== undefined) {
    const r = parseRepeat(fields['repeat']);
    if (r) {
      meta.repeat = r.repeat;
      meta.intervalDays = r.intervalDays;
    } else w.push(`Could not read Repeat "${fields['repeat']}" (daily, weekly, monthly or "every N days")`);
  }
  const timesKey = Object.keys(fields).find((k) => k.startsWith('timesper') || k === 'times' || k === 'sessions' || k === 'sessionsper');
  if (timesKey) {
    const n = Number(fields[timesKey].trim());
    if (Number.isInteger(n) && n >= 1 && n <= 31) meta.timesPerPeriod = n;
    else w.push(`Could not read ${timesKey} "${fields[timesKey]}" (a number 1-31)`);
  }
  if (fields['days'] !== undefined) {
    const d = parseDays(fields['days']);
    if (d) meta.days = d;
    else w.push(`Could not read Days "${fields['days']}" (e.g. Mon, Thu or any)`);
  }
  const timeKey = fields['time'] !== undefined ? 'time' : fields['fixedtime'] !== undefined ? 'fixedtime' : fields['fixedtimes'] !== undefined ? 'fixedtimes' : null;
  if (timeKey) {
    const t = parseTimes(fields[timeKey]);
    if (t) meta.fixedTimes = t;
    else w.push(`Could not read Time "${fields[timeKey]}" (e.g. 07:00 or any)`);
  }
  if (fields['window'] !== undefined) {
    const win = parseWindow(fields['window']);
    if (win !== undefined) meta.window = win;
    else w.push(`Could not read Window "${fields['window']}" (e.g. 06:30-09:00 or any)`);
  }
  const restKey = Object.keys(fields).find((k) => k.startsWith('minrest') || k === 'mindaysbetween' || k === 'restdays');
  if (restKey) {
    const v = fields[restKey].trim();
    const n = isNone(v) ? 0 : Number(v);
    if (Number.isInteger(n) && n >= 0 && n <= 30) meta.minRestDays = n;
    else w.push(`Could not read Min rest days "${v}"`);
  }
  if (fields['from'] !== undefined || fields['start'] !== undefined || fields['startdate'] !== undefined) {
    const v = (fields['from'] ?? fields['start'] ?? fields['startdate'])!;
    const d = parseDateKey(v.trim().slice(0, 10)) ?? parseLocalDateTime(v);
    if (d) meta.from = startOfDay(d);
    else w.push(`Could not read From "${v}" (use YYYY-MM-DD)`);
  }
  if (fields['until'] !== undefined || fields['end'] !== undefined || fields['enddate'] !== undefined) {
    const v = (fields['until'] ?? fields['end'] ?? fields['enddate'])!;
    if (isNone(v)) meta.until = null;
    else {
      const d = parseDateKey(v.trim().slice(0, 10)) ?? parseLocalDateTime(v);
      if (d) meta.until = startOfDay(d);
      else w.push(`Could not read Until "${v}" (use YYYY-MM-DD or none)`);
    }
  }
  meta.urgent = readBool(fields, 'urgent', meta.urgent, w, 'Urgent');
  meta.important = readBool(fields, 'important', meta.important, w, 'Important');
  meta.paused = readBool(fields, 'paused', meta.paused, w, 'Paused');
  if (fields['labels'] !== undefined) meta.labels = parseLabels(fields['labels']);
  meta.energy = readEnergy(fields, fallback.energy ?? null, w);
  const c = readCommute(fields, { before: fallback.commuteBeforeMin ?? 0, after: fallback.commuteAfterMin ?? 0 }, w);
  meta.commuteBeforeMin = c.before;
  meta.commuteAfterMin = c.after;
  return { meta: normalizeRoutineMeta(meta), warnings: w };
}

/** Clamp inconsistent combinations. */
export function normalizeRoutineMeta(m: RoutineMeta): RoutineMeta {
  const out = { ...m };
  out.timesPerPeriod = Math.max(1, Math.min(31, Math.round(out.timesPerPeriod)));
  if (out.repeat === 'interval') out.intervalDays = Math.max(2, Math.min(365, Math.round(out.intervalDays || 2)));
  if (out.repeat === 'daily') out.intervalDays = 1;
  if (out.repeat === 'weekly') out.intervalDays = 7;
  out.days = [...new Set(out.days)].filter((d) => d >= 0 && d <= 6).sort((a, b) => a - b);
  out.fixedTimes = [...out.fixedTimes].filter((t) => t >= 0 && t < 1440);
  out.minRestDays = Math.max(0, Math.min(30, Math.round(out.minRestDays || 0)));
  out.durationMin = Math.max(5, Math.min(24 * 60, Math.round(out.durationMin)));
  out.energy = normalizeEnergy(out.energy);
  out.commuteBeforeMin = normalizeCommute(out.commuteBeforeMin);
  out.commuteAfterMin = normalizeCommute(out.commuteAfterMin);
  return out;
}

export function readOccurrenceMeta(fields: Fields, fallback: OccurrenceMeta): ReadResult<OccurrenceMeta> {
  const w: string[] = [];
  return {
    meta: {
      type: 'occurrence',
      locked: readBool(fields, 'locked', fallback.locked, w, 'Locked'),
      status: readStatus(fields, fallback.status, w),
    },
    warnings: w,
  };
}

// ---------------------------------------------------------------- writing

function joinBlock(notesRaw: string, lines: string[], help: string | null, html: boolean): string {
  const block = [...lines, END_LINE, ...(help ? [help] : [])];
  const nl = html ? '<br>' : '\n';
  const body = block.join(nl);
  return notesRaw.trim() ? `${notesRaw.trim()}${nl}${nl}${body}` : body;
}

/** Only written when set, so existing events don't all change when the field was introduced. */
const energyLine = (e: number | null | undefined) => (e == null ? [] : [`Energy: ${e}`]);

export function taskBlockLines(m: TaskMeta): string[] {
  return [
    '--- Planner ---',
    'Type: task',
    `Duration: ${formatDuration(m.durationMin)}`,
    `Soft deadline: ${fmtDeadline(m.softDeadline)}`,
    `Hard deadline: ${fmtDeadline(m.hardDeadline)}`,
    `Not before: ${fmtDeadline(m.notBefore)}`,
    `Locked: ${fmtBool(m.locked)}`,
    `Urgent: ${fmtBool(m.urgent)}`,
    `Important: ${fmtBool(m.important)}`,
    `Labels: ${fmtLabels(m.labels)}`,
    ...energyLine(m.energy),
    ...commuteLine(m),
    ...timeLogLine(m.timeLog),
    `Status: ${taskStatusText(m)}`,
  ];
}

export function serializeTask(notesRaw: string, m: TaskMeta, html = false): string {
  return joinBlock(notesRaw, taskBlockLines(m), TASK_HELP, html);
}

export function routineBlockLines(m: RoutineMeta): string[] {
  return [
    '--- Planner routine ---',
    'Type: routine',
    `Duration: ${formatDuration(m.durationMin)}`,
    `Repeat: ${formatRepeat(m.repeat, m.intervalDays)}`,
    `Times per ${periodNoun(m.repeat)}: ${m.timesPerPeriod}`,
    `Days: ${formatDays(m.days)}`,
    `Time: ${m.fixedTimes.length ? m.fixedTimes.map(formatHM).join(', ') : 'any'}`,
    `Window: ${formatWindow(m.window)}`,
    `Min rest days: ${m.minRestDays}`,
    `From: ${dateKey(m.from)}`,
    `Until: ${m.until ? dateKey(m.until) : 'none'}`,
    `Urgent: ${fmtBool(m.urgent)}`,
    `Important: ${fmtBool(m.important)}`,
    `Labels: ${fmtLabels(m.labels)}`,
    ...energyLine(m.energy),
    ...commuteLine(m),
    `Paused: ${fmtBool(m.paused)}`,
  ];
}

export function serializeRoutine(notesRaw: string, m: RoutineMeta, html = false): string {
  return joinBlock(notesRaw, routineBlockLines(m), ROUTINE_HELP, html);
}

export interface OccurrenceContext {
  routineTitle: string;
  periodLabel: string;
  index: number;
  timesPerPeriod: number;
  masterDate: Date;
}

export function occurrenceBlockLines(m: OccurrenceMeta, ctx: OccurrenceContext): string[] {
  return [
    '--- Planner session ---',
    'Type: session',
    `Routine: ${ctx.routineTitle}`,
    `Session: ${ctx.index + 1} of ${ctx.timesPerPeriod} (${ctx.periodLabel})`,
    `Locked: ${fmtBool(m.locked)}`,
    `Status: ${m.status}`,
  ];
}

export function serializeOccurrence(notesRaw: string, m: OccurrenceMeta, ctx: OccurrenceContext, html = false): string {
  const help = `Part of the routine "${ctx.routineTitle}". Change the routine on its main entry (all-day event on ${dateKey(ctx.masterDate)}).`;
  return joinBlock(notesRaw, occurrenceBlockLines(m, ctx), help, html);
}

// ---------------------------------------------------------------- JSON snapshot (private extended property)

const DATE_KEYS = ['softDeadline', 'hardDeadline', 'notBefore', 'from', 'until'];

export function metaToJson(meta: TaskMeta | RoutineMeta | OccurrenceMeta): string {
  return JSON.stringify(meta, (k, v) => {
    if (DATE_KEYS.includes(k) && typeof v === 'string') return v; // already ISO via Date#toJSON
    if (k === 'energy' && v == null) return undefined; // not rated: keep snapshots identical to older versions
    if ((k === 'commuteBeforeMin' || k === 'commuteAfterMin') && !v) return undefined; // same for "no commute"
    if (k === 'timeLog' && Array.isArray(v) && !v.length) return undefined;
    if (k === 'continued' && !v) return undefined;
    return v;
  });
}

export function metaFromJson<T extends TaskMeta | RoutineMeta | OccurrenceMeta>(json: string | undefined, type: T['type']): T | null {
  if (!json) return null;
  try {
    const o = JSON.parse(json);
    if (!o || o.type !== type) return null;
    if (type !== 'occurrence') {
      o.energy = normalizeEnergy(o.energy);
      o.commuteBeforeMin = normalizeCommute(o.commuteBeforeMin);
      o.commuteAfterMin = normalizeCommute(o.commuteAfterMin);
    }
    if (type === 'task') {
      o.timeLog = normalizeTimeLog(o.timeLog);
      o.continued = o.status === 'done' && o.continued === true;
    }
    for (const k of DATE_KEYS) {
      if (k in o) o[k] = o[k] ? new Date(o[k]) : null;
      if (o[k] instanceof Date && Number.isNaN(o[k].getTime())) o[k] = null;
    }
    return o as T;
  } catch {
    return null;
  }
}

/** Snapshot only if it fits Google's 1024-char limit for a property value. */
export function snapshot(meta: TaskMeta | RoutineMeta | OccurrenceMeta): string | undefined {
  const s = metaToJson(meta);
  return s.length <= 1024 ? s : undefined;
}

export function metaEquals(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Strip our title prefixes ("✓ ", "⚠ ", "🔁 ") from an event summary. */
export function cleanTitle(summary: string | undefined): string {
  let s = (summary ?? '').trim();
  for (;;) {
    const next = s.replace(/^(✓|✔|⚠️?|🔁)\s*/u, '');
    if (next === s) break;
    s = next;
  }
  return s || '(untitled)';
}

/** The task fields that affect where it is scheduled (title/notes/status/locked are not included). */
export function taskSchedulingKey(m: TaskMeta): string {
  const t = (d: Date | null) => (d ? Math.floor(d.getTime() / 60000) : null);
  const key: unknown[] = [m.durationMin, t(m.softDeadline), t(m.hardDeadline), t(m.notBefore), m.urgent, m.important, m.labels.map((l) => l.toLowerCase()).sort()];
  // Only appended when set, so keys of tasks without commute stay as before.
  if (m.commuteBeforeMin || m.commuteAfterMin) key.push(m.commuteBeforeMin ?? 0, m.commuteAfterMin ?? 0);
  return JSON.stringify(key);
}

/** Routine fields that affect its sessions (everything except "paused", which is handled separately). */
export function routineSchedulingKey(m: RoutineMeta): string {
  const o: Record<string, unknown> = { ...m, paused: false, energy: undefined, labels: m.labels.map((l) => l.toLowerCase()).sort() };
  o.commuteBeforeMin = m.commuteBeforeMin ?? 0;
  o.commuteAfterMin = m.commuteAfterMin ?? 0;
  // Key order independent (snapshots read from older events list fields in another order).
  return JSON.stringify(Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}
