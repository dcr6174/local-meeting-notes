import { contentTokens, type Sentence } from './text';

/**
 * Sentence similarity from the original TextRank paper (Mihalcea & Tarau, 2004):
 * shared words normalised by the log of the sentence lengths.
 */
export function similarity(a: string[], b: string[]): number {
  if (a.length < 2 || b.length < 2) return 0;
  const setB = new Set(b);
  let shared = 0;
  for (const w of new Set(a)) if (setB.has(w)) shared++;
  if (!shared) return 0;
  return shared / (Math.log(a.length) + Math.log(b.length));
}

/** Weighted PageRank over a dense similarity matrix. Returns one score per node. */
export function pageRank(matrix: number[][], damping = 0.85, iterations = 60, tolerance = 1e-6): number[] {
  const n = matrix.length;
  if (n === 0) return [];
  const outSum = matrix.map((row) => row.reduce((s, v) => s + v, 0));
  let scores = new Array<number>(n).fill(1 / n);
  for (let it = 0; it < iterations; it++) {
    const next = new Array<number>(n).fill((1 - damping) / n);
    for (let j = 0; j < n; j++) {
      if (outSum[j] === 0) {
        // Dangling node: spread its score evenly so the total stays 1.
        for (let i = 0; i < n; i++) next[i] += (damping * scores[j]) / n;
        continue;
      }
      for (let i = 0; i < n; i++) {
        if (matrix[j][i]) next[i] += (damping * scores[j] * matrix[j][i]) / outSum[j];
      }
    }
    const delta = next.reduce((s, v, i) => s + Math.abs(v - scores[i]), 0);
    scores = next;
    if (delta < tolerance) break;
  }
  return scores;
}

export interface SummaryOptions {
  /** Number of sentences to keep. Defaults to roughly 15% of the transcript, between 3 and 7. */
  count?: number;
  /** Sentences with fewer content words are never picked ("Okay, sounds good."). */
  minContentWords?: number;
}

/** Default summary length for a transcript of n sentences. */
export function defaultSummaryLength(n: number): number {
  return Math.max(Math.min(3, n), Math.min(7, Math.ceil(n * 0.15)));
}

/**
 * Extractive summary: rank sentences with TextRank and return the top N
 * in their original order.
 */
export function summarize(sentences: Sentence[], opts: SummaryOptions = {}): Sentence[] {
  const minWords = opts.minContentWords ?? 4;
  const candidates = sentences
    .map((s) => ({ s, tokens: contentTokens(s.text) }))
    .filter((c) => c.tokens.length >= minWords && !c.s.text.trim().endsWith('?'));
  if (!candidates.length) return [];
  const count = Math.min(candidates.length, opts.count ?? defaultSummaryLength(sentences.length));
  const matrix = candidates.map((a, i) => candidates.map((b, j) => (i === j ? 0 : similarity(a.tokens, b.tokens))));
  const scores = pageRank(matrix);
  return candidates
    .map((c, i) => ({ s: c.s, score: scores[i] }))
    .sort((x, y) => y.score - x.score || x.s.index - y.s.index)
    .slice(0, count)
    .map((x) => x.s)
    .sort((a, b) => a.index - b.index);
}
