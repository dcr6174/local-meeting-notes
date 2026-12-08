import { extractActions, extractDecisions, extractKeywords, extractQuestions, type ActionItem, type Extracted } from './extract';
import { summarize } from './summary';
import { toSentences, type Segment } from './text';

export type { ActionItem, Extracted } from './extract';
export type { Segment, Sentence } from './text';

export interface Notes {
  summary: Extracted[];
  decisions: Extracted[];
  actions: ActionItem[];
  questions: Extracted[];
  keywords: string[];
}

/** Builds meeting notes from a transcript. Runs synchronously in a few milliseconds for an hour of speech. */
export function generateNotes(segments: Segment[], opts: { summaryCount?: number } = {}): Notes {
  const sentences = toSentences(segments);
  return {
    summary: summarize(sentences, { count: opts.summaryCount }).map((s) => ({ text: s.text, speaker: s.speaker, start: s.start })),
    decisions: extractDecisions(sentences),
    actions: extractActions(sentences),
    questions: extractQuestions(sentences),
    keywords: extractKeywords(sentences),
  };
}
