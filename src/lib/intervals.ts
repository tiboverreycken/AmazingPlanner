/** Half-open interval [start, end) in epoch milliseconds. */
export interface Interval {
  start: number;
  end: number;
}

/** Sort and merge overlapping/touching intervals; drops empty ones. */
export function normalize(list: readonly Interval[]): Interval[] {
  const sorted = list.filter((i) => i.end > i.start).map((i) => ({ start: i.start, end: i.end }));
  sorted.sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Interval[] = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv.start <= last.end) last.end = Math.max(last.end, iv.end);
    else out.push(iv);
  }
  return out;
}

/** a minus b. Both inputs must be normalized; output is normalized. */
export function subtract(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  let j = 0;
  for (const iv of a) {
    let cur = iv.start;
    while (j < b.length && b[j].end <= cur) j++;
    let k = j;
    while (k < b.length && b[k].start < iv.end) {
      if (b[k].start > cur) out.push({ start: cur, end: b[k].start });
      cur = Math.max(cur, b[k].end);
      if (cur >= iv.end) break;
      k++;
    }
    if (cur < iv.end) out.push({ start: cur, end: iv.end });
  }
  return out;
}

/** a ∩ b. Both normalized; output normalized. */
export function intersect(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const start = Math.max(a[i].start, b[j].start);
    const end = Math.min(a[i].end, b[j].end);
    if (end > start) out.push({ start, end });
    if (a[i].end < b[j].end) i++;
    else j++;
  }
  return out;
}

export function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

/** Clip a normalized list to [from, to). */
export function clip(list: readonly Interval[], from: number, to: number): Interval[] {
  return intersect(list, [{ start: from, end: to }]);
}

/** Insert into a normalized list, keeping it normalized. */
export function insert(list: readonly Interval[], iv: Interval): Interval[] {
  return normalize([...list, iv]);
}

/** Grow every interval by `ms` on both sides (used for buffers between items). */
export function expand(list: readonly Interval[], ms: number): Interval[] {
  if (ms <= 0) return list.slice();
  return normalize(list.map((i) => ({ start: i.start - ms, end: i.end + ms })));
}

/** Grow every interval by `before` ms at its start and `after` ms at its end. */
export function expandBy(list: readonly Interval[], before: number, after: number): Interval[] {
  if (before <= 0 && after <= 0) return list.slice();
  return normalize(list.map((i) => ({ start: i.start - Math.max(0, before), end: i.end + Math.max(0, after) })));
}

export function totalLength(list: readonly Interval[]): number {
  return list.reduce((s, i) => s + (i.end - i.start), 0);
}
