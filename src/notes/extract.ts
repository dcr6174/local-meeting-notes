import { extractDue } from './dates';
import { contentTokens, STOPWORDS, words, type Sentence } from './text';

export interface ActionItem {
  id: string;
  task: string;
  /** Speaker name, an addressed person, "Speaker" for an unlabelled "I", "Team" for "we", or undefined. */
  owner?: string;
  due?: string;
  /** The sentence the item came from. */
  source: string;
  start?: number;
}

export interface Extracted {
  text: string;
  speaker?: string;
  start?: number;
}

/** Short, stable id for a string (FNV-1a), used to remember checkbox state. */
export function hashId(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

const norm = (t: string) => t.replace(/[’‘]/g, "'");

const FIRST_PERSON = /\b(?:i'll|i will|i'm going to|i am going to|i can take|i'll take|let me|i need to|i have to|i'm on it|i'll handle|i can do)\b/i;
const TEAM = /\b(?:we'll|we will|we need to|we have to|we must|we're going to|we should|let's)\b/i;
const REQUEST = /\b(?:can|could|would|will) you\b|\bplease\b/i;
const OBLIGATION = /\b(?:need(?:s)? to|ha(?:ve|s) to|must|should|is going to|are going to)\b/i;
const MARKER = /\b(?:action items?|to-?do|todo|follow[- ]up|next steps?|assign(?:ed)? to|owner is)\b/i;
const THIRD_PERSON = /\b([A-Z][a-z]+) (?:will|'ll|is going to|is gonna|can take|has to|needs to|to (?:send|share|draft|review|update|check|follow))\b/;
const ADDRESSED = /^(?:(?:[Oo]k(?:ay)?|[Ss]o|[Aa]nd|[Aa]lso|[Uu]m|[Rr]ight),?\s+)*([A-Z][a-z]+),\s+(?:can|could|would|will) you\b|\b(?:[Cc]an|[Cc]ould|[Ww]ould|[Ww]ill) you\b[^?]*,\s*([A-Z][a-z]+)\s*[?.!]?$/;

/** Phrases that look like commitments but are just conversation. */
const FALSE_POSITIVE = /\b(?:i'll be honest|i will say|let me (?:think|see|be clear|ask|check if|know)|let's see|we'll see|i'll admit|you know what|let me just say|let's be honest|let's (?:start|begin|wrap up|kick off|move on|get started)|i should (?:say|mention|add)|i have to (?:say|admit))\b/i;
const DECISION = /^agreed\b[,:;\s]|\b(?:we(?:'ve| have)? decided|decided to|decision is|final decision|we(?:'ve| have)? agreed|agreed (?:to|on|that)|we're agreed|let's go with|we'll go with|we're going (?:to go )?with|going with|settled on|we'll stick with|let's stick with|approved|signed off on|consensus is)\b/i;
const NON_NAMES = new Set(['I', 'We', 'You', 'They', 'He', 'She', 'It', 'That', 'This', 'There', 'Someone', 'Everyone', 'Nobody', 'Who', 'What', 'Which', 'Okay', 'So', 'And', 'But', 'Then', 'Also', 'Maybe', 'Yes', 'No', 'Right', 'Great', 'Sure', 'Thanks', 'Well', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Today', 'Tomorrow', 'Design', 'Marketing', 'Engineering', 'Legal', 'Sales', 'Support', 'Finance', 'Ops', 'Product']);

/** True if the sentence is a decision rather than a task. */
export function isDecision(text: string): boolean {
  return DECISION.test(norm(text)) && words(text).length >= 4;
}

/** True if the sentence is a question. */
export function isQuestion(text: string): boolean {
  return /\?["')\]]*\s*$/.test(text.trim());
}

/** Cleans a sentence into a task line: strips fillers and labels, trims punctuation. */
export function cleanTask(text: string): string {
  let t = norm(text).trim();
  t = t.replace(/^(?:(?:ok(?:ay)?|so|and|also|alright|right|um|uh|yes|yeah|great|cool|then|well|good|thanks(?: everyone| all)?|thank you(?: all)?)[,\s]+)+/i, '');
  t = t.replace(/^(?:action items?|to-?do|todo|next steps?|follow[- ]up)\s*(?:[:\-–—]|is|for\b[^:]*:)?\s*/i, '');
  t = t.replace(/[.!…]+$/, '').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

/** A "Name will…" match, ignoring sentence-initial words like "Support will…" unless they are known speakers. */
function thirdPersonName(t: string, known: Set<string>): string | undefined {
  const m = THIRD_PERSON.exec(t);
  if (!m || NON_NAMES.has(m[1])) return undefined;
  if (m.index === 0 && known.size > 0 && !known.has(m[1])) return undefined;
  return m[1];
}

function guessOwner(text: string, speaker: string | undefined, known: Set<string>): string | undefined {
  const t = norm(text);
  const addressed = ADDRESSED.exec(t);
  if (addressed) {
    const name = addressed[1] ?? addressed[2];
    if (name && !NON_NAMES.has(name)) return name;
  }
  const third = thirdPersonName(t, known);
  if (third) return third;
  const owner = /\b(?:assign(?:ed)? to|owner is|owner:)\s+([A-Z][a-z]+)/.exec(t);
  if (owner && !NON_NAMES.has(owner[1])) return owner[1];
  if (MARKER.test(t) && /\bfor me\b|\bmine\b/i.test(t)) return speaker ?? 'Speaker';
  if (FIRST_PERSON.test(t) || /^(?:i|i'll|i'm)\b/i.test(t)) return speaker ?? 'Speaker';
  if (TEAM.test(t)) return 'Team';
  return undefined;
}

/**
 * Rule-based action item detection. A sentence is an action item when it states a commitment
 * ("I'll…", "we will…", "Priya will…"), a request ("can you…"), an obligation ("need to…"),
 * an explicit marker ("action item", "todo") or a commitment-like sentence with a due date.
 */
export function detectAction(s: Sentence, knownSpeakers: Set<string> = new Set()): ActionItem | undefined {
  const t = norm(s.text);
  if (words(t).length < 3 || FALSE_POSITIVE.test(t)) return undefined;
  const question = isQuestion(t);
  const request = REQUEST.test(t);
  const due = extractDue(t);
  const marker = MARKER.test(t);
  if (question && !request && !marker) return undefined;
  // Past tense reports ("I sent it yesterday") are status, not tasks.
  if (/\b(?:i|we) (?:already|just) \w+ed\b/i.test(t) && !marker) return undefined;
  const commitment = FIRST_PERSON.test(t) || !!thirdPersonName(t, knownSpeakers) || (TEAM.test(t) && !isDecision(t));
  const obligation = OBLIGATION.test(t);
  const hasVerbAndDue = !!due && /\b(?:send|share|draft|write|review|update|finish|ship|deliver|book|schedule|call|email|fix|prepare|submit|post|check|test|confirm|get|set up|follow up|circulate|publish)\b/i.test(t);
  if (!(commitment || request || obligation || marker || hasVerbAndDue)) return undefined;
  const task = cleanTask(t);
  // "Yes, I will." agrees to something said before; the request itself is the item.
  if (words(task).length < 3) return undefined;
  return {
    id: hashId(task.toLowerCase()),
    task,
    owner: guessOwner(t, s.speaker, knownSpeakers),
    due,
    source: s.text,
    start: s.start,
  };
}

export function extractActions(sentences: Sentence[]): ActionItem[] {
  const seen = new Set<string>();
  const known = new Set(sentences.map((s) => s.speaker).filter(Boolean) as string[]);
  const out: ActionItem[] = [];
  for (const s of sentences) {
    const a = detectAction(s, known);
    if (a && !seen.has(a.id)) {
      seen.add(a.id);
      out.push(a);
    }
  }
  return out;
}

export function extractDecisions(sentences: Sentence[]): Extracted[] {
  return sentences
    .filter((s) => !isQuestion(s.text) && isDecision(s.text))
    .map((s) => ({ text: cleanTask(s.text), speaker: s.speaker, start: s.start }));
}

/** Questions worth following up: real questions, not action requests or filler like "Right?". */
export function extractQuestions(sentences: Sentence[]): Extracted[] {
  return sentences
    .filter((s) => isQuestion(s.text) && words(s.text).length >= 4 && !REQUEST.test(norm(s.text)))
    .filter((s) => !/^(?:(?:ok(?:ay)?|so|right|yeah),?\s+)?(?:does that (?:make sense|work|sound good)|sound good|right|okay|make sense|everyone good|any questions|anything else)\b/i.test(s.text.trim()))
    .map((s) => ({ text: s.text.trim(), speaker: s.speaker, start: s.start }));
}

/**
 * Keywords by frequency of content words and repeated two-word phrases,
 * ignoring speaker names.
 */
export function extractKeywords(sentences: Sentence[], limit = 8): string[] {
  const speakerNames = new Set(sentences.map((s) => s.speaker?.toLowerCase()).filter(Boolean) as string[]);
  const counts = new Map<string, { n: number; label: string }>();
  const bump = (key: string, label: string) => {
    const c = counts.get(key);
    if (c) c.n += 1;
    else counts.set(key, { n: 1, label });
  };
  for (const s of sentences) {
    const ws = words(s.text).filter((w) => !speakerNames.has(w) && !/^\d+$/.test(w));
    const stems = ws.map((w) => (STOPWORDS.has(w) || w.length < 3 ? '' : contentTokens(w)[0] ?? ''));
    for (let i = 0; i < ws.length; i++) {
      if (!stems[i]) continue;
      bump(stems[i], ws[i]);
      if (i + 1 < ws.length && stems[i + 1]) bump(`${stems[i]} ${stems[i + 1]}`, `${ws[i]} ${ws[i + 1]}`);
    }
  }
  const scored = [...counts.entries()]
    .map(([key, v]) => ({ key, label: v.label, score: key.includes(' ') ? (v.n >= 2 ? v.n * 2.2 : 0) : v.n }))
    .filter((x) => x.score >= 2)
    .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  const out: { key: string; label: string }[] = [];
  for (const x of scored) {
    if (out.length >= limit) break;
    const parts = x.key.split(' ');
    // Skip a word already covered by a chosen phrase, and a phrase whose words are both already chosen.
    if (parts.length === 1 && out.some((o) => o.key.split(' ').includes(x.key))) continue;
    if (parts.length === 2 && parts.every((p) => out.some((o) => o.key === p))) continue;
    out.push(x);
  }
  return out.map((o) => o.label);
}
