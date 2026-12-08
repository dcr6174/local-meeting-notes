import { describe, expect, it } from 'vitest';
import { generateNotes } from '../src/notes';
import { cleanTask, detectAction, extractActions, extractDecisions, extractKeywords, extractQuestions, hashId } from '../src/notes/extract';
import { pageRank, similarity, summarize } from '../src/notes/summary';
import { parsePlainTranscript, splitSentences, splitSpeaker, toSentences, type Sentence } from '../src/notes/text';
import { sampleSegments } from '../src/sample';

const sent = (text: string, speaker?: string, index = 0): Sentence => ({ text, speaker, index });
const segs = (...lines: string[]) => lines.map((text, i) => ({ start: i * 5, end: i * 5 + 4, text }));

describe('text', () => {
  it('splits sentences but keeps abbreviations and decimals together', () => {
    expect(splitSentences('Dr. Chen joined at 3.5 hours in. Then we moved on! Did it work? Yes.')).toEqual([
      'Dr. Chen joined at 3.5 hours in.',
      'Then we moved on!',
      'Did it work?',
      'Yes.',
    ]);
  });

  it('reads "Name:" speaker labels but not "Action item:"', () => {
    expect(splitSpeaker('Priya: I will send it.')).toEqual({ speaker: 'Priya', text: 'I will send it.' });
    expect(splitSpeaker('Action item: update the docs')).toEqual({ text: 'Action item: update the docs' });
    expect(splitSpeaker('just a sentence: with a colon')).toEqual({ text: 'just a sentence: with a colon' });
  });

  it('carries a speaker over to unlabelled follow-on segments', () => {
    const s = toSentences(segs('Ana: First point. Second point.', 'Still Ana here.', 'Ben: Hi.'));
    expect(s.map((x) => x.speaker)).toEqual(['Ana', 'Ana', 'Ana', 'Ben']);
    expect(s.map((x) => x.index)).toEqual([0, 1, 2, 3]);
    expect(s[2].start).toBe(5);
  });

  it('parses pasted transcripts with optional [m:ss] timestamps', () => {
    const p = parsePlainTranscript('[0:05] Ana: Hello there.\n\n[1:02:03] Ben: Later on.');
    expect(p[0]).toMatchObject({ start: 5, text: 'Ana: Hello there.' });
    expect(p[1].start).toBe(3723);
  });
});

describe('summary (TextRank)', () => {
  it('similarity is zero without overlap and symmetric with it', () => {
    expect(similarity(['a', 'b'], ['c', 'd'])).toBe(0);
    const ab = similarity(['launch', 'store', 'date'], ['store', 'date', 'moved', 'launch']);
    expect(ab).toBeGreaterThan(0);
    expect(ab).toBeCloseTo(similarity(['store', 'date', 'moved', 'launch'], ['launch', 'store', 'date']));
  });

  it('pageRank scores sum to one and favour the hub node', () => {
    const m = [
      [0, 1, 1, 1],
      [1, 0, 0, 0],
      [1, 0, 0, 0],
      [1, 0, 0, 0],
    ];
    const s = pageRank(m);
    expect(s.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    expect(Math.max(...s)).toBe(s[0]);
  });

  it('returns central sentences in original order and skips filler and questions', () => {
    const sentences = [
      'Okay, sounds good.',
      'The inventory sync drops orders when warehouse stock changes quickly.',
      'Pizza is arriving at noon for the team lunch today.',
      'We will rewrite the inventory sync to use warehouse webhooks so orders stop dropping.',
      'Can the inventory sync handle warehouse stock changes?',
      'Fixing the warehouse inventory sync protects orders during the launch.',
    ].map((t, i) => sent(t, undefined, i));
    const out = summarize(sentences, { count: 2 });
    expect(out).toHaveLength(2);
    expect(out.map((s) => s.index)).toEqual([...out.map((s) => s.index)].sort((a, b) => a - b));
    expect(out.every((s) => /inventory|warehouse/.test(s.text))).toBe(true);
    expect(out.some((s) => s.text.endsWith('?'))).toBe(false);
  });

  it('copes with empty input', () => {
    expect(summarize([])).toEqual([]);
    expect(generateNotes([])).toEqual({ summary: [], decisions: [], actions: [], questions: [], keywords: [] });
  });
});

describe('action items', () => {
  it('detects first-person commitments and uses the speaker as owner', () => {
    const a = detectAction(sent("I'll send the revised budget to finance by Friday.", 'Priya'));
    expect(a).toMatchObject({ owner: 'Priya', due: 'by Friday', task: "I'll send the revised budget to finance by Friday" });
  });

  it('falls back to "Speaker" for an unlabelled "I"', () => {
    expect(detectAction(sent('I will update the onboarding checklist tomorrow.'))?.owner).toBe('Speaker');
  });

  it('assigns requests to the person addressed', () => {
    expect(detectAction(sent('Sam, can you book the meeting room for Tuesday?', 'Ana'))).toMatchObject({ owner: 'Sam', due: 'Tuesday' });
    expect(detectAction(sent('Could you share the slides with the client, Jo?', 'Ana'))?.owner).toBe('Jo');
  });

  it('handles "we", "let\'s", "need to", third person and explicit markers', () => {
    expect(detectAction(sent("Let's review the contract next week."))?.owner).toBe('Team');
    expect(detectAction(sent('We need to renew the SSL certificate before it expires.'))?.owner).toBe('Team');
    expect(detectAction(sent('Then Marco will draft the press release.'))?.owner).toBe('Marco');
    expect(detectAction(sent('TODO: migrate the analytics dashboard.'))?.task).toBe('Migrate the analytics dashboard');
    expect(detectAction(sent('Action item for me: email the venue.', 'Lee'))?.owner).toBe('Lee');
  });

  it('ignores conversation that only looks like a commitment', () => {
    for (const t of ["I'll be honest, the demo was rough.", 'Let me think about that.', 'Yes, I will.', 'Did we ship it?', 'The weather was nice.', 'Support will feel that immediately.']) {
      expect(detectAction(sent(t), new Set(['Ana'])), t).toBeUndefined();
    }
  });

  it('deduplicates repeated items', () => {
    const s = ['I will send the notes today.', 'I will send the notes today.'].map((t, i) => sent(t, 'Ana', i));
    expect(extractActions(s)).toHaveLength(1);
  });

  it('cleans filler and labels from task text', () => {
    expect(cleanTask('Okay, so, action item: update the FAQ page.')).toBe('Update the FAQ page');
    expect(hashId('a')).toBe(hashId('a'));
    expect(hashId('a')).not.toBe(hashId('b'));
  });
});

describe('decisions, questions and keywords', () => {
  it('finds decisions', () => {
    const s = ['We decided to move the launch to June.', "Let's go with the blue logo.", 'Agreed, the old site stays up for a week.', 'I like blue.'].map((t, i) =>
      sent(t, undefined, i)
    );
    expect(extractDecisions(s).map((d) => d.text)).toEqual(['We decided to move the launch to June', "Let's go with the blue logo", 'Agreed, the old site stays up for a week']);
  });

  it('keeps real questions but not requests or filler', () => {
    const s = ['Who owns the vendor contract?', 'Can you send it over?', 'Right?', 'Does that make sense?', 'We shipped.'].map((t, i) => sent(t, undefined, i));
    expect(extractQuestions(s).map((q) => q.text)).toEqual(['Who owns the vendor contract?']);
  });

  it('ranks repeated topics as keywords and ignores speaker names', () => {
    const s = toSentences(
      segs('Ana: The gift card feature is late.', 'Ben: The gift card screens are done.', 'Ana: Gift card codes need testing.', 'Ben: Checkout works.')
    );
    const k = extractKeywords(s);
    expect(k[0]).toBe('gift card');
    expect(k).not.toContain('ana');
  });
});

describe('sample meeting end to end', () => {
  const notes = generateNotes(sampleSegments());

  it('produces every section', () => {
    expect(notes.summary.length).toBeGreaterThanOrEqual(3);
    expect(notes.summary.length).toBeLessThanOrEqual(7);
    expect(notes.decisions.length).toBeGreaterThanOrEqual(3);
    expect(notes.questions.length).toBeGreaterThanOrEqual(3);
    expect(notes.keywords).toContain('inventory sync');
  });

  it('extracts owners and due dates for the key commitments', () => {
    const find = (re: RegExp) => notes.actions.find((a) => re.test(a.task));
    expect(find(/rewrite the sync job/)).toMatchObject({ owner: 'Arjun', due: 'by Thursday' });
    expect(find(/mobile navigation mockups/)).toMatchObject({ owner: 'Lena', due: 'by Wednesday' });
    expect(find(/returns article/)).toMatchObject({ owner: 'Tom', due: 'tomorrow' });
    expect(find(/load test/)).toMatchObject({ owner: 'Maya', due: 'before the end of the week' });
    expect(notes.actions.some((a) => /^Support will/.test(a.task))).toBe(false);
  });
});
