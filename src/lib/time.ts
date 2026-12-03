/**
 * Time helpers. Everything works in the browser's local timezone and is
 * DST-safe: we never add 24h to get "tomorrow", we rebuild dates from their
 * calendar components instead.
 */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const pad = (n: number) => String(n).padStart(2, '0');

/** "8:30" -> 510. Accepts "830"? no. Accepts H, HH, H:MM, HH:MM, 7am, 7:30pm, 24:00. */
export function parseHM(input: string | null | undefined): number | null {
  if (input == null) return null;
  const s = String(input).trim().toLowerCase().replace(/\s+/g, '').replace('.', ':').replace('h', ':');
  const m = /^(\d{1,2})(?::(\d{2})?)?(am|pm)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const ampm = m[3];
  if (min > 59) return null;
  if (ampm) {
    if (h < 1 || h > 12) return null;
    if (ampm === 'am') h = h === 12 ? 0 : h;
    else h = h === 12 ? 12 : h + 12;
  }
  if (h > 24 || (h === 24 && min > 0)) return null;
  return h * 60 + min;
}

/**
 * Parse a 24-hour clock time typed by hand: "9", "09", "930", "0930", "9:30", "09.30", "9h30", "24:00".
 * (Also accepts 7pm etc. via parseHM, but the app always shows 24-hour times.)
 */
export function parseTime24(input: string | null | undefined): number | null {
  if (input == null) return null;
  const s = String(input).trim();
  const digits = /^(\d{1,2})(\d{2})$/.exec(s);
  if (digits) return parseHM(`${digits[1]}:${digits[2]}`);
  return parseHM(s);
}

export function formatHM(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${pad(h)}:${pad(m)}`;
}

/** Local midnight of the given instant. */
export function startOfDay(d: Date | number): Date {
  const x = new Date(d);
  return new Date(x.getFullYear(), x.getMonth(), x.getDate());
}

export function addDays(d: Date | number, n: number): Date {
  const x = new Date(d);
  return new Date(x.getFullYear(), x.getMonth(), x.getDate() + n, x.getHours(), x.getMinutes(), x.getSeconds(), x.getMilliseconds());
}

/** Local date at `minutes` after its midnight (DST-safe: 08:30 is always 08:30 wall-clock). */
export function atMinutes(day: Date | number, minutes: number): Date {
  const x = new Date(day);
  return new Date(x.getFullYear(), x.getMonth(), x.getDate(), 0, minutes);
}

/** Integer day number of the local calendar date (consecutive across DST). */
export function dayNumber(d: Date | number): number {
  const x = new Date(d);
  return Math.round(Date.UTC(x.getFullYear(), x.getMonth(), x.getDate()) / DAY);
}

/** Local midnight for a day number. */
export function fromDayNumber(n: number): Date {
  const u = new Date(n * DAY);
  return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate());
}

export function minutesOfDay(d: Date | number): number {
  const x = new Date(d);
  return x.getHours() * 60 + x.getMinutes();
}

export function ceilTo(ms: number, stepMinutes: number): number {
  const step = stepMinutes * MINUTE;
  // Align to the local wall clock (works for every zone whose offset is a multiple of 15 min).
  const offset = new Date(ms).getTimezoneOffset() * MINUTE;
  return Math.ceil((ms - offset) / step) * step + offset;
}

export function floorTo(ms: number, stepMinutes: number): number {
  const step = stepMinutes * MINUTE;
  const offset = new Date(ms).getTimezoneOffset() * MINUTE;
  return Math.floor((ms - offset) / step) * step + offset;
}

/** YYYY-MM-DD for the local date. */
export function dateKey(d: Date | number): string {
  const x = new Date(d);
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

/** YYYY-MM-DD HH:MM (local) */
export function formatDateTime(d: Date | number): string {
  const x = new Date(d);
  return `${dateKey(x)} ${pad(x.getHours())}:${pad(x.getMinutes())}`;
}

/** Value for <input type="datetime-local"> */
export function toInputDateTime(d: Date | number | null | undefined): string {
  if (d == null) return '';
  const x = new Date(d);
  return `${dateKey(x)}T${pad(x.getHours())}:${pad(x.getMinutes())}`;
}

export function toInputDate(d: Date | number | null | undefined): string {
  if (d == null) return '';
  return dateKey(d);
}

/** Parse "YYYY-MM-DD" as local midnight. */
export function parseDateKey(s: string): Date | null {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const out = new Date(y, mo, d);
  if (out.getFullYear() !== y || out.getMonth() !== mo || out.getDate() !== d) return null;
  return out;
}

export interface ParseDateOptions {
  /** Minutes after midnight used when only a date is given. Default 0. */
  dateOnlyMinutes?: number;
  now?: Date;
}

/**
 * Parse a human-entered local date/time:
 * "2026-12-05 17:00", "2026-12-05T17:00", "2026-12-05", "today", "tomorrow 9:00",
 * "today 17:00". Returns null for empty / unparseable values.
 */
export function parseLocalDateTime(input: string | null | undefined, opts: ParseDateOptions = {}): Date | null {
  if (input == null) return null;
  const s = String(input).trim();
  if (!s) return null;
  const dateOnly = opts.dateOnlyMinutes ?? 0;
  const rel = /^(today|tomorrow)(?:[ T@]+(.+))?$/i.exec(s);
  if (rel) {
    const base = startOfDay(opts.now ?? new Date());
    const day = rel[1].toLowerCase() === 'tomorrow' ? addDays(base, 1) : base;
    if (!rel[2]) return atMinutes(day, dateOnly);
    const hm = parseHM(rel[2]);
    return hm == null ? null : atMinutes(day, hm);
  }
  const m = /^(\d{4}-\d{1,2}-\d{1,2})(?:[ T]+(.+?))?(?::\d{2}(?:\.\d+)?)?$/.exec(s);
  if (!m) return null;
  const day = parseDateKey(m[1]);
  if (!day) return null;
  if (!m[2]) return atMinutes(day, dateOnly);
  const hm = parseHM(m[2]);
  return hm == null ? null : atMinutes(day, hm);
}

/** "90", "90m", "90 min", "1h", "1h30", "1h 30m", "1.5h", "1:30" -> minutes */
export function parseDuration(input: string | number | null | undefined): number | null {
  if (input == null) return null;
  if (typeof input === 'number') return Number.isFinite(input) && input > 0 ? Math.round(input) : null;
  const s = input.trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return null;
  let m: RegExpExecArray | null;
  if ((m = /^(\d+)(?:m|min|mins|minutes?)?$/.exec(s))) return pos(Number(m[1]));
  if ((m = /^(\d+(?:[.,]\d+)?)(?:h|hr|hrs|hours?)$/.exec(s))) return pos(Math.round(Number(m[1].replace(',', '.')) * 60));
  if ((m = /^(\d+)(?:h|hr|hrs|hours?)(\d+)(?:m|min|mins|minutes?)?$/.exec(s))) return pos(Number(m[1]) * 60 + Number(m[2]));
  if ((m = /^(\d+):(\d{2})$/.exec(s))) return pos(Number(m[1]) * 60 + Number(m[2]));
  return null;
}
const pos = (n: number) => (n > 0 ? n : null);

export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h && m) return `${h}h ${m}m`;
  if (h) return `${h}h`;
  return `${m}m`;
}

/** Start of the week containing d. weekStartsOn: 0 = Sunday, 1 = Monday. */
export function startOfWeek(d: Date | number, weekStartsOn: number): Date {
  const x = startOfDay(d);
  const diff = (x.getDay() - weekStartsOn + 7) % 7;
  return addDays(x, -diff);
}

export function startOfMonth(d: Date | number): Date {
  const x = new Date(d);
  return new Date(x.getFullYear(), x.getMonth(), 1);
}

export function addMonths(d: Date | number, n: number): Date {
  const x = new Date(d);
  return new Date(x.getFullYear(), x.getMonth() + n, 1);
}

export function sameDay(a: Date | number, b: Date | number): boolean {
  return dayNumber(a) === dayNumber(b);
}

/** Human-friendly short label: "Today 14:00", "Tue 3 Dec 09:30" */
export function humanDateTime(d: Date | number, now: Date = new Date()): string {
  const x = new Date(d);
  const diff = dayNumber(x) - dayNumber(now);
  const time = `${pad(x.getHours())}:${pad(x.getMinutes())}`;
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Tomorrow ${time}`;
  if (diff === -1) return `Yesterday ${time}`;
  return `${humanDate(x)} ${time}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function humanDate(d: Date | number): string {
  const x = new Date(d);
  return `${WEEKDAYS_SHORT[x.getDay()]} ${x.getDate()} ${MONTHS[x.getMonth()]}`;
}

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** RFC3339 with the local offset, e.g. 2026-12-01T08:30:00+01:00 */
export function toRfc3339(d: Date | number): string {
  const x = new Date(d);
  const off = -x.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${dateKey(x)}T${pad(x.getHours())}:${pad(x.getMinutes())}:${pad(x.getSeconds())}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}
