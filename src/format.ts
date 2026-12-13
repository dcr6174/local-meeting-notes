import type { Notes, Segment } from './notes';

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** SRT timestamp: 01:02:03,456 */
export function srtTime(seconds: number): string {
  const ms = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : 0;
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

/** Short clock for display: 0:05, 12:34, 1:02:03 */
export function clock(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Drops empty segments and makes every end time later than its start. */
export function normalizeSegments(segments: Segment[]): Segment[] {
  const segs = segments.filter((s) => s.text.trim()).map((s) => ({ ...s, start: Number.isFinite(s.start) ? Math.max(0, s.start) : 0, text: s.text.trim() }));
  return segs.map((s, i) => {
    const next = segs[i + 1];
    // A missing end gets a reading-pace estimate, cut short by the next segment.
    const estimate = s.start + Math.max(1, s.text.split(/\s+/).length / 2.5);
    let end = Number.isFinite(s.end) && s.end > s.start ? s.end : estimate;
    if (next && end > next.start && next.start > s.start) end = next.start;
    // Two distinct times can round to the same millisecond in SubRip.
    if (Math.round(end * 1000) <= Math.round(s.start * 1000)) end = (Math.round(s.start * 1000) + 1) / 1000;
    return { ...s, end };
  });
}

/** SubRip subtitles. Lines are wrapped at about 42 characters, two lines per cue at most per wrap. */
export function toSRT(segments: Segment[]): string {
  return normalizeSegments(segments)
    .map((s, i) => `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${wrap(s.text, 42)}\n`)
    .join('\n');
}

export function wrap(text: string, width: number): string {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.join('\n');
}

export function toTXT(segments: Segment[], timestamps = true): string {
  return normalizeSegments(segments)
    .map((s) => (timestamps ? `[${clock(s.start)}] ${s.text}` : s.text))
    .join('\n') + '\n';
}

export interface MarkdownInput {
  title: string;
  date: Date;
  notes: Notes;
  segments?: Segment[];
  checked?: Record<string, boolean>;
  fictional?: boolean;
}

const mdEscape = (t: string) => t.replace(/([\\`*_[\]<>])/g, '\\$1');

/** Meeting notes as Markdown, with GitHub-style task lists for action items. */
export function toMarkdown({ title, date, notes, segments, checked = {}, fictional }: MarkdownInput): string {
  const out: string[] = [`# ${mdEscape(title)}`, '', `_${date.toISOString().slice(0, 10)} · generated on-device by Local Meeting Notes_`];
  if (fictional) out.push('', '> Sample data: this meeting is fictional.');
  const section = (heading: string, lines: string[], empty: string) => {
    out.push('', `## ${heading}`, '');
    out.push(...(lines.length ? lines : [`_${empty}_`]));
  };
  const who = (s?: string) => (s ? ` (${mdEscape(s)})` : '');
  section('Summary', notes.summary.map((s) => `- ${mdEscape(s.text)}`), 'Nothing to summarise yet.');
  section('Decisions', notes.decisions.map((d) => `- ${mdEscape(d.text)}${who(d.speaker)}`), 'No decisions detected.');
  section(
    'Action items',
    notes.actions.map((a) => {
      const meta = [a.owner && `**${mdEscape(a.owner)}**`, a.due && `due ${mdEscape(a.due)}`].filter(Boolean).join(' · ');
      return `- [${checked[a.id] ? 'x' : ' '}] ${mdEscape(a.task)}${meta ? ` — ${meta}` : ''}`;
    }),
    'No action items detected.'
  );
  section('Open questions', notes.questions.map((q) => `- ${mdEscape(q.text)}${who(q.speaker)}`), 'No open questions.');
  if (notes.keywords.length) out.push('', `**Keywords:** ${notes.keywords.map(mdEscape).join(', ')}`);
  if (segments?.length) {
    out.push('', '## Transcript', '');
    for (const s of normalizeSegments(segments)) out.push(`- \`${clock(s.start)}\` ${mdEscape(s.text)}`);
  }
  return out.join('\n') + '\n';
}

/** Safe file name from a session title. */
export function fileName(title: string, ext: string): string {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'meeting';
  return `${base}.${ext}`;
}
