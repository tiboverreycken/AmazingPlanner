/**
 * Parse the quick-add line, e.g.
 *   "Write report 90m !! #work by:2026-12-05 17:00"
 *
 *   45m / 1h / 1h30 / 1.5h   duration
 *   !    urgent      *  important     !!  urgent + important
 *   #label           (labels; unknown ones are created on the fly by the caller)
 *   by:<date>        hard deadline   (YYYY-MM-DD, YYYY-MM-DD HH:MM, today, tomorrow, mon..sun)
 *   due:<date>       soft deadline
 *   at:<date>        fixed start (pins the task)
 *   after:<date>     not before
 *   ⚡60 / e:60       energy needed (0-100)
 */
import { addDays, parseDuration, parseHM, parseLocalDateTime, startOfDay, atMinutes } from './time';

export interface QuickAddResult {
  title: string;
  durationMin: number | null;
  urgent: boolean;
  important: boolean;
  labels: string[];
  hardDeadline: Date | null;
  softDeadline: Date | null;
  fixedStart: Date | null;
  notBefore: Date | null;
  energy: number | null;
  errors: string[];
}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Parse a date word: ISO date (+time), today, tomorrow, weekday names (next occurrence). */
export function parseWhen(input: string, now: Date, dateOnlyMinutes: number): Date | null {
  const s = input.trim().toLowerCase();
  const direct = parseLocalDateTime(s, { now, dateOnlyMinutes });
  if (direct) return direct;
  const m = /^([a-z]{3})[a-z]*(?:[ T@](.+))?$/.exec(s);
  if (m) {
    const idx = DAYS.indexOf(m[1]);
    if (idx >= 0) {
      const today = startOfDay(now);
      let diff = (idx - today.getDay() + 7) % 7;
      if (diff === 0) diff = 7;
      const day = addDays(today, diff);
      if (!m[2]) return atMinutes(day, dateOnlyMinutes);
      const hm = parseHM(m[2]);
      return hm == null ? null : atMinutes(day, hm);
    }
  }
  return null;
}

export function parseQuickAdd(text: string, now: Date): QuickAddResult {
  const r: QuickAddResult = {
    title: '', durationMin: null, urgent: false, important: false, labels: [],
    hardDeadline: null, softDeadline: null, fixedStart: null, notBefore: null, energy: null, errors: [],
  };
  // Join "key:date time" pairs so the time is not part of the title.
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  const words: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const kv = /^(by|due|at|after):(.+)$/i.exec(tok);
    if (kv) {
      let value = kv[2];
      if (i + 1 < tokens.length && parseHM(tokens[i + 1]) != null && /^\d/.test(tokens[i + 1])) value += ' ' + tokens[++i];
      const key = kv[1].toLowerCase();
      const date = parseWhen(value, now, key === 'after' ? 0 : key === 'at' ? 9 * 60 : 23 * 60 + 59);
      if (!date) r.errors.push(`Couldn't understand date “${value}”`);
      else if (key === 'by') r.hardDeadline = date;
      else if (key === 'due') r.softDeadline = date;
      else if (key === 'at') r.fixedStart = date;
      else r.notBefore = date;
      continue;
    }
    const en = /^(?:⚡|e:|energy:)(\d{1,3})$/i.exec(tok);
    if (en) {
      const n = Number(en[1]);
      if (n > 100) r.errors.push('Energy must be 0–100');
      else r.energy = n;
      continue;
    }
    if (tok === '!!') {
      r.urgent = true;
      r.important = true;
      continue;
    }
    if (tok === '!') {
      r.urgent = true;
      continue;
    }
    if (tok === '*') {
      r.important = true;
      continue;
    }
    if (/^#[^#\s]+$/.test(tok)) {
      const l = tok.slice(1).replace(/[_]/g, ' ');
      if (!r.labels.some((x) => x.toLowerCase() === l.toLowerCase())) r.labels.push(l);
      continue;
    }
    if (r.durationMin == null && /^\d/.test(tok) && /[a-z:]/i.test(tok)) {
      const d = parseDuration(tok);
      if (d != null && d <= 24 * 60) {
        r.durationMin = d;
        continue;
      }
    }
    words.push(tok);
  }
  r.title = words.join(' ');
  return r;
}
