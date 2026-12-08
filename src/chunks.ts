/** Pure audio math: resampling sizes, downmixing, chunk planning and merging. No Web Audio here. */
import type { Segment } from './notes';

export const SAMPLE_RATE = 16_000;

/** Number of output samples when resampling `length` samples from one rate to another. */
export function resampledLength(length: number, fromRate: number, toRate = SAMPLE_RATE): number {
  if (length <= 0 || fromRate <= 0) return 0;
  return Math.ceil((length * toRate) / fromRate);
}

/** Averages channels into one. */
export function downmix(channels: Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return channels[0];
  const n = Math.min(...channels.map((c) => c.length));
  const out = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < n; i++) out[i] += c[i] / channels.length;
  return out;
}

export interface Chunk {
  /** Sample range sent to the model. */
  start: number;
  end: number;
  /** Sample range whose segments are kept; neighbouring keep ranges touch exactly. */
  keepStart: number;
  keepEnd: number;
}

/**
 * Splits audio into overlapping windows for Whisper (which sees 30 s at a time).
 * Each window overlaps its neighbours by `strideSec` on both sides; only the middle part of
 * every window is kept, so words cut at a window edge are taken from the neighbour instead.
 */
export function planChunks(totalSamples: number, sampleRate = SAMPLE_RATE, chunkSec = 30, strideSec = 5): Chunk[] {
  if (totalSamples <= 0) return [];
  const size = Math.round(chunkSec * sampleRate);
  const stride = Math.round(strideSec * sampleRate);
  if (stride * 2 >= size) throw new Error('stride must be less than half the chunk length');
  if (totalSamples <= size) return [{ start: 0, end: totalSamples, keepStart: 0, keepEnd: totalSamples }];
  const step = size - 2 * stride;
  const chunks: Chunk[] = [];
  for (let start = 0; ; start += step) {
    const end = Math.min(start + size, totalSamples);
    const last = end >= totalSamples;
    chunks.push({ start, end, keepStart: start === 0 ? 0 : start + stride, keepEnd: last ? totalSamples : end - stride });
    if (last) break;
  }
  return chunks;
}

export interface ChunkResult {
  chunk: Chunk;
  /** Segments with times relative to the chunk start, in seconds. A null end means "until the chunk ends". */
  segments: { start: number; end: number | null; text: string }[];
}

/** Puts chunk results on one timeline and keeps each segment once, by its midpoint. */
export function mergeChunks(results: ChunkResult[], sampleRate = SAMPLE_RATE): Segment[] {
  const out: Segment[] = [];
  for (const { chunk, segments } of results) {
    const offset = chunk.start / sampleRate;
    const keepStart = chunk.keepStart / sampleRate;
    const keepEnd = chunk.keepEnd / sampleRate;
    for (const s of segments) {
      const text = s.text.trim();
      if (!text) continue;
      const start = offset + s.start;
      const end = s.end == null ? chunk.end / sampleRate : offset + s.end;
      const mid = (start + end) / 2;
      if (mid < keepStart || mid >= keepEnd) continue;
      const prev = out[out.length - 1];
      if (prev && prev.text === text && start - prev.end < 1) continue;
      out.push({ start: round(start), end: round(Math.max(end, start)), text });
    }
  }
  return out;
}

const round = (n: number) => Math.round(n * 100) / 100;
