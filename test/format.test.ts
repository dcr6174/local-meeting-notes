import { describe, expect, it } from 'vitest';
import { clock, fileName, normalizeSegments, srtTime, toMarkdown, toSRT, toTXT, wrap } from '../src/format';
import type { Notes } from '../src/notes';

const segments = [
  { start: 0, end: 2.5, text: ' Hello everyone. ' },
  { start: 2.5, end: 2.5, text: 'Second line with a missing end.' },
  { start: 6, end: 3661.25, text: '' },
  { start: 3661.2, end: 3664, text: 'Much later.' },
];

describe('time formatting', () => {
  it('formats SRT and display clocks', () => {
    expect(srtTime(0)).toBe('00:00:00,000');
    expect(srtTime(3723.4567)).toBe('01:02:03,457');
    expect(srtTime(-1)).toBe('00:00:00,000');
    expect(clock(65.9)).toBe('1:05');
    expect(clock(3723)).toBe('1:02:03');
  });
});

describe('transcript export', () => {
  it('normalises segments: drops empty ones and repairs end times', () => {
    const n = normalizeSegments(segments);
    expect(n).toHaveLength(3);
    expect(n[0].text).toBe('Hello everyone.');
    expect(n[1].end).toBeGreaterThan(n[1].start);
  });

  it('writes valid SRT cues', () => {
    expect(toSRT(segments)).toBe(
      '1\n00:00:00,000 --> 00:00:02,500\nHello everyone.\n\n' +
        '2\n00:00:02,500 --> 00:00:04,900\nSecond line with a missing end.\n\n' +
        '3\n01:01:01,200 --> 01:01:04,000\nMuch later.\n'
    );
  });

  it('wraps long subtitle lines', () => {
    expect(wrap('one two three four five six', 9)).toBe('one two\nthree\nfour five\nsix');
  });

  it('writes plain text with and without timestamps', () => {
    expect(toTXT(segments)).toBe('[0:00] Hello everyone.\n[0:02] Second line with a missing end.\n[1:01:01] Much later.\n');
    expect(toTXT(segments, false).split('\n')[0]).toBe('Hello everyone.');
  });
});

describe('markdown export', () => {
  const notes: Notes = {
    summary: [{ text: 'We reviewed the *launch* plan.' }],
    decisions: [{ text: 'Keep the date', speaker: 'Maya' }],
    actions: [
      { id: 'a1', task: 'Fix the sync', owner: 'Arjun', due: 'by Thursday', source: '' },
      { id: 'a2', task: 'Write docs', source: '' },
    ],
    questions: [],
    keywords: ['launch', 'sync'],
  };

  it('renders sections, task lists with owners and due dates, and escapes markdown', () => {
    const md = toMarkdown({ title: 'Weekly sync', date: new Date('2026-12-08T10:00:00Z'), notes, checked: { a1: true }, fictional: true });
    expect(md).toContain('# Weekly sync\n');
    expect(md).toContain('> Sample data: this meeting is fictional.');
    expect(md).toContain('- We reviewed the \\*launch\\* plan.');
    expect(md).toContain('- Keep the date (Maya)');
    expect(md).toContain('- [x] Fix the sync — **Arjun** · due by Thursday');
    expect(md).toContain('- [ ] Write docs\n');
    expect(md).toContain('## Open questions\n\n_No open questions._');
    expect(md).toContain('**Keywords:** launch, sync');
    expect(md).not.toContain('## Transcript');
  });

  it('can append the transcript', () => {
    const md = toMarkdown({ title: 'T', date: new Date(), notes, segments });
    expect(md).toContain('## Transcript\n\n- `0:00` Hello everyone.');
  });

  it('makes safe file names', () => {
    expect(fileName('Sample: Riverbend / sync (fictional)', 'md')).toBe('sample-riverbend-sync-fictional.md');
    expect(fileName('***', 'srt')).toBe('meeting.srt');
  });
});

it('writes a positive millisecond interval for very short cues and bad starts', () => {
  expect(toSRT([{ start: 1, end: 1.0002, text: 'Yes' }])).toContain('00:00:01,000 --> 00:00:01,001');
  expect(toSRT([{ start: NaN, end: 2, text: 'Go' }])).toContain('00:00:00,000 --> 00:00:02,000');
});
