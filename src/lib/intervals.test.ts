import { clip, expand, insert, intersect, normalize, overlaps, subtract, totalLength, type Interval } from './intervals';

const iv = (start: number, end: number): Interval => ({ start, end });

describe('intervals', () => {
  it('normalize sorts, merges overlapping and touching, drops empty', () => {
    expect(normalize([iv(5, 8), iv(1, 3), iv(3, 4), iv(7, 10), iv(12, 12)])).toEqual([iv(1, 4), iv(5, 10)]);
  });

  it('subtract', () => {
    expect(subtract([iv(0, 10)], [iv(2, 3), iv(5, 7)])).toEqual([iv(0, 2), iv(3, 5), iv(7, 10)]);
    expect(subtract([iv(0, 10)], [iv(-5, 20)])).toEqual([]);
    expect(subtract([iv(0, 10)], [])).toEqual([iv(0, 10)]);
    expect(subtract([iv(0, 4), iv(6, 10)], [iv(3, 7)])).toEqual([iv(0, 3), iv(7, 10)]);
    expect(subtract([iv(0, 4), iv(6, 10)], [iv(-2, -1), iv(11, 12)])).toEqual([iv(0, 4), iv(6, 10)]);
    expect(subtract([iv(0, 10), iv(20, 30)], [iv(5, 25)])).toEqual([iv(0, 5), iv(25, 30)]);
  });

  it('intersect', () => {
    expect(intersect([iv(0, 5), iv(10, 15)], [iv(3, 12)])).toEqual([iv(3, 5), iv(10, 12)]);
    expect(intersect([iv(0, 5)], [iv(5, 10)])).toEqual([]);
  });

  it('clip / insert / expand / overlaps / totalLength', () => {
    expect(clip([iv(0, 10), iv(20, 30)], 5, 25)).toEqual([iv(5, 10), iv(20, 25)]);
    expect(insert([iv(0, 2), iv(5, 6)], iv(2, 5))).toEqual([iv(0, 6)]);
    expect(expand([iv(10, 20)], 5)).toEqual([iv(5, 25)]);
    expect(expand([iv(10, 20), iv(30, 40)], 5)).toEqual([iv(5, 45)]);
    expect(overlaps(iv(0, 5), iv(5, 6))).toBe(false);
    expect(overlaps(iv(0, 5), iv(4, 6))).toBe(true);
    expect(totalLength([iv(0, 5), iv(10, 12)])).toBe(7);
  });

  it('subtract is consistent with a brute-force check (random)', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let n = 0; n < 200; n++) {
      const mk = () => normalize(Array.from({ length: 1 + Math.floor(rnd() * 5) }, () => {
        const s = Math.floor(rnd() * 100);
        return iv(s, s + 1 + Math.floor(rnd() * 20));
      }));
      const a = mk();
      const b = mk();
      const r = subtract(a, b);
      for (let x = 0; x < 130; x++) {
        const inA = a.some((i) => x >= i.start && x < i.end);
        const inB = b.some((i) => x >= i.start && x < i.end);
        const inR = r.some((i) => x >= i.start && x < i.end);
        expect(inR).toBe(inA && !inB);
      }
    }
  });
});
