import { columnAt, moveTarget, resizeTarget, snap, type DragGeometry } from './dragMath';

// 7 columns, 100px wide, starting at x=50; grid body starts at y=200; 08:00-23:00; 60px per hour
const g: DragGeometry = {
  cols: Array.from({ length: 7 }, (_, i) => ({ left: 50 + i * 100, right: 150 + i * 100, top: 200 })),
  minMin: 8 * 60,
  maxMin: 23 * 60,
  hourPx: 60,
  slot: 15,
};
const y = (hh: number, mm = 0) => 200 + (hh * 60 + mm - g.minMin); // 1px per minute

describe('drag geometry', () => {
  it('snaps to the grid', () => {
    expect(snap(67, 15)).toBe(60);
    expect(snap(68, 15)).toBe(75);
  });

  it('finds the column under the pointer, sticking to the edges', () => {
    expect(columnAt(60, g.cols)).toBe(0);
    expect(columnAt(355, g.cols)).toBe(3);
    expect(columnAt(10, g.cols)).toBe(0);
    expect(columnAt(5000, g.cols)).toBe(6);
  });

  it('moves keeping the grab offset and snapping', () => {
    // grabbed 20 minutes below the item's start
    expect(moveTarget(g, 260, y(14, 27), 60, 20)).toEqual({ dayIndex: 2, startMin: 14 * 60 + 0 });
    expect(moveTarget(g, 260, y(14, 33), 60, 20)).toEqual({ dayIndex: 2, startMin: 14 * 60 + 15 });
  });

  it('clamps inside the visible range', () => {
    expect(moveTarget(g, 60, y(6), 60, 0)).toEqual({ dayIndex: 0, startMin: 8 * 60 });
    expect(moveTarget(g, 60, y(22, 50), 60, 0)).toEqual({ dayIndex: 0, startMin: 22 * 60 });
  });

  it('lets an item run past midnight when the grid shows the whole day', () => {
    const day = { ...g, minMin: 0, maxMin: 1440, cols: g.cols.map((c) => ({ ...c, top: 200 - 8 * 60 })) };
    expect(moveTarget(day, 60, y(23, 30), 60, 0)).toEqual({ dayIndex: 0, startMin: 23 * 60 + 30 });
    expect(moveTarget(day, 60, y(23, 59) + 60, 60, 0)).toEqual({ dayIndex: 0, startMin: 23 * 60 + 45 });
    expect(moveTarget(day, 60, y(5), 60, 0)).toEqual({ dayIndex: 0, startMin: 5 * 60 });
  });

  it('snaps to 5 minutes when asked', () => {
    expect(moveTarget({ ...g, slot: 5 }, 260, y(14, 27), 60, 20)).toEqual({ dayIndex: 2, startMin: 14 * 60 + 5 });
  });

  it('requires the pointer over the grid for unscheduled items', () => {
    expect(moveTarget(g, 60, 150, 60, 0, true)).toBeNull();
    expect(moveTarget(g, 60, y(9), 60, 0, true)).toEqual({ dayIndex: 0, startMin: 9 * 60 });
  });

  it('resizes from the bottom edge with a minimum of one slot', () => {
    expect(resizeTarget(g, y(11, 7), 0, 10 * 60)).toBe(11 * 60 + 0);
    expect(resizeTarget(g, y(9), 0, 10 * 60)).toBe(10 * 60 + 15);
    expect(resizeTarget(g, y(23, 40), 0, 10 * 60)).toBe(23 * 60);
  });
});
