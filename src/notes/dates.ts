/** Due-date phrase extraction ("by Friday", "tomorrow", "end of the week") and resolution. Pure. */

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY_RE = '(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?';
const ORD = '(?:\\d{1,2})(?:st|nd|rd|th)?';

const PATTERNS: RegExp[] = [
  // "by the end of the week", "end of day", "EOD"
  new RegExp(`\\b(?:by |before |until )?(?:the )?end of (?:the |this |next )?(?:day|week|month|quarter|sprint|year)\\b`, 'i'),
  /\b(?:by )?(?:eod|eow|cob)\b/i,
  // "by March 3rd", "on 3 March", "before the 15th", "by 12/03"
  new RegExp(`\\b(?:by|before|on|until|due) (?:the )?(?:${MONTH_RE}\\.? ${ORD}|${ORD} (?:of )?${MONTH_RE})\\b`, 'i'),
  new RegExp(`\\b(?:by|before|on|until|due) (?:the )?${ORD}(?= |$|[.,;!?])`, 'i'),
  /\b(?:by|before|on|until|due) \d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/i,
  new RegExp(`\\b(?:by|before|until|due|in) (?:early |mid-?|late |the end of )?${MONTH_RE}\\b`, 'i'),
  // weekdays: "by Friday", "next Monday", "on Tuesday", "this Thursday"
  new RegExp(`\\b(?:(?:by|before|until|on|due) )?(?:(?:next|this|coming) )?${DAY_RE}\\b(?: (?:morning|afternoon|evening|night))?`, 'i'),
  /\b(?:by |before )?(?:today|tonight|tomorrow|this (?:morning|afternoon|evening)|(?:the )?day after tomorrow)\b/i,
  /\b(?:by |before |within )?(?:next|this|the coming) (?:week|month|quarter|sprint)\b/i,
  /\bwithin (?:a|one|two|three|\d+) (?:days?|weeks?|hours?)\b/i,
  /\b(?:asap|as soon as possible)\b/i,
];

/** Finds the first due-date phrase in a sentence, e.g. "by Friday" or "tomorrow". */
export function extractDue(text: string): string | undefined {
  let best: { phrase: string; index: number; len: number } | undefined;
  for (const re of PATTERNS) {
    const m = re.exec(text);
    if (!m) continue;
    const phrase = m[0];
    // "May I ask" / "may be" are not dates.
    if (/^(?:in |by )?may$/i.test(phrase) && !/\b(?:in|by|before|until|due) may\b/i.test(text)) continue;
    if (/^(?:sat|sun|wed|mon|fri)$/i.test(phrase)) continue;
    if (!best || m.index < best.index || (m.index === best.index && phrase.length > best.len)) {
      best = { phrase, index: m.index, len: phrase.length };
    }
  }
  return best ? normalizePhrase(best.phrase) : undefined;
}

function normalizePhrase(p: string): string {
  return p
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b(eod|eow|cob|asap)\b/gi, (w) => w.toUpperCase())
    .replace(new RegExp(`\\b${DAY_RE}\\b|\\b${MONTH_RE}\\b`, 'gi'), (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
}

function addDays(d: Date, n: number): Date {
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  r.setDate(r.getDate() + n);
  return r;
}

function weekdayIndex(word: string): number {
  const w = word.toLowerCase().slice(0, 3);
  return WEEKDAYS.findIndex((d) => d.startsWith(w));
}

function monthIndex(word: string): number {
  const w = word.toLowerCase().slice(0, 3);
  return MONTHS.findIndex((m) => m.startsWith(w));
}

/** Formats a date as YYYY-MM-DD in local time. */
export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Resolves a due phrase against the meeting date. Returns YYYY-MM-DD,
 * or undefined when the phrase is vague ("ASAP", "next month").
 * Weekday rule: "Friday" is the first Friday after the meeting day (a week on if the meeting is on a Friday);
 * "next Friday" is seven days after that.
 */
export function resolveDue(phrase: string, ref: Date): string | undefined {
  const p = phrase.toLowerCase();
  if (/day after tomorrow/.test(p)) return isoDate(addDays(ref, 2));
  if (/\btomorrow\b/.test(p)) return isoDate(addDays(ref, 1));
  if (/\b(today|tonight|eod|cob|end of (the )?day|this (morning|afternoon|evening))\b/.test(p)) return isoDate(ref);
  if (/\b(eow|end of (the |this )?week)\b/.test(p)) return isoDate(addDays(ref, (5 - ref.getDay() + 7) % 7));
  if (/end of (the |this )?month/.test(p)) return isoDate(new Date(ref.getFullYear(), ref.getMonth() + 1, 0));
  const day = new RegExp(`\\b(next |this |coming )?(${DAY_RE})\\b`).exec(p);
  if (day) {
    const target = weekdayIndex(day[2]);
    let diff = (target - ref.getDay() + 7) % 7 || 7;
    // "next Friday" is read as the Friday of the following week.
    if (day[1]?.trim() === 'next') diff += 7;
    return isoDate(addDays(ref, diff));
  }
  const md = new RegExp(`(${MONTH_RE})\\.? (\\d{1,2})|(\\d{1,2})(?:st|nd|rd|th)? (?:of )?(${MONTH_RE})`).exec(p);
  if (md) {
    const month = monthIndex(md[1] ?? md[4]);
    const date = Number(md[2] ?? md[3]);
    let year = ref.getFullYear();
    if (new Date(year, month, date) < addDays(ref, 0)) year++;
    return isoDate(new Date(year, month, date));
  }
  const ord = /\bthe (\d{1,2})(?:st|nd|rd|th)?\b/.exec(p);
  if (ord) {
    const date = Number(ord[1]);
    let d = new Date(ref.getFullYear(), ref.getMonth(), date);
    if (d < addDays(ref, 0)) d = new Date(ref.getFullYear(), ref.getMonth() + 1, date);
    return isoDate(d);
  }
  return undefined;
}
