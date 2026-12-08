/** Text helpers shared by the notes pipeline. Pure: no DOM, no globals. */

export interface Segment {
  /** Seconds from the start of the recording. */
  start: number;
  /** Seconds from the start of the recording. */
  end: number;
  text: string;
}

export interface Sentence {
  text: string;
  /** Speaker name taken from a "Name:" prefix, if any. */
  speaker?: string;
  /** Start time of the segment the sentence came from. */
  start?: number;
  /** Position in the transcript, used to restore original order. */
  index: number;
}

const ABBREVIATIONS = ['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'e.g', 'i.e', 'approx', 'inc', 'ltd', 'no', 'fig'];

/** Matches "Maya:" or "Dr. Chen:" style speaker labels at the start of a line. */
const SPEAKER_RE = /^\s*([A-Z][A-Za-z.'-]*(?: [A-Z][A-Za-z.'-]*){0,2}):\s+/;
const NOT_SPEAKERS = new Set(['Note', 'Action item', 'Action', 'Todo', 'TODO', 'Decision', 'Question', 'Update', 'Agenda', 'Re', 'Summary', 'Next steps', 'Fyi', 'FYI', 'PS', 'Http', 'Https']);

/** Splits a "Name: text" line. Labels like "Action item:" are not treated as speakers. */
export function splitSpeaker(line: string): { speaker?: string; text: string } {
  const m = SPEAKER_RE.exec(line);
  if (!m || NOT_SPEAKERS.has(m[1])) return { text: line.trim() };
  return { speaker: m[1], text: line.slice(m[0].length).trim() };
}

/** Splits text into sentences, keeping abbreviations and decimals intact. */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return out;
  let startIdx = 0;
  const re = /([.!?…]+)["')\]]*(\s+|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) {
    const end = m.index + m[0].length;
    const before = clean.slice(startIdx, m.index);
    const lastWord = (before.split(' ').pop() ?? '').toLowerCase();
    const next = clean.slice(end, end + 1);
    const isAbbrev = m[1] === '.' && (ABBREVIATIONS.includes(lastWord.replace(/\.$/, '')) || /^[a-z]$/.test(lastWord));
    const nextLower = next !== '' && /[a-z]/.test(next);
    if ((isAbbrev || (m[1] === '.' && nextLower)) && m.index + m[0].length < clean.length) continue;
    const s = clean.slice(startIdx, end).trim();
    if (s) out.push(s);
    startIdx = end;
  }
  const rest = clean.slice(startIdx).trim();
  if (rest) out.push(rest);
  return out;
}

/**
 * Turns timestamped segments (or plain lines) into sentences with speaker and time.
 * A speaker label carries over to following segments that have no label of their own,
 * because one person's turn is often split across several Whisper segments.
 */
export function toSentences(segments: Segment[]): Sentence[] {
  const out: Sentence[] = [];
  let speaker: string | undefined;
  for (const seg of segments) {
    for (const line of seg.text.split(/\n+/)) {
      if (!line.trim()) continue;
      const parsed = splitSpeaker(line);
      if (parsed.speaker) speaker = parsed.speaker;
      for (const s of splitSentences(parsed.text)) {
        out.push({ text: s, speaker, start: seg.start, index: out.length });
      }
    }
  }
  return out;
}

/** Parses pasted plain text ("Name: text" per line, optional [m:ss] prefix) into segments. */
export function parsePlainTranscript(text: string): Segment[] {
  const segs: Segment[] = [];
  let t = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const ts = /^\[?(\d{1,2}):(\d{2})(?::(\d{2}))?\]?\s+/.exec(line);
    let body = line;
    let start = t;
    if (ts) {
      start = ts[3] !== undefined ? +ts[1] * 3600 + +ts[2] * 60 + +ts[3] : +ts[1] * 60 + +ts[2];
      body = line.slice(ts[0].length);
    }
    const words = body.split(/\s+/).length;
    const end = start + Math.max(1.5, words / 2.6);
    segs.push({ start, end, text: body });
    t = end;
  }
  for (let i = 0; i < segs.length - 1; i++) {
    if (segs[i].end > segs[i + 1].start && segs[i + 1].start > segs[i].start) segs[i].end = segs[i + 1].start;
  }
  return segs;
}

export const STOPWORDS = new Set(
  `a about above after again against all also am an and any are aren't as at be because been before being below between both but by
  can can't cannot could couldn't did didn't do does doesn't doing don't down during each few for from further get got gonna had hadn't
  has hasn't have haven't having he he'd he'll he's her here here's hers herself him himself his how how's i i'd i'll i'm i've if in into
  is isn't it it's its itself just let's like me more most mustn't my myself no nor not of off on once only or other ought our ours
  ourselves out over own really right same shan't she she'd she'll she's should shouldn't so some such than that that's the their theirs
  them themselves then there there's these they they'd they'll they're they've this those through to too um uh under until up us very
  was wasn't we we'd we'll we're we've were weren't what what's when when's where where's which while who who's whom why why's will with
  won't would wouldn't yeah yes you you'd you'll you're you've your yours yourself yourselves okay ok sure think thing things know mean
  actually maybe going want one two lot kind sort well good great thanks thank sounds probably need needs make also quick bit still
  something anything everything everyone anyone via per lets let`.split(/\s+/)
);

/** Lowercase word tokens with apostrophes normalised. */
export function words(text: string): string[] {
  return text.toLowerCase().replace(/[’‘]/g, "'").match(/[a-z0-9][a-z0-9'-]*/g) ?? [];
}

/** Very light stemmer: enough to group "launch", "launches", "launched", "launching". */
export function stem(w: string): string {
  if (w.length <= 4) return w;
  return w
    .replace(/'s$/, '')
    .replace(/(ies)$/, 'y')
    .replace(/(ing|ed|es|s)$/, '')
    .replace(/(.)\1$/, '$1');
}

/** Content tokens: stopwords removed, numbers kept, stemmed. */
export function contentTokens(text: string): string[] {
  return words(text)
    .filter((w) => !STOPWORDS.has(w) && w.length > 1)
    .map(stem);
}
