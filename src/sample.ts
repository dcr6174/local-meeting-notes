import type { Segment } from './notes';

/**
 * A FICTIONAL meeting used by "Try a sample". The company, people and numbers are made up.
 * It is text, not audio, so the notes pipeline can be shown without downloading a model.
 */
export const SAMPLE_TITLE = 'Sample: Riverbend Bikes site relaunch sync (fictional)';

const LINES: [string, string][] = [
  ['Maya', "Okay, let's get started. This is the weekly sync for the Riverbend Bikes website relaunch, and we have about thirty minutes."],
  ['Maya', 'The big question today is whether we can still launch the new store on the fourteenth of next month.'],
  ['Arjun', 'From the engineering side the checkout rewrite is mostly done. The payment integration passed testing in staging yesterday.'],
  ['Arjun', 'The remaining risk is the inventory sync with the warehouse system, which still drops orders when stock changes quickly.'],
  ['Lena', 'Design is in good shape. The product pages and the new size guide are finished, but the mobile navigation still needs one more round of review.'],
  ['Maya', 'How many orders did the inventory sync drop in the last test run?'],
  ['Arjun', 'About three in two hundred, so roughly one and a half percent. That is too many for launch.'],
  ['Tom', 'Support will feel that immediately. Every dropped order turns into an angry email and a refund.'],
  ['Arjun', "I'll rewrite the sync job to use the warehouse webhook instead of polling, and I can have a fix ready by Thursday."],
  ['Maya', 'Good. After some back and forth last week, we decided to keep the launch date and cut the gift card feature from the first release.'],
  ['Lena', 'That works for design. The gift card screens can ship in the second release without changes.'],
  ['Maya', 'Lena, can you send the final mobile navigation mockups to Arjun by Wednesday?'],
  ['Lena', 'Yes, I will. I also need to check the colour contrast on the sale badges, because they failed the accessibility audit.'],
  ['Tom', 'On the support side we need to update the help centre articles about returns and sizing before launch.'],
  ['Tom', "I'll draft the new returns article tomorrow and share it in the channel for review."],
  ['Maya', 'What about the email announcement? Do we know who owns the newsletter copy this time?'],
  ['Tom', 'Marketing usually does it, but they are short on people this month.'],
  ['Maya', "Then let's go with a short announcement written by us, and marketing only does the final edit."],
  ['Arjun', 'Should we run a soft launch for existing customers first, or open the store to everyone on day one?'],
  ['Maya', 'Good question. We agreed to do a three day soft launch for newsletter subscribers before the public launch.'],
  ['Maya', 'Action item for me: book the load test with the hosting provider before the end of the week.'],
  ['Lena', 'Is the photography for the new commuter range going to arrive in time for the product pages?'],
  ['Maya', 'I will chase the photographer today and report back on Friday.'],
  ['Tom', 'One more thing. We have to decide how long the old store stays online as a fallback.'],
  ['Arjun', 'Keeping the old store running for two weeks after launch costs very little and gives us a safe rollback.'],
  ['Maya', 'Agreed, the old store stays online for two weeks after launch as a fallback.'],
  ['Maya', "Okay, that is everything. Thanks everyone, and let's check the inventory sync fix together next Monday."],
];

/** Builds timestamped segments from the lines, at a natural speaking pace. */
export function sampleSegments(): Segment[] {
  const segs: Segment[] = [];
  let t = 1.2;
  for (const [speaker, text] of LINES) {
    const duration = Math.round((text.split(/\s+/).length / 2.5) * 10) / 10;
    segs.push({ start: Math.round(t * 10) / 10, end: Math.round((t + duration) * 10) / 10, text: `${speaker}: ${text}` });
    t += duration + 0.6;
  }
  return segs;
}
