import { Fragment, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useAction, useCtx, usePlannerState } from '../state/context';
import { colorHex, labelColor, Segmented } from './ui';
import { addDays, atMinutes, dateKey, dayNumber, formatDuration, formatHM, humanDate, humanDateTime, MINUTE, minutesOfDay, startOfDay, startOfWeek, WEEKDAYS_LONG, WEEKDAYS_SHORT } from '../lib/time';
import { energyLevel, ENERGY_LEVEL_TEXT, energyPerDay, planItems } from '../lib/energy';
import { EnergyOverview } from './EnergyOverview';
import type { EditorTarget } from '../state/context';
import { minuteAt, moveTarget, resizeTarget, type DragGeometry } from './dragMath';

const HOUR_PX = 46;

interface Block {
  key: string;
  title: string;
  /** Clipped to the day column */
  start: number;
  end: number;
  /** Real event times */
  fullStart: number;
  fullEnd: number;
  color: string;
  kind: 'task' | 'session' | 'blocker' | 'busy';
  locked: boolean;
  done: boolean;
  /** Flexible item that re-planning will not touch any more (starts within the freeze window). */
  frozen?: boolean;
  flag?: 'late' | 'conflict' | 'soft-late';
  target: EditorTarget;
  href?: string;
  energy?: number | null;
  /** Commute margin (ms) shown as gray bands attached above / below the item. */
  commuteBefore?: number;
  commuteAfter?: number;
  /** Item + commute, clipped to the day column (set when splitting per day). */
  outerStart?: number;
  outerEnd?: number;
}

type CalMode = 'week' | 'day';
const MODE_KEY = 'planner.calMode';
/** Drag snap interval (minutes), a view preference kept in this browser. */
const SNAP_KEY = 'planner.dragSnap';
const SNAPS = ['5', '10', '15'] as const;
type SnapId = (typeof SNAPS)[number];
/** The grid always shows the whole day; it opens scrolled to your working hours. */
const minMin = 0;
const maxMin = 24 * 60;

interface AllDay {
  key: string;
  title: string;
  color: string;
  kind: 'placeholder' | 'master' | 'blocker';
  target: EditorTarget;
  href?: string;
  /** For placeholders: what to place and for how long. */
  item?: { kind: 'task' | 'session'; id: string; durationMin: number };
}

type Movable = 'task' | 'session';

interface Drag {
  key: string;
  kind: Movable;
  id: string;
  title: string;
  color: string;
  mode: 'move' | 'resize';
  durationMin: number;
  grabOffsetMin: number;
  /** Dragged from the all-day row (unscheduled) */
  fromAllDay: boolean;
  origStart: number | null;
  origDurationMin: number;
  startX: number;
  startY: number;
  moved: boolean;
  /** Current target; dayIndex -1 = no target */
  dayIndex: number;
  startMin: number;
  endMin: number;
  geometry: DragGeometry;
  commuteBeforeMin: number;
  commuteAfterMin: number;
}

interface Ghost {
  key: string;
  title: string;
  color: string;
  dayIndex: number;
  startMin: number;
  endMin: number;
  commuteBeforeMin: number;
  commuteAfterMin: number;
}

interface Band {
  top: number;
  height: number;
  /** Real times of the commute */
  from: number;
  to: number;
}

interface Placed extends Block {
  lane: number;
  lanes: number;
  /** The item itself (0 height when only its commute falls on this day). */
  top: number;
  height: number;
  /** Commute bands attached to the item. */
  before: Band | null;
  after: Band | null;
}

const oStart = (b: Block) => b.outerStart ?? b.start;
const oEnd = (b: Block) => b.outerEnd ?? b.end;

function layoutDay(blocks: Block[], dayStart: Date, minMin: number): Placed[] {
  const nextDay = addDays(dayStart, 1).getTime();
  // Wall-clock minutes (correct on DST days too); times are already clipped to the day.
  const toMin = (t: number) => Math.max(minMin, t <= dayStart.getTime() ? 0 : t >= nextDay ? 1440 : minutesOfDay(t));
  const y = (min: number) => ((min - minMin) / 60) * HOUR_PX;
  const sorted = [...blocks].sort((a, b) => oStart(a) - oStart(b) || oEnd(b) - oEnd(a));
  const out: Placed[] = [];
  let cluster: Placed[] = [];
  let clusterEnd = -Infinity;
  let laneEnds: number[] = [];
  const flush = () => {
    const lanes = laneEnds.length;
    for (const p of cluster) p.lanes = lanes;
    out.push(...cluster);
    cluster = [];
    laneEnds = [];
  };
  for (const b of sorted) {
    const os = oStart(b);
    const oe = oEnd(b);
    if (os >= clusterEnd) {
      flush();
      clusterEnd = -Infinity;
    }
    let lane = laneEnds.findIndex((e) => e <= os);
    if (lane < 0) {
      lane = laneEnds.length;
      laneEnds.push(oe);
    } else laneEnds[lane] = oe;
    clusterEnd = Math.max(clusterEnd, oe);
    const hasCore = b.end > b.start;
    const s = toMin(b.start);
    const e = toMin(b.end);
    const band = (from: number, to: number): Band | null => {
      if (to <= from) return null;
      const bs = toMin(from);
      const be = toMin(to);
      return be > bs ? { top: y(bs), height: y(be) - y(bs), from, to } : null;
    };
    cluster.push({
      ...b,
      lane,
      lanes: 1,
      top: y(s),
      height: hasCore ? Math.max(11, y(e) - y(s) - 2) : 0,
      before: band(os, hasCore ? b.start : oe),
      after: hasCore ? band(b.end, oe) : null,
    });
  }
  flush();
  return out;
}

export function WeekView() {
  const state = usePlannerState();
  const { now, openEditor, service } = useCtx();
  const run = useAction();
  const [mode, setMode] = useState<CalMode>(() => (localStorage.getItem(MODE_KEY) === 'day' ? 'day' : 'week'));
  useEffect(() => localStorage.setItem(MODE_KEY, mode), [mode]);
  /** The day shown (day view) / a day inside the week shown (week view). */
  const [anchor, setAnchor] = useState(() => startOfDay(now));
  const [snapMin, setSnapMin] = useState<number>(() => {
    const v = Number(localStorage.getItem(SNAP_KEY));
    return [5, 10, 15].includes(v) ? v : 15;
  });
  useEffect(() => localStorage.setItem(SNAP_KEY, String(snapMin)), [snapMin]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [pending, setPending] = useState<Ghost | null>(null);
  /** Item whose block or commute band is hovered: both light up so it's clear they belong together. */
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const colRefs = useRef<(HTMLDivElement | null)[]>([]);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const scrollRaf = useRef<number | null>(null);
  const { settings, model, issues } = state;
  const isDay = mode === 'day';
  const weekStart = isDay ? anchor : startOfWeek(anchor, settings.weekStartsOn);
  const days = Array.from({ length: isDay ? 1 : 7 }, (_, i) => addDays(weekStart, i));
  const weekEnd = addDays(weekStart, days.length).getTime();
  /** Drop targets: the days shown plus a narrow strip for the next day / next week's first day. */
  const dropDays = [...days, addDays(weekStart, days.length)];
  const nextIndex = days.length;
  const onCurrent = isDay ? dayNumber(anchor) === dayNumber(now) : startOfWeek(now, settings.weekStartsOn).getTime() === weekStart.getTime();
  const step = (dir: number) => setAnchor((a) => addDays(a, dir * (isDay ? 1 : 7)));
  const items = useMemo(() => planItems(model), [model]);
  const dayTotals = useMemo(() => energyPerDay(items, weekStart, days.length), [items, weekStart.getTime(), days.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const { byDay, allDay, focusMin } = useMemo(() => {
    const flags = new Map<string, Block['flag']>();
    for (const i of issues) {
      if (!i.itemId) continue;
      if (i.kind === 'late' || i.kind === 'conflict' || i.kind === 'soft-late') if (!flags.has(i.itemId) || i.kind !== 'soft-late') flags.set(i.itemId, i.kind);
    }
    const blocks: Block[] = [];
    const allDay = new Map<string, AllDay[]>();
    const addAllDay = (d: Date, a: AllDay) => {
      const k = dateKey(d);
      allDay.set(k, [...(allDay.get(k) ?? []), a]);
    };
    const inWeek = (s: number, e: number) => e > weekStart.getTime() && s < weekEnd;
    const freezeUntil = now.getTime() + settings.freezeMinutes * MINUTE;

    for (const t of model.tasks) {
      if (!t.start || !t.end) continue;
      if (t.placeholder) {
        if (inWeek(t.start.getTime(), t.end.getTime()))
          addAllDay(t.start, { key: t.id, title: `⚠ ${t.title}`, color: '#c98a12', kind: 'placeholder', target: { type: 'task', id: t.id }, item: { kind: 'task', id: t.id, durationMin: t.meta.durationMin } });
        continue;
      }
      if (!inWeek(t.start.getTime() - (t.meta.commuteBeforeMin ?? 0) * MINUTE, t.end.getTime() + (t.meta.commuteAfterMin ?? 0) * MINUTE)) continue;
      blocks.push({
        key: t.id,
        title: t.title,
        start: t.start.getTime(),
        end: t.end.getTime(),
        fullStart: t.start.getTime(),
        fullEnd: t.end.getTime(),
        color: labelColor(settings, t.meta.labels),
        kind: 'task',
        locked: t.meta.locked,
        done: t.meta.status === 'done',
        frozen: !t.meta.locked && t.start.getTime() < freezeUntil,
        flag: flags.get(t.id),
        target: { type: 'task', id: t.id },
        href: t.htmlLink,
        energy: t.meta.energy,
        ...(t.meta.status !== 'done' ? { commuteBefore: (t.meta.commuteBeforeMin ?? 0) * MINUTE, commuteAfter: (t.meta.commuteAfterMin ?? 0) * MINUTE } : {}),
      });
    }
    const routineBySeries = new Map(model.routines.map((r) => [r.seriesId, r]));
    for (const o of model.occurrences) {
      const r = routineBySeries.get(o.seriesId);
      if (!inWeek(o.start.getTime() - (r?.meta.commuteBeforeMin ?? 0) * MINUTE, o.end.getTime() + (r?.meta.commuteAfterMin ?? 0) * MINUTE)) continue;
      const color = r ? labelColor(settings, r.meta.labels) : '#888';
      if (o.placeholder) {
        addAllDay(o.start, {
          key: o.id,
          title: `⚠ ${o.title}`,
          color: '#c98a12',
          kind: 'placeholder',
          target: { type: 'session', id: o.id },
          item: { kind: 'session', id: o.id, durationMin: r?.meta.durationMin ?? 30 },
        });
        continue;
      }
      blocks.push({
        key: o.id,
        title: o.title,
        start: o.start.getTime(),
        end: o.end.getTime(),
        fullStart: o.start.getTime(),
        fullEnd: o.end.getTime(),
        color,
        kind: 'session',
        locked: o.meta.locked,
        done: o.meta.status === 'done',
        frozen: !o.meta.locked && o.start.getTime() < freezeUntil,
        flag: flags.get(o.id),
        target: { type: 'session', id: o.id },
        href: o.htmlLink,
        energy: r?.meta.energy ?? null,
        ...(o.meta.status !== 'done' && r ? { commuteBefore: (r.meta.commuteBeforeMin ?? 0) * MINUTE, commuteAfter: (r.meta.commuteAfterMin ?? 0) * MINUTE } : {}),
      });
    }
    for (const r of model.routines) {
      const d = r.meta.from;
      if (d.getTime() >= weekStart.getTime() && d.getTime() < weekEnd) addAllDay(d, { key: r.id, title: `🔁 ${r.title}`, color: labelColor(settings, r.meta.labels), kind: 'master', target: { type: 'routine', id: r.id } });
    }
    for (const b of model.blockers) {
      if (!inWeek(b.start.getTime(), b.end.getTime())) continue;
      if (b.allDay) {
        for (let d = startOfDay(b.start); d < b.end; d = addDays(d, 1)) {
          if (d.getTime() >= weekStart.getTime() && d.getTime() < weekEnd) addAllDay(d, { key: `${b.id}${dateKey(d)}`, title: b.title, color: '#8b8d98', kind: 'blocker', target: null, href: b.htmlLink });
        }
        continue;
      }
      blocks.push({ key: b.id, title: b.title, start: b.start.getTime(), end: b.end.getTime(), fullStart: b.start.getTime(), fullEnd: b.end.getTime(), color: '#8b8d98', kind: 'blocker', locked: true, done: false, target: null, href: b.htmlLink });
    }
    for (const [i, iv] of state.extraBusy.entries()) {
      if (inWeek(iv.start, iv.end)) blocks.push({ key: `busy${i}`, title: 'Busy (other calendar)', start: iv.start, end: iv.end, fullStart: iv.start, fullEnd: iv.end, color: '#b8bac4', kind: 'busy', locked: true, done: false, target: null });
    }

    // Split blocks per day (clip at midnight)
    const byDay = days.map((d) => {
      const ds = d.getTime();
      const de = addDays(d, 1).getTime();
      return blocks
        .filter((b) => b.end + (b.commuteAfter ?? 0) > ds && b.start - (b.commuteBefore ?? 0) < de)
        .map((b) => {
          const start = Math.min(Math.max(b.start, ds), de);
          const end = Math.max(Math.min(b.end, de), start);
          return { ...b, start, end, outerStart: Math.max(b.start - (b.commuteBefore ?? 0), ds), outerEnd: Math.min(b.end + (b.commuteAfter ?? 0), de) };
        });
    });

    // Where the grid opens: the earliest working hour, or an earlier item of this week.
    let focusMin = 24 * 60;
    for (const h of settings.workingHours) if (h.enabled) focusMin = Math.min(focusMin, h.start);
    byDay.forEach((list, i) => {
      for (const b of list) {
        if (b.kind === 'busy') continue;
        focusMin = Math.min(focusMin, oStart(b) === days[i].getTime() ? 0 : minutesOfDay(oStart(b)));
      }
    });
    if (focusMin >= 24 * 60) focusMin = 8 * 60;
    return { byDay, allDay, focusMin: Math.floor(focusMin / 60) * 60 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, settings, issues, state.extraBusy, weekStart.getTime(), days.length, now]);

  // Open scrolled to the working hours (on first show and when the week/day or mode changes).
  useEffect(() => {
    const el = gridRef.current;
    if (el) el.scrollTop = Math.max(0, ((focusMin - minMin) / 60) * HOUR_PX - 6);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, weekStart.getTime()]);
  useEffect(() => () => {
    if (scrollRaf.current != null) cancelAnimationFrame(scrollRaf.current);
  }, []);

  const hours = Array.from({ length: (maxMin - minMin) / 60 }, (_, i) => minMin / 60 + i);
  const height = ((maxMin - minMin) / 60) * HOUR_PX;
  const todayNum = dayNumber(now);
  const nowMin = minutesOfDay(now);
  const freezeHours = Math.round((settings.freezeMinutes / 60) * 10) / 10;

  // ------------------------------------------------------------ drag & drop
  // Measured on every move: the grid may scroll while dragging.
  const geometry = (): DragGeometry => ({
    cols: colRefs.current.slice(0, dropDays.length).map((el) => {
      const r = el?.getBoundingClientRect();
      return { left: r?.left ?? 0, right: r?.right ?? 0, top: r?.top ?? 0 };
    }),
    minMin,
    maxMin,
    hourPx: HOUR_PX,
    slot: snapMin,
    visibleTop: gridRef.current?.querySelector('.wk-allday')?.getBoundingClientRect().bottom,
  });

  const startDrag = (
    e: ReactPointerEvent<HTMLElement>,
    info: { key: string; kind: Movable; id: string; title: string; color: string; dayIndex: number; startMin: number; durationMin: number; origStart: number | null; fromAllDay?: boolean; commuteBeforeMin?: number; commuteAfterMin?: number },
    mode: 'move' | 'resize',
  ) => {
    if (e.button !== 0 || state.busy) return;
    e.stopPropagation();
    suppressClick.current = false;
    const g = geometry();
    const col = g.cols[info.dayIndex];
    const grab = mode === 'move' && !info.fromAllDay && col ? minuteAt(e.clientY, col, g) - info.startMin : 0;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      /* not supported */
    }
    const d: Drag = {
      key: info.key,
      kind: info.kind,
      id: info.id,
      title: info.title,
      color: info.color,
      mode,
      durationMin: info.durationMin,
      grabOffsetMin: grab,
      fromAllDay: !!info.fromAllDay,
      origStart: info.origStart,
      origDurationMin: info.durationMin,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      dayIndex: info.fromAllDay ? -1 : info.dayIndex,
      startMin: info.startMin,
      endMin: info.startMin + info.durationMin,
      geometry: g,
      commuteBeforeMin: info.commuteBeforeMin ?? 0,
      commuteAfterMin: info.commuteAfterMin ?? 0,
    };
    dragRef.current = d;
    setDrag(d);
  };

  const retarget = (x: number, y: number) => {
    const d = dragRef.current;
    if (!d) return;
    const g = geometry();
    let next: Drag;
    if (d.mode === 'move') {
      const t = moveTarget(g, x, y, d.durationMin, d.grabOffsetMin, d.fromAllDay);
      next = t ? { ...d, geometry: g, dayIndex: t.dayIndex, startMin: t.startMin, endMin: t.startMin + d.durationMin } : { ...d, geometry: g, dayIndex: -1 };
    } else {
      next = { ...d, geometry: g, endMin: resizeTarget(g, y, d.dayIndex, d.startMin) };
    }
    dragRef.current = next;
    setDrag(next);
  };

  /** While the pointer is near the top / bottom edge of the grid, keep scrolling it. */
  const autoScroll = () => {
    scrollRaf.current = null;
    const d = dragRef.current;
    const p = pointerRef.current;
    const el = gridRef.current;
    if (!d || !d.moved || !p || !el) return;
    if (d.fromAllDay && d.dayIndex < 0) return; // still in the all-day row
    const r = el.getBoundingClientRect();
    if (r.height <= 0) return;
    const top = el.querySelector('.wk-allday')?.getBoundingClientRect().bottom ?? r.top;
    const EDGE = 36;
    let dy = 0;
    if (p.y < top + EDGE) dy = -Math.min(18, Math.ceil((top + EDGE - p.y) / 3));
    else if (p.y > r.bottom - EDGE) dy = Math.min(18, Math.ceil((p.y - (r.bottom - EDGE)) / 3));
    if (!dy) return;
    const before = el.scrollTop;
    el.scrollTop = before + dy;
    if (el.scrollTop === before) return;
    retarget(p.x, p.y);
    scrollRaf.current = requestAnimationFrame(autoScroll);
  };

  const onDragMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const moved = d.moved || Math.abs(e.clientX - d.startX) + Math.abs(e.clientY - d.startY) > 4;
    if (!moved) return;
    dragRef.current = { ...d, moved };
    pointerRef.current = { x: e.clientX, y: e.clientY };
    retarget(e.clientX, e.clientY);
    if (scrollRaf.current == null && typeof requestAnimationFrame === 'function') scrollRaf.current = requestAnimationFrame(autoScroll);
  };

  const endDrag = (commit: boolean) => {
    const d = dragRef.current;
    dragRef.current = null;
    pointerRef.current = null;
    if (scrollRaf.current != null) {
      cancelAnimationFrame(scrollRaf.current);
      scrollRaf.current = null;
    }
    setDrag(null);
    if (!d || !d.moved) return;
    suppressClick.current = true;
    window.setTimeout(() => (suppressClick.current = false), 100);
    if (!commit || d.dayIndex < 0) return;
    const day = dropDays[d.dayIndex];
    const start = atMinutes(day, d.startMin);
    const end = atMinutes(day, d.endMin);
    const ghost: Ghost = { key: d.key, title: d.title, color: d.color, dayIndex: d.dayIndex, startMin: d.startMin, endMin: d.endMin, commuteBeforeMin: d.commuteBeforeMin, commuteAfterMin: d.commuteAfterMin };
    let action: (() => Promise<unknown>) | null = null;
    let message = '';
    if (d.mode === 'move') {
      if (!d.fromAllDay && d.origStart === start.getTime()) return;
      action = d.kind === 'task' ? () => service.moveTask(d.id, start) : () => service.moveOccurrence(d.id, start, end);
      message = `“${d.title}” moved to ${humanDateTime(start, new Date())} and pinned`;
    } else {
      const dur = d.endMin - d.startMin;
      if (dur === d.origDurationMin) return;
      action = d.kind === 'task' ? () => service.setTaskDuration(d.id, dur) : () => service.moveOccurrence(d.id, start, end);
      message = d.kind === 'task' ? `“${d.title}” is now ${formatDuration(dur)}` : `“${d.title}” session is now ${formatDuration(dur)} and pinned`;
    }
    setPending(ghost);
    void run(action, message).finally(() => setPending(null));
  };

  const dragHandlers = {
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      e.stopPropagation();
      onDragMove(e);
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      e.stopPropagation();
      endDrag(true);
    },
    onPointerCancel: () => endDrag(false),
    onLostPointerCapture: () => {
      if (dragRef.current) endDrag(true);
    },
  };

  const togglePin = (b: Block) => {
    if (!b.target || (b.kind !== 'task' && b.kind !== 'session')) return;
    const id = (b.target as { id: string }).id;
    const lock = !b.locked;
    const action = b.kind === 'task' ? () => service.setTaskLocked(id, lock) : () => service.setOccurrenceLocked(id, lock);
    void run(action, lock ? `“${b.title}” pinned at ${humanDateTime(b.fullStart, new Date())} – re-planning won't move it` : `“${b.title}” unpinned – Planner may move it again`);
  };

  const activeGhost: Ghost | null =
    drag && drag.moved && drag.dayIndex >= 0
      ? { key: drag.key, title: drag.title, color: drag.color, dayIndex: drag.dayIndex, startMin: drag.startMin, endMin: drag.endMin, commuteBeforeMin: drag.commuteBeforeMin, commuteAfterMin: drag.commuteAfterMin }
      : pending;

  const renderGhost = (dayIndex: number) => {
    if (!activeGhost || activeGhost.dayIndex !== dayIndex) return null;
    const top = ((activeGhost.startMin - minMin) / 60) * HOUR_PX;
    const h = Math.max(14, ((Math.min(activeGhost.endMin, maxMin) - activeGhost.startMin) / 60) * HOUR_PX - 2);
    const cb = activeGhost.commuteBeforeMin;
    const ca = activeGhost.commuteAfterMin;
    const day = dropDays[dayIndex];
    const toNext = dayIndex === nextIndex;
    const hm = (m: number) => (m > 1440 ? `${formatHM(m - 1440)} (+1 day)` : formatHM(m));
    const bandStyle = (fromMin: number, toMin: number) => {
      const t = ((Math.max(fromMin, minMin) - minMin) / 60) * HOUR_PX;
      return { top: t, height: Math.max(0, ((Math.min(toMin, maxMin) - minMin) / 60) * HOUR_PX - t), ['--c' as string]: activeGhost.color };
    };
    return (
      <>
        {cb > 0 && <div className={`wk-commute ghost before ${toNext ? 'to-next' : ''}`} style={bandStyle(activeGhost.startMin - cb, activeGhost.startMin)} aria-hidden />}
        <div className={`wk-ghost ${pending && !drag ? 'saving' : ''} ${toNext ? 'to-next' : ''}`} style={{ top, height: h, ['--c' as string]: activeGhost.color }} data-testid="drag-ghost">
          <span className="blk-title">
            {toNext && '→ '}
            {activeGhost.title}
          </span>
          <span className="blk-time">
            {WEEKDAYS_SHORT[day.getDay()]} {toNext && `${day.getDate()} `}
            {formatHM(activeGhost.startMin)}–{hm(activeGhost.endMin)} · {formatDuration(activeGhost.endMin - activeGhost.startMin)}
            {(cb > 0 || ca > 0) && ` · 🚗 leave ${formatHM(Math.max(0, activeGhost.startMin - cb))}, back ${hm(activeGhost.endMin + ca)}`}
          </span>
        </div>
        {ca > 0 && <div className={`wk-commute ghost after ${toNext ? 'to-next' : ''}`} style={bandStyle(activeGhost.endMin, activeGhost.endMin + ca)} aria-hidden />}
      </>
    );
  };

  return (
    <section className="week" aria-label="Week schedule">
      <div className="week-toolbar">
        <div className="row center">
          <Segmented<CalMode>
            ariaLabel="Calendar view"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'week', label: 'Week' },
              { value: 'day', label: 'Day' },
            ]}
          />
          <button type="button" className="btn ghost" onClick={() => step(-1)} aria-label={isDay ? 'Previous day' : 'Previous week'}>
            ‹
          </button>
          <button type="button" className="btn ghost" onClick={() => setAnchor(startOfDay(now))} disabled={onCurrent}>
            {isDay ? 'Today' : 'This week'}
          </button>
          <button type="button" className="btn ghost" onClick={() => step(1)} aria-label={isDay ? 'Next day' : 'Next week'}>
            ›
          </button>
          <h2 className="week-title">
            {isDay ? `${WEEKDAYS_LONG[anchor.getDay()]} ${humanDate(anchor).replace(/^\w+ /, '')}` : `${humanDate(weekStart)} – ${humanDate(addDays(weekStart, 6))}`}
          </h2>
        </div>
        <div className="legend">
          <span className="snap-pick" title="Dragging and resizing snap to this interval">
            Snap
            <Segmented<SnapId>
              ariaLabel="Drag snap interval"
              value={String(snapMin) as SnapId}
              onChange={(v) => setSnapMin(Number(v))}
              options={SNAPS.map((v) => ({ value: v, label: `${v}m` }))}
            />
          </span>
          <span>📌 pin a planned item</span>
          <span>🔒 pinned / fixed</span>
          <span>🔁 routine</span>
          <span className="lg-busy">busy elsewhere</span>
        </div>
      </div>
      <p className="week-help hint">
        Drag an item to move it (it gets pinned there), drag its bottom edge to change its length, drag a ⚠ unscheduled item into the grid to place it. Drop on the
        strip at the right edge to move it to {isDay ? 'the next day' : 'next week'}.
        {settings.freezeMinutes > 0 && ` Planner never reshuffles anything starting within the next ${freezeHours} h on its own – your own edits always apply.`} Double-click an empty spot to add a fixed task.
      </p>
      <div className={isDay ? 'day-layout' : undefined}>
      <div
        ref={gridRef}
        className={`week-grid ${isDay ? 'single' : ''} ${drag?.moved ? 'dragging-active' : ''}`}
        style={{ ['--hour' as string]: `${HOUR_PX}px`, gridTemplateColumns: `52px repeat(${days.length}, minmax(92px, 1fr)) 18px` }}
      >
        <div className="wk-corner" />
        {days.map((d, i) => {
          const total = dayTotals[i];
          const level = energyLevel(total, settings.dailyEnergyBudget);
          const energyText = total > 0 ? `Energy ${total}${settings.dailyEnergyBudget > 0 ? ` of ${settings.dailyEnergyBudget}` : ''}${level !== 'none' ? ` – ${ENERGY_LEVEL_TEXT[level]}` : ''}` : '';
          const head = (
            <>
              <span className="dow">{isDay ? WEEKDAYS_LONG[d.getDay()] : WEEKDAYS_SHORT[d.getDay()]}</span>
              <span className="dom">{d.getDate()}</span>
              {total > 0 && (
                <span className={`day-energy e-${level}`} title={energyText} aria-label={energyText}>
                  ⚡{total}
                  {level === 'over' && ' !'}
                </span>
              )}
            </>
          );
          return isDay ? (
            <div key={d.getTime()} className={`wk-dayhead ${dayNumber(d) === todayNum ? 'today' : ''}`}>
              {head}
            </div>
          ) : (
            <button
              type="button"
              key={d.getTime()}
              className={`wk-dayhead as-btn ${dayNumber(d) === todayNum ? 'today' : ''}`}
              title={`Open ${WEEKDAYS_LONG[d.getDay()]} in the day view${energyText ? ` · ${energyText}` : ''}`}
              onClick={() => {
                setAnchor(d);
                setMode('day');
              }}
            >
              {head}
            </button>
          );
        })}
        <div className="wk-next-head" aria-hidden title={`Drop on this strip to move to ${humanDate(dropDays[nextIndex])}`}>
          ›
        </div>
        <div className="wk-corner small">all-day</div>
        {days.map((d, dayIndex) => (
          <div key={`ad${d.getTime()}`} className="wk-allday">
            {(allDay.get(dateKey(d)) ?? []).map((a) => (
              <button
                type="button"
                key={a.key}
                className={`allday-chip k-${a.kind} ${a.item ? 'draggable' : ''} ${drag?.key === a.key && drag.moved ? 'dragging' : ''}`}
                style={{ ['--c' as string]: a.color }}
                title={a.item ? `${a.title} – drag into the grid to place it` : a.title}
                onClick={() => {
                  if (suppressClick.current) return;
                  if (a.target) openEditor(a.target);
                  else if (a.href) window.open(a.href, '_blank');
                }}
                onPointerDown={
                  a.item
                    ? (e) =>
                        startDrag(
                          e,
                          { key: a.key, kind: a.item!.kind, id: a.item!.id, title: a.title.replace(/^⚠\s*/, ''), color: '#c98a12', dayIndex, startMin: minMin, durationMin: a.item!.durationMin, origStart: null, fromAllDay: true },
                          'move',
                        )
                    : undefined
                }
                {...(a.item ? dragHandlers : {})}
              >
                {a.title}
              </button>
            ))}
          </div>
        ))}
        <div className="wk-next-allday" aria-hidden />
        <div className="wk-hours" style={{ height }}>
          {hours.map((h) => (
            <div key={h} className="wk-hour" style={{ top: (h * 60 - minMin) / 60 * HOUR_PX }}>
              {String(h).padStart(2, '0')}:00
            </div>
          ))}
        </div>
        {days.map((d, i) => {
          const hrs = settings.workingHours[d.getDay()];
          const placed = layoutDay(byDay[i], d, minMin);
          const isToday = dayNumber(d) === todayNum;
          return (
            <div
              key={`col${d.getTime()}`}
              ref={(el) => {
                colRefs.current[i] = el;
              }}
              className={`wk-col ${isToday ? 'today' : ''} ${d < startOfDay(now) ? 'past' : ''}`}
              style={{ height }}
              data-testid={`day-${i}`}
              onDoubleClick={(e) => {
                if (e.target !== e.currentTarget) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const min = minMin + Math.floor((((e.clientY - rect.top) / HOUR_PX) * 60) / snapMin) * snapMin;
                openEditor({ type: 'task', draft: { fixedStart: atMinutes(d, min) } });
              }}
            >
              {hrs.enabled ? (
                <>
                  <div className="off-hours" style={{ top: 0, height: Math.max(0, ((hrs.start - minMin) / 60) * HOUR_PX) }} />
                  <div className="off-hours" style={{ top: ((hrs.end - minMin) / 60) * HOUR_PX, bottom: 0 }} />
                </>
              ) : (
                <div className="off-hours" style={{ top: 0, bottom: 0 }} />
              )}
              {hours.map((h) => (
                <div key={h} className="wk-line" style={{ top: (h * 60 - minMin) / 60 * HOUR_PX }} />
              ))}
              {placed.map((b) => {
                const movable = (b.kind === 'task' || b.kind === 'session') && !b.done;
                const sameDay = dayNumber(b.fullStart) === dayNumber(b.fullEnd - 1);
                const id = b.target && 'id' in b.target ? (b.target.id as string) : '';
                const time = `${formatHM(minutesOfDay(b.fullStart))}–${formatHM(minutesOfDay(b.fullEnd))}`;
                const status = b.locked
                  ? 'pinned – re-planning never moves it'
                  : b.frozen
                    ? `planned by Planner – starts within ${freezeHours} h, so it won't be reshuffled (your edits still apply)`
                    : 'planned by Planner – may move when priorities change';
                const info = {
                  key: b.key,
                  kind: b.kind as Movable,
                  id,
                  title: b.title,
                  color: b.color,
                  dayIndex: i,
                  // Relative to this column: negative for the part of an item that started the evening before.
                  startMin: minutesOfDay(b.fullStart) - 1440 * (dayNumber(d) - dayNumber(b.fullStart)),
                  durationMin: Math.round((b.fullEnd - b.fullStart) / MINUTE),
                  origStart: b.fullStart,
                  commuteBeforeMin: Math.round((b.commuteBefore ?? 0) / MINUTE),
                  commuteAfterMin: Math.round((b.commuteAfter ?? 0) / MINUTE),
                };
                const open = () => {
                  if (suppressClick.current) return;
                  if (b.target) openEditor(b.target);
                  else if (b.href) window.open(b.href, '_blank');
                };
                const cbMin = Math.round((b.commuteBefore ?? 0) / MINUTE);
                const caMin = Math.round((b.commuteAfter ?? 0) / MINUTE);
                const commuteText =
                  cbMin || caMin
                    ? `🚗 Commute: ${cbMin ? `leave ${formatHM(minutesOfDay(b.fullStart - cbMin * MINUTE))} (${formatDuration(cbMin)})` : ''}${cbMin && caMin ? ', ' : ''}${caMin ? `back ${formatHM(minutesOfDay(b.fullEnd + caMin * MINUTE))} (${formatDuration(caMin)})` : ''}`
                    : '';
                const isDragging = (drag?.key === b.key && drag.moved) || pending?.key === b.key;
                const hover = {
                  onMouseEnter: () => setHoverKey(b.key),
                  onMouseLeave: () => setHoverKey((k) => (k === b.key ? null : k)),
                };
                const band = (bd: Band, side: 'before' | 'after') => {
                  const mins = side === 'before' ? cbMin : caMin;
                  const range = `${formatHM(minutesOfDay(bd.from))}–${formatHM(minutesOfDay(bd.to))}`;
                  return (
                    <div
                      key={side}
                      className={['wk-commute', side, hoverKey === b.key ? 'hover' : '', isDragging ? 'dragging' : '', b.done ? 'done' : '', bd.height < 14 ? 'thin' : ''].join(' ')}
                      style={{
                        top: bd.top,
                        height: bd.height,
                        left: `calc(${(b.lane / b.lanes) * 100}% + 2px)`,
                        width: `calc(${100 / b.lanes}% - 4px)`,
                        ['--c' as string]: b.color,
                      }}
                      title={`🚗 ${side === 'before' ? 'Commute to' : 'Commute back from'} “${b.title}” · ${formatDuration(mins)} (${range})\nKept free by Planner – not part of the Google Calendar event`}
                      data-testid={`commute-${side}`}
                      onClick={open}
                      {...hover}
                    >
                      {bd.height >= 14 && (
                        <span className="cm-label">
                          🚗 {formatDuration(mins)}
                          {bd.height >= 26 && <span className="cm-to"> {side === 'before' ? `to ${b.title}` : 'back'}</span>}
                        </span>
                      )}
                    </div>
                  );
                };
                return (
                  <Fragment key={b.key}>
                  {b.before && band(b.before, 'before')}
                  {b.height > 0 && (
                  <div
                    role={b.kind === 'busy' ? undefined : 'button'}
                    tabIndex={b.kind === 'busy' ? undefined : 0}
                    aria-label={b.kind === 'busy' ? undefined : `${b.title}, ${time}${commuteText ? `, ${commuteText.replace('🚗 ', '')}` : ''}${movable ? `, ${b.locked ? 'pinned' : 'planned by Planner'}` : ''}`}
                    className={[
                      'wk-block',
                      `k-${b.kind}`,
                      b.done ? 'done' : '',
                      b.flag ? `f-${b.flag}` : '',
                      b.height < 24 ? 'short' : '',
                      b.locked && movable ? 'locked' : '',
                      b.frozen ? 'frozen' : '',
                      movable ? 'movable' : '',
                      drag?.key === b.key && drag.moved ? 'dragging' : '',
                      pending?.key === b.key ? 'dragging' : '',
                      b.before ? 'c-before' : '',
                      b.after ? 'c-after' : '',
                      hoverKey === b.key && (b.before || b.after) ? 'hover' : '',
                    ].join(' ')}
                    style={{
                      top: b.top,
                      height: b.height,
                      left: `calc(${(b.lane / b.lanes) * 100}% + 2px)`,
                      width: `calc(${100 / b.lanes}% - 4px)`,
                      ['--c' as string]: b.kind === 'session' || b.kind === 'task' ? b.color : colorHex(undefined),
                    }}
                    title={`${b.title}\n${time}${commuteText ? `\n${commuteText}` : ''}${movable ? `\n${status}` : ''}`}
                    onClick={b.kind === 'busy' ? undefined : open}
                    {...(b.before || b.after ? hover : {})}
                    onKeyDown={(e) => {
                      if (b.kind !== 'busy' && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        open();
                      }
                    }}
                    onPointerDown={movable ? (e) => startDrag(e, info, 'move') : undefined}
                    {...(movable ? dragHandlers : {})}
                  >
                    <span className="blk-title">
                      {b.kind === 'session' && '🔁 '}
                      {b.kind === 'blocker' && '🔒 '}
                      {b.done && '✓ '}
                      {b.flag === 'late' && '⏰ '}
                      {b.flag === 'conflict' && '⚠ '}
                      {b.title}
                    </span>
                    {b.height > 30 && (
                      <span className="blk-time">
                        {time}
                        {b.energy != null && <span className="blk-energy"> · ⚡{b.energy}</span>}
                      </span>
                    )}
                    {movable && (
                      <button
                        type="button"
                        className={`blk-pin ${b.locked ? 'on' : ''}`}
                        aria-label={b.locked ? `Unpin “${b.title}”` : `Pin “${b.title}” at ${time}`}
                        aria-pressed={b.locked}
                        title={b.locked ? 'Pinned – click to let Planner move it again' : 'Pin here – re-planning will never move it'}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          togglePin(b);
                        }}
                      >
                        {b.locked ? '🔒' : '📌'}
                      </button>
                    )}
                    {movable && sameDay && b.height >= 20 && (
                      <div
                        className="blk-resize"
                        aria-hidden
                        title="Drag to change the length"
                        onPointerDown={(e) => startDrag(e, info, 'resize')}
                        onClick={(e) => e.stopPropagation()}
                        {...dragHandlers}
                      />
                    )}
                  </div>
                  )}
                  {b.after && band(b.after, 'after')}
                  </Fragment>
                );
              })}
              {renderGhost(i)}
              {isToday && nowMin >= minMin && nowMin <= maxMin && <div className="now-line" style={{ top: ((nowMin - minMin) / 60) * HOUR_PX }} />}
            </div>
          );
        })}
        <div
          ref={(el) => {
            colRefs.current[nextIndex] = el;
          }}
          className={['wk-next', drag?.moved ? 'armed' : '', activeGhost?.dayIndex === nextIndex ? 'over' : ''].join(' ')}
          style={{ height }}
          data-testid="day-next"
          title={`Drop an item here to move it to ${WEEKDAYS_LONG[dropDays[nextIndex].getDay()]} ${humanDate(dropDays[nextIndex]).replace(/^\w+ /, '')}`}
        >
          <span className="wk-next-label">{isDay ? 'next day ›' : 'next week ›'}</span>
          {renderGhost(nextIndex)}
        </div>
      </div>
      {isDay && <EnergyOverview day={anchor} items={items} />}
      </div>
    </section>
  );
}
