import type { Quadrant } from './types';
import { HOUR } from './time';

export const QUADRANTS: { id: Quadrant; title: string; subtitle: string; rank: number; urgent: boolean; important: boolean }[] = [
  { id: 'urgent-important', title: 'Do first', subtitle: 'Urgent & important', rank: 0, urgent: true, important: true },
  { id: 'urgent', title: 'Urgent', subtitle: 'Urgent, not important', rank: 1, urgent: true, important: false },
  { id: 'important', title: 'Important', subtitle: 'Important, not urgent', rank: 2, urgent: false, important: true },
  { id: 'other', title: 'Everything else', subtitle: 'Neither urgent nor important', rank: 3, urgent: false, important: false },
];

export function quadrantOf(urgent: boolean, important: boolean): Quadrant {
  if (urgent && important) return 'urgent-important';
  if (urgent) return 'urgent';
  if (important) return 'important';
  return 'other';
}

/** 0 = scheduled first. Order: urgent+important, urgent, important, else. */
export function rankOf(urgent: boolean, important: boolean): number {
  return QUADRANTS.find((q) => q.id === quadrantOf(urgent, important))!.rank;
}

/**
 * Urgency including the optional "deadline is close" rule.
 * autoUrgentHours = 0 disables the rule.
 */
export function effectiveUrgent(
  urgent: boolean,
  deadlines: (Date | null)[],
  now: Date,
  autoUrgentHours: number,
): boolean {
  if (urgent) return true;
  if (autoUrgentHours <= 0) return false;
  const limit = now.getTime() + autoUrgentHours * HOUR;
  return deadlines.some((d) => d != null && d.getTime() <= limit);
}
