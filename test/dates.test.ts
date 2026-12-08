import { describe, expect, it } from 'vitest';
import { extractDue, resolveDue } from '../src/notes/dates';

// Tuesday 8 December 2026
const ref = new Date(2026, 11, 8);

describe('extractDue', () => {
  it.each([
    ['I will send it by Friday.', 'by Friday'],
    ['Can we meet next Monday morning?', 'next Monday morning'],
    ['I will do it tomorrow.', 'tomorrow'],
    ['Finish this today please.', 'today'],
    ['Have it done by the end of the week.', 'by the end of the week'],
    ['Send it EOD.', 'EOD'],
    ['Ship by March 3rd.', 'by March 3rd'],
    ['Due on 14 February.', 'on 14 February'],
    ['Book it before the 15th.', 'before the 15th'],
    ['Pay by 12/03.', 'by 12/03'],
    ['We launch in June.', 'in June'],
    ['Wrap up within two weeks.', 'within two weeks'],
    ['Please fix ASAP.', 'ASAP'],
  ])('%s → %s', (text, phrase) => {
    expect(extractDue(text)).toBe(phrase);
  });

  it('returns undefined when there is no date, including "may" as a verb', () => {
    expect(extractDue('We may need more time.')).toBeUndefined();
    expect(extractDue('Let us review the design.')).toBeUndefined();
  });
});

describe('resolveDue', () => {
  it('resolves relative days and weekdays against the meeting date', () => {
    expect(resolveDue('today', ref)).toBe('2026-12-08');
    expect(resolveDue('tomorrow', ref)).toBe('2026-12-09');
    expect(resolveDue('by Friday', ref)).toBe('2026-12-11');
    expect(resolveDue('Tuesday', ref)).toBe('2026-12-15');
    expect(resolveDue('next Friday', ref)).toBe('2026-12-18');
    expect(resolveDue('by the end of the week', ref)).toBe('2026-12-11');
  });

  it('resolves calendar dates, rolling into next year when needed', () => {
    expect(resolveDue('by December 20th', ref)).toBe('2026-12-20');
    expect(resolveDue('by March 3rd', ref)).toBe('2027-03-03');
    expect(resolveDue('before the 15th', ref)).toBe('2026-12-15');
    expect(resolveDue('before the 2nd', ref)).toBe('2027-01-02');
    expect(resolveDue('ASAP', ref)).toBeUndefined();
  });
});
