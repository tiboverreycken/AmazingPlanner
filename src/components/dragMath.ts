/** Pure geometry for dragging items in the week view (kept separate so it is unit-testable). */

export interface ColRect {
  left: number;
  right: number;
  top: number;
}

export interface DragGeometry {
  cols: ColRect[];
  /** First and last minute of the visible time range. */
  minMin: number;
  maxMin: number;
  hourPx: number;
  /** Snap grid in minutes. */
  slot: number;
  /** Viewport y where the scrolled time grid becomes visible (below the sticky header rows). */
  visibleTop?: number;
}

export const snap = (minutes: number, slot: number) => Math.round(minutes / slot) * slot;

/** Minute of the day under a pointer position inside a column. */
export function minuteAt(clientY: number, col: ColRect, g: DragGeometry): number {
  return g.minMin + ((clientY - col.top) / g.hourPx) * 60;
}

/** Column under the pointer; outside the grid it sticks to the nearest column. */
export function columnAt(clientX: number, cols: ColRect[]): number {
  let best = 0;
  let bestDist = Infinity;
  cols.forEach((c, i) => {
    const d = clientX < c.left ? c.left - clientX : clientX >= c.right ? clientX - c.right + 1 : 0;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  });
  return best;
}

/**
 * Where a moved item lands. `grabOffsetMin` keeps the item under the same spot of the cursor.
 * With `requireInside` (dragging an unscheduled item from the all-day row) there is no target
 * until the pointer is over the time grid.
 */
export function moveTarget(
  g: DragGeometry,
  clientX: number,
  clientY: number,
  durationMin: number,
  grabOffsetMin: number,
  requireInside = false,
): { dayIndex: number; startMin: number } | null {
  if (!g.cols.length) return null;
  const dayIndex = columnAt(clientX, g.cols);
  const col = g.cols[dayIndex];
  if (requireInside && clientY < Math.max(col.top, g.visibleTop ?? -Infinity)) return null;
  // When the grid reaches midnight an item may start in the last slot and run into the next day.
  const latest = g.maxMin >= 1440 ? Math.max(g.minMin, 1440 - g.slot) : Math.max(g.minMin, g.maxMin - durationMin);
  const startMin = Math.min(latest, Math.max(g.minMin, snap(minuteAt(clientY, col, g) - grabOffsetMin, g.slot)));
  return { dayIndex, startMin };
}

/** New end minute when dragging the bottom edge. At least one slot long, never past the grid. */
export function resizeTarget(g: DragGeometry, clientY: number, dayIndex: number, startMin: number): number {
  const col = g.cols[dayIndex];
  const end = snap(minuteAt(clientY, col, g), g.slot);
  return Math.min(Math.max(end, startMin + g.slot), Math.max(g.maxMin, startMin + g.slot));
}
