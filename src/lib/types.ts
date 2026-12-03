/** Domain types shared across the app. */

export type Status = 'open' | 'done';
export type Repeat = 'daily' | 'weekly' | 'monthly' | 'interval';

export interface TaskMeta {
  type: 'task';
  durationMin: number;
  softDeadline: Date | null;
  hardDeadline: Date | null;
  notBefore: Date | null;
  /** Locked tasks never move: their current event time is their fixed start. */
  locked: boolean;
  urgent: boolean;
  important: boolean;
  labels: string[];
  status: Status;
  /** Energy this task takes, 0-100. null = not rated. */
  energy: number | null;
  /** Travel time reserved before / after the task (minutes). Blocks the planner, not Google Calendar. */
  commuteBeforeMin: number;
  commuteAfterMin: number;
  /**
   * Statistics only: signed minute adjustments you logged ("+10" = took 10 min more than planned,
   * "-5" = 5 min less, e.g. a break or finishing early). Never changes the plan.
   */
  timeLog: number[];
  /** Statistics only: marked done, but it was not finished – a follow-up is needed. Only meaningful with status 'done'. */
  continued: boolean;
}

export interface TimeWindow {
  /** minutes after midnight */
  start: number;
  end: number;
}

export interface RoutineMeta {
  type: 'routine';
  durationMin: number;
  repeat: Repeat;
  /** Sessions per period (per day / week / month / N-day block). */
  timesPerPeriod: number;
  /** For repeat = 'interval': block length in days. */
  intervalDays: number;
  /** Allowed weekdays (0 = Sun). Empty = any day. For weekly with days.length === timesPerPeriod each session gets its own fixed day. */
  days: number[];
  /** Fixed start times (minutes after midnight). Session i uses fixedTimes[i % length]. Empty = flexible time. */
  fixedTimes: number[];
  /** Time-of-day window sessions must fit in (overrides working hours). */
  window: TimeWindow | null;
  /** Minimum full rest days between two sessions (non-daily routines). */
  minRestDays: number;
  from: Date;
  until: Date | null;
  urgent: boolean;
  important: boolean;
  labels: string[];
  paused: boolean;
  /** Energy one session takes, 0-100. null = not rated. */
  energy: number | null;
  /** Travel time reserved before / after every session (minutes). Blocks the planner, not Google Calendar. */
  commuteBeforeMin: number;
  commuteAfterMin: number;
}

export interface OccurrenceMeta {
  type: 'occurrence';
  locked: boolean;
  status: Status;
}

export type AnyMeta = TaskMeta | RoutineMeta | OccurrenceMeta;

export interface Label {
  id: string;
  name: string;
  /** Google Calendar event colorId "1".."11" */
  colorId: string;
  /** Optional scheduling window for items with this label. */
  window: { days: number[]; start: number; end: number } | null;
  /** Minimum break (minutes) the planner keeps between two items that both have this label. 0 = none. */
  breakMin: number;
}

export interface DayHours {
  enabled: boolean;
  start: number; // minutes
  end: number; // minutes
}

export interface Settings {
  v: 2;
  /** Index 0 = Sunday ... 6 = Saturday */
  workingHours: DayHours[];
  slotMinutes: number;
  bufferMinutes: number;
  /** How far ahead routines are generated. */
  horizonDays: number;
  /** How far ahead tasks may be placed. */
  searchDays: number;
  /** Re-planning never changes items that start within this many minutes (default 8 hours). */
  freezeMinutes: number;
  /** Moving/resizing a flexible item in Google Calendar pins it there. */
  lockOnManualMove: boolean;
  /** Tasks whose deadline is within this many hours become urgent automatically (0 = off). */
  autoUrgentHours: number;
  /** Past tasks that were never marked done are rescheduled automatically. */
  autoRescheduleMissed: boolean;
  weekStartsOn: 0 | 1;
  /** Other calendars whose busy times are avoided. */
  busyCalendarIds: string[];
  labels: Label[];
  defaultDurationMin: number;
  /** Background sync interval while the app is open (minutes, 0 = off). */
  autoSyncMinutes: number;
  /** Energy you have per day (sum of item energies, 0 = no budget). */
  dailyEnergyBudget: number;
}

export type Quadrant = 'urgent-important' | 'urgent' | 'important' | 'other';

/** Minimal Google Calendar event shape we rely on. */
export interface GEventDateTime {
  /** null clears the field in a PATCH (Google merges nested objects). */
  dateTime?: string | null;
  date?: string | null;
  timeZone?: string | null;
}

export interface GEvent {
  id: string;
  status?: 'confirmed' | 'tentative' | 'cancelled';
  summary?: string;
  description?: string;
  start?: GEventDateTime;
  end?: GEventDateTime;
  colorId?: string;
  transparency?: 'opaque' | 'transparent';
  htmlLink?: string;
  created?: string;
  updated?: string;
  recurringEventId?: string;
  extendedProperties?: { private?: Record<string, string>; shared?: Record<string, string> };
}

export interface GCalendar {
  id: string;
  summary: string;
  description?: string;
  timeZone?: string;
}

export interface GCalendarListEntry extends GCalendar {
  primary?: boolean;
  accessRole?: string;
  backgroundColor?: string;
  selected?: boolean;
}
