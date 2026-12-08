import { describe, expect, it } from 'vitest';
import { downmix, mergeChunks, planChunks, resampledLength } from '../src/chunks';

describe('resampling math', () => {
  it('computes output lengths', () => {
    expect(resampledLength(48_000, 48_000)).toBe(16_000);
    expect(resampledLength(44_100 * 3, 44_100)).toBe(48_000);
    expect(resampledLength(1, 44_100)).toBe(1);
    expect(resampledLength(0, 44_100)).toBe(0);
  });

  it('downmixes channels by averaging', () => {
    expect(Array.from(downmix([new Float32Array([1, 0.5]), new Float32Array([0, 0.5])]))).toEqual([0.5, 0.5]);
    expect(downmix([]).length).toBe(0);
  });
});

describe('planChunks', () => {
  const sr = 16_000;

  it('uses one chunk for short audio', () => {
    expect(planChunks(10 * sr)).toEqual([{ start: 0, end: 10 * sr, keepStart: 0, keepEnd: 10 * sr }]);
    expect(planChunks(0)).toEqual([]);
  });

  it('overlaps windows by the stride and keeps contiguous, non-overlapping regions', () => {
    const total = 125 * sr;
    const chunks = planChunks(total, sr, 30, 5);
    expect(chunks[0]).toEqual({ start: 0, end: 30 * sr, keepStart: 0, keepEnd: 25 * sr });
    expect(chunks[1].start).toBe(20 * sr);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].keepStart).toBe(chunks[i - 1].keepEnd);
      expect(chunks[i - 1].end - chunks[i].start).toBe(10 * sr);
      expect(chunks[i].end - chunks[i].start).toBeLessThanOrEqual(30 * sr);
    }
    expect(chunks[chunks.length - 1].end).toBe(total);
    expect(chunks[chunks.length - 1].keepEnd).toBe(total);
  });

  it('rejects a stride that leaves no step', () => {
    expect(() => planChunks(100 * sr, sr, 30, 15)).toThrow();
  });
});

describe('mergeChunks', () => {
  it('offsets times and keeps overlapping segments once', () => {
    const sr = 16_000;
    const [a, b] = planChunks(50 * sr, sr, 30, 5);
    const merged = mergeChunks([
      { chunk: a, segments: [{ start: 0, end: 10, text: 'one' }, { start: 22, end: 27, text: 'edge' }, { start: 27, end: 30, text: 'cut' }] },
      // b starts at 20 s: "edge" again at 2–7 s (22–27 absolute), then the full version of the cut segment.
      { chunk: b, segments: [{ start: 2, end: 7, text: 'edge' }, { start: 7, end: 12, text: 'cut but complete' }, { start: 25, end: null, text: ' tail ' }] },
    ]);
    expect(merged.map((s) => s.text)).toEqual(['one', 'edge', 'cut but complete', 'tail']);
    expect(merged[2]).toEqual({ start: 27, end: 32, text: 'cut but complete' });
    expect(merged[3].end).toBe(50);
  });
});
