import type { DayHours, Label, Settings } from './types';

/** Google Calendar event colours (colorId -> name/hex as shown in the current Google UI). */
export const EVENT_COLORS: Record<string, { name: string; hex: string }> = {
  '1': { name: 'Lavender', hex: '#7986cb' },
  '2': { name: 'Sage', hex: '#33b679' },
  '3': { name: 'Grape', hex: '#8e24aa' },
  '4': { name: 'Flamingo', hex: '#e67c73' },
  '5': { name: 'Banana', hex: '#f6bf26' },
  '6': { name: 'Tangerine', hex: '#f4511e' },
  '7': { name: 'Peacock', hex: '#039be5' },
  '8': { name: 'Graphite', hex: '#616161' },
  '9': { name: 'Blueberry', hex: '#3f51b5' },
  '10': { name: 'Basil', hex: '#0b8043' },
  '11': { name: 'Tomato', hex: '#d50000' },
};

/** Default break between two items of the same label: 15 min for studies, none for everything else. */
export function defaultLabelBreak(name: string): number {
  return /^\s*stud(y|ies|ie|eren|ying)\s*$/i.test(name) ? 15 : 0;
}

export const MAX_LABEL_BREAK_MIN = 240;

export const DEFAULT_LABELS: Label[] = [
  { id: 'work', name: 'Work', colorId: '9', window: null, breakMin: 0 },
  { id: 'studies', name: 'Studies', colorId: '7', window: null, breakMin: defaultLabelBreak('Studies') },
  { id: 'personal', name: 'Personal', colorId: '2', window: null, breakMin: 0 },
  { id: 'break', name: 'Break', colorId: '5', window: null, breakMin: 0 },
  { id: 'health', name: 'Health', colorId: '10', window: null, breakMin: 0 },
  { id: 'errand', name: 'Errand', colorId: '6', window: null, breakMin: 0 },
];

const day = (start = 510, end = 1380): DayHours => ({ enabled: true, start, end });

/** Re-planning never touches items starting within this window. */
export const DEFAULT_FREEZE_MINUTES = 8 * 60;

export function defaultSettings(): Settings {
  return {
    v: 2,
    // 08:30 - 23:00 every day
    workingHours: [day(), day(), day(), day(), day(), day(), day()],
    slotMinutes: 15,
    bufferMinutes: 0,
    horizonDays: 35,
    searchDays: 120,
    freezeMinutes: DEFAULT_FREEZE_MINUTES,
    lockOnManualMove: true,
    autoUrgentHours: 0,
    autoRescheduleMissed: false,
    weekStartsOn: 1,
    busyCalendarIds: [],
    labels: DEFAULT_LABELS.map((l) => ({ ...l })),
    defaultDurationMin: 60,
    autoSyncMinutes: 5,
    dailyEnergyBudget: 300,
  };
}

/** Legacy (v1/v2) storage: JSON after this marker in the calendar description. */
const MARKER = '[planner-settings]';
const HEADER = 'Settings of the Planner web app are stored below. Edit them in the app, not here.';
/** Current storage: a hidden event; the calendar description only carries this note. */
export const CALENDAR_NOTE = 'Planner keeps its settings in the hidden all-day event “Planner settings” on 2000-01-01. Edit them in the app.';

const num = (v: unknown, def: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : def;
const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);

function sanitizeHours(v: unknown, def: DayHours): DayHours {
  if (!v || typeof v !== 'object') return { ...def };
  const o = v as Partial<DayHours>;
  const start = num(o.start, def.start, 0, 1440);
  const end = num(o.end, def.end, 0, 1440);
  return { enabled: bool(o.enabled, def.enabled), start: Math.min(start, end), end: Math.max(start, end) };
}

function sanitizeLabel(v: unknown, i: number): Label | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Partial<Label>;
  const name = typeof o.name === 'string' ? o.name.trim().replace(/,/g, ' ') : '';
  if (!name) return null;
  const colorId = typeof o.colorId === 'string' && EVENT_COLORS[o.colorId] ? o.colorId : '8';
  let window: Label['window'] = null;
  if (o.window && typeof o.window === 'object') {
    const w = o.window;
    const days = Array.isArray(w.days) ? w.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : [];
    const start = num(w.start, 0, 0, 1440);
    const end = num(w.end, 1440, 0, 1440);
    if (end > start) window = { days: [...new Set(days)].sort(), start, end };
  }
  // Labels saved before breaks existed get the default for their name.
  const breakMin = num(o.breakMin, defaultLabelBreak(name), 0, MAX_LABEL_BREAK_MIN);
  return { id: typeof o.id === 'string' && o.id ? o.id : `label${i}`, name, colorId, window, breakMin };
}

/** Merge arbitrary (possibly partial / corrupt) data with defaults. */
export function sanitizeSettings(raw: unknown): Settings {
  const d = defaultSettings();
  if (!raw || typeof raw !== 'object') return d;
  const o = raw as Partial<Settings>;
  const wh = Array.isArray(o.workingHours) && o.workingHours.length === 7
    ? o.workingHours.map((h, i) => sanitizeHours(h, d.workingHours[i]))
    : d.workingHours;
  const labels = Array.isArray(o.labels)
    ? (o.labels.map(sanitizeLabel).filter(Boolean) as Label[])
    : d.labels;
  // unique names (case-insensitive)
  const seen = new Set<string>();
  const uniqueLabels = labels.filter((l) => {
    const k = l.name.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // v1 -> v2: the freeze window became 8 hours by default.
  const version = typeof o.v === 'number' ? o.v : 1;
  let freezeMinutes = num(o.freezeMinutes, d.freezeMinutes, 0, 24 * 60);
  if (version < 2) freezeMinutes = Math.max(freezeMinutes, DEFAULT_FREEZE_MINUTES);
  return {
    v: 2,
    workingHours: wh,
    slotMinutes: [5, 10, 15, 20, 30, 60].includes(o.slotMinutes as number) ? (o.slotMinutes as number) : d.slotMinutes,
    bufferMinutes: num(o.bufferMinutes, d.bufferMinutes, 0, 120),
    horizonDays: num(o.horizonDays, d.horizonDays, 7, 180),
    searchDays: num(o.searchDays, d.searchDays, 14, 365),
    freezeMinutes,
    lockOnManualMove: bool(o.lockOnManualMove, d.lockOnManualMove),
    autoUrgentHours: num(o.autoUrgentHours, d.autoUrgentHours, 0, 24 * 30),
    autoRescheduleMissed: bool(o.autoRescheduleMissed, d.autoRescheduleMissed),
    weekStartsOn: o.weekStartsOn === 0 ? 0 : 1,
    busyCalendarIds: Array.isArray(o.busyCalendarIds) ? o.busyCalendarIds.filter((x) => typeof x === 'string') : [],
    labels: uniqueLabels,
    defaultDurationMin: num(o.defaultDurationMin, d.defaultDurationMin, 5, 24 * 60),
    autoSyncMinutes: num(o.autoSyncMinutes, d.autoSyncMinutes, 0, 120),
    dailyEnergyBudget: num(o.dailyEnergyBudget, d.dailyEnergyBudget, 0, 5000),
  };
}

/** Your own text in the calendar description (without anything Planner wrote there). */
export function calendarUserText(description: string | undefined | null): string {
  const text = description ?? '';
  const idx = text.indexOf(MARKER);
  return (idx < 0 ? text : text.slice(0, idx)).replace(HEADER, '').replace(CALENDAR_NOTE, '').trim();
}

/**
 * Read settings stored by older versions in the Planning calendar's description.
 * (Google rejects calendar descriptions longer than ~1 KB, which is why settings moved to an event.)
 */
export function parseSettingsFromDescription(description: string | undefined | null): { settings: Settings; found: boolean; userText: string } {
  const text = description ?? '';
  const idx = text.indexOf(MARKER);
  const userText = calendarUserText(text);
  if (idx < 0) return { settings: defaultSettings(), found: false, userText };
  const json = text.slice(idx + MARKER.length).trim();
  try {
    return { settings: sanitizeSettings(JSON.parse(json)), found: true, userText };
  } catch {
    return { settings: defaultSettings(), found: false, userText };
  }
}

/** @deprecated legacy format, kept for tests / migration. */
export function serializeSettingsToDescription(settings: Settings, userText = ''): string {
  const parts = [];
  if (userText.trim()) parts.push(userText.trim(), '');
  parts.push(HEADER, MARKER + JSON.stringify(settings));
  return parts.join('\n');
}

/** Calendar description written by the app: your text + a short pointer to the settings event. */
export function calendarDescription(userText = ''): string {
  return userText.trim() ? `${userText.trim()}\n\n${CALENDAR_NOTE}` : CALENDAR_NOTE;
}

// ---------------------------------------------------------------- settings event (private extended properties)

/** Google limits a private property value to 1024 characters; keep well below. */
const CHUNK = 1000;
export const SETTINGS_PROP = { count: 'plannerSettingsN', chunk: 'plannerSettings' } as const;

/** JSON with every non-ASCII character escaped, so the length in characters equals the size in bytes. */
function asciiJson(v: unknown): string {
  return JSON.stringify(v).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

/** Settings split into ≤1000-char private properties (plannerSettingsN + plannerSettings0..N-1). */
export function settingsToProps(settings: Settings): Record<string, string> {
  const json = asciiJson(sanitizeSettings(settings));
  const out: Record<string, string> = {};
  let n = 0;
  for (let i = 0; i < json.length; i += CHUNK) out[SETTINGS_PROP.chunk + n++] = json.slice(i, i + CHUNK);
  out[SETTINGS_PROP.count] = String(n);
  return out;
}

export function settingsFromProps(props: Record<string, string> | undefined): Settings | null {
  if (!props) return null;
  const n = Number(props[SETTINGS_PROP.count]);
  if (!Number.isInteger(n) || n < 1 || n > 200) return null;
  let json = '';
  for (let i = 0; i < n; i++) {
    const part = props[SETTINGS_PROP.chunk + i];
    if (part === undefined) return null;
    json += part;
  }
  try {
    return sanitizeSettings(JSON.parse(json));
  } catch {
    return null;
  }
}

export function findLabel(settings: Settings, name: string): Label | undefined {
  const k = name.trim().toLowerCase();
  return settings.labels.find((l) => l.name.toLowerCase() === k);
}

/** colorId of the first label that exists, otherwise undefined (calendar default colour). */
export function colorForLabels(settings: Settings, labels: string[]): string | undefined {
  for (const n of labels) {
    const l = findLabel(settings, n);
    if (l) return l.colorId;
  }
  return undefined;
}

/**
 * Breaks that apply to an item with these labels: one entry per label with a break,
 * keyed by label id (so renaming a label keeps its rule).
 */
export function labelBreaks(settings: Settings, labels: string[]): { tag: string; minutes: number }[] {
  const out = new Map<string, number>();
  for (const n of labels) {
    const l = findLabel(settings, n);
    if (l && l.breakMin > 0) out.set(l.id, l.breakMin);
  }
  return [...out].map(([tag, minutes]) => ({ tag, minutes }));
}

export function newLabelId(): string {
  return 'l' + Math.random().toString(36).slice(2, 10);
}
