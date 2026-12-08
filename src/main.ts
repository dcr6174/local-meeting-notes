import './style.css';
import { decodeToMono16k, recorderMime } from './audio';
import { clock, fileName, toMarkdown, toSRT, toTXT } from './format';
import { MODELS, type ModelKey, type WorkerResponse } from './models';
import { generateNotes, type Notes, type Segment } from './notes';
import { parsePlainTranscript } from './notes/text';
import { SAMPLE_TITLE, sampleSegments } from './sample';
import { deleteSession, getSession, listSessions, newId, saveSession, type Session } from './store';

// ---------- tiny DOM helper ----------
type Attrs = Record<string, string | number | boolean | EventListener | undefined>;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Node | string | false | undefined | null)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = String(v);
    else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== false && c != null) el.append(c);
  return el;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const main = $('main');
const live = $('live');
const announce = (msg: string) => {
  live.textContent = '';
  requestAnimationFrame(() => (live.textContent = msg));
};
let toastTimer = 0;
function toast(msg: string) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 2600);
}

// ---------- state ----------
let current: Session | undefined;
let notes: Notes | undefined;
let audioUrl: string | undefined;
let worker: Worker | undefined;
let model: ModelKey = (localStorage.getItem('lmn-model') as ModelKey) || 'tiny';
let includeTranscript = localStorage.getItem('lmn-md-transcript') === '1';

// ---------- sessions sidebar ----------
const sessionsEl = $<HTMLDetailsElement>('sessions');
const wide = matchMedia('(min-width: 900px)');
const syncSidebar = () => (sessionsEl.open = wide.matches);
wide.addEventListener('change', syncSidebar);
syncSidebar();

async function refreshList() {
  let sessions: Session[] = [];
  try {
    sessions = await listSessions();
  } catch {
    /* IndexedDB unavailable (private mode in some browsers) */
  }
  const list = $('session-list');
  $('session-count').textContent = sessions.length ? `(${sessions.length})` : '';
  list.replaceChildren(
    ...(sessions.length
      ? sessions.map((s) =>
          h(
            'li',
            {},
            h(
              'button',
              { type: 'button', class: `session-item${current?.id === s.id ? ' active' : ''}`, 'aria-current': current?.id === s.id ? 'true' : undefined, onclick: () => openSession(s.id) },
              h('span', { class: 'session-title' }, s.title),
              h('span', { class: 'session-meta' }, `${new Date(s.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} · ${sourceLabel(s.source)}`)
            )
          )
        )
      : [h('li', { class: 'tiny muted empty-list' }, 'No saved meetings yet.')])
  );
}

const sourceLabel = (s: Session['source']) => ({ sample: 'sample', recording: 'recording', file: 'file', paste: 'pasted' })[s];

$('new-session').addEventListener('click', () => {
  current = undefined;
  renderHome();
  refreshList();
  if (!wide.matches) sessionsEl.open = false;
});

async function openSession(id: string) {
  const s = await getSession(id);
  if (!s) return;
  current = s;
  renderSession();
  refreshList();
  if (!wide.matches) sessionsEl.open = false;
}

// ---------- home / empty state ----------
let recorder: MediaRecorder | undefined;
let recTimer = 0;

function renderHome(error?: string) {
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = undefined;
  const fileInput = h('input', { type: 'file', accept: 'audio/*,video/*', class: 'sr-only', id: 'file', onchange: (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) transcribe(f, f.name, 'file');
  } });
  const recordBtn = h('button', { type: 'button', class: 'btn primary', id: 'record', onclick: () => toggleRecording(recordBtn) }, h('span', { class: 'rec-dot', 'aria-hidden': 'true' }), 'Record');
  const drop = h(
    'label',
    { class: 'drop', for: 'file' },
    fileInput,
    h('span', { class: 'drop-icon', 'aria-hidden': 'true' }),
    h('strong', {}, 'Drop an audio or video file'),
    h('span', { class: 'muted' }, 'or click to choose · MP3, M4A, WAV, WebM, MP4…')
  );
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    const f = e.dataTransfer?.files[0];
    if (f) transcribe(f, f.name, 'file');
  });

  const modelPicker = h(
    'fieldset',
    { class: 'models' },
    h('legend', {}, 'Speech model'),
    ...(Object.keys(MODELS) as ModelKey[]).map((k) =>
      h(
        'label',
        { class: 'model' },
        h('input', { type: 'radio', name: 'model', value: k, checked: model === k, onchange: () => {
          model = k;
          localStorage.setItem('lmn-model', k);
        } }),
        h('span', {}, h('strong', {}, `${MODELS[k].label}`), ` · ${MODELS[k].note}`, h('small', {}, MODELS[k].size))
      )
    )
  );

  const paste = h('textarea', { id: 'paste', rows: 6, placeholder: 'Maya: Let’s keep the launch date.\nArjun: I’ll fix the sync by Thursday.', 'aria-label': 'Transcript text' });

  main.replaceChildren(
    h(
      'section',
      { class: 'hero' },
      h('h1', {}, 'Meeting notes that never leave your device'),
      h('p', { class: 'lede' }, 'Record a meeting or drop in a recording. You get a timestamped transcript, a summary, decisions, action items and open questions, all made in this browser tab.'),
      error ? h('div', { class: 'alert', role: 'alert' }, h('strong', {}, 'Something went wrong. '), error) : null,
      h('div', { class: 'inputs' }, h('div', { class: 'record-row' }, recordBtn, h('span', { class: 'rec-time muted', id: 'rec-time', 'aria-live': 'off' }, 'Uses your microphone')), drop),
      modelPicker,
      h(
        'div',
        { class: 'sample-row' },
        h('button', { type: 'button', class: 'btn', id: 'try-sample', onclick: loadSample }, 'Try a sample'),
        h('span', { class: 'muted tiny' }, 'A fictional meeting transcript, so you can see the notes without downloading a model.')
      ),
      h(
        'details',
        { class: 'paste' },
        h('summary', {}, 'Paste a transcript instead'),
        h('p', { class: 'tiny muted' }, 'One line per turn. "Name:" prefixes and [m:ss] timestamps are understood.'),
        paste,
        h('button', { type: 'button', class: 'btn', onclick: () => {
          const segs = parsePlainTranscript(paste.value);
          if (!segs.length) return paste.focus();
          createSession({ title: 'Pasted transcript', segments: segs, source: 'paste' });
        } }, 'Make notes')
      )
    ),
    h(
      'section',
      { class: 'how' },
      h('div', {}, h('h3', {}, '1 · Transcribe'), h('p', {}, 'Whisper runs in a Web Worker with WebGPU or WebAssembly. Long recordings are split into overlapping 30-second windows.')),
      h('div', {}, h('h3', {}, '2 · Extract'), h('p', {}, 'TextRank picks the key sentences. Rules find commitments, owners, due dates, decisions and questions.')),
      h('div', {}, h('h3', {}, '3 · Keep'), h('p', {}, 'Edit, tick off action items, export Markdown, TXT or SRT. Meetings are saved in this browser only.'))
    )
  );
}

async function toggleRecording(btn: HTMLButtonElement) {
  const timeEl = $('rec-time');
  if (recorder?.state === 'recording') {
    recorder.stop();
    return;
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    timeEl.textContent = 'Microphone permission was denied or no microphone was found.';
    return;
  }
  const mime = recorderMime();
  recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const parts: Blob[] = [];
  recorder.ondataavailable = (e) => e.data.size && parts.push(e.data);
  const started = Date.now();
  recorder.onstop = () => {
    clearInterval(recTimer);
    stream.getTracks().forEach((t) => t.stop());
    const blob = new Blob(parts, { type: recorder?.mimeType || 'audio/webm' });
    recorder = undefined;
    if (blob.size) transcribe(blob, `Recording ${new Date(started).toLocaleString()}`, 'recording');
  };
  recorder.start(1000);
  btn.classList.add('recording');
  btn.lastChild!.textContent = 'Stop and transcribe';
  btn.setAttribute('aria-pressed', 'true');
  const tick = () => (timeEl.textContent = `Recording · ${clock((Date.now() - started) / 1000)}`);
  tick();
  recTimer = window.setInterval(tick, 500);
  announce('Recording started');
}

// ---------- transcription ----------
function progressView(name: string) {
  const bar = (id: string) => h('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0, id }, h('span', {}));
  const step = (id: string, label: string) => h('li', { id, class: 'step' }, h('div', { class: 'step-head' }, h('span', { class: 'step-label' }, label), h('span', { class: 'step-detail muted tiny' })), bar(`${id}-bar`));
  const cancel = h('button', { type: 'button', class: 'btn ghost', onclick: () => {
    worker?.terminate();
    worker = undefined;
    renderHome();
  } }, 'Cancel');
  main.replaceChildren(
    h(
      'section',
      { class: 'progress card' },
      h('h1', { class: 'h2' }, 'Transcribing ', h('span', { class: 'muted' }, name)),
      h('p', { class: 'muted tiny' }, 'Everything below happens on this device. Keep the tab open.'),
      h('ol', { class: 'steps' }, step('st-decode', 'Decode audio'), step('st-model', `Download Whisper ${MODELS[model].label} (first time only)`), step('st-asr', 'Transcribe')),
      h('div', { class: 'partial', id: 'partial', 'aria-live': 'off' }),
      cancel
    )
  );
}

function setStep(id: string, pct: number | null, detail: string, state: 'active' | 'done' = 'active') {
  const el = document.getElementById(id);
  if (!el) return;
  el.className = `step ${state}`;
  (el.querySelector('.step-detail') as HTMLElement).textContent = detail;
  const bar = el.querySelector('.bar') as HTMLElement;
  bar.classList.toggle('indeterminate', pct === null);
  if (pct !== null) {
    bar.setAttribute('aria-valuenow', String(Math.round(pct)));
    (bar.firstChild as HTMLElement).style.width = `${pct}%`;
  }
}

const mb = (n: number) => `${(n / 1e6).toFixed(n > 1e8 ? 0 : 1)} MB`;

async function transcribe(blob: Blob, name: string, source: Session['source']) {
  progressView(name);
  setStep('st-decode', null, 'Resampling to 16 kHz mono…');
  let audio: Float32Array;
  try {
    audio = await decodeToMono16k(await blob.arrayBuffer());
  } catch (err) {
    renderHome((err as Error).message);
    return;
  }
  if (!audio.length) return renderHome('The recording is empty.');
  setStep('st-decode', 100, `${clock(audio.length / 16000)} of audio`, 'done');
  setStep('st-model', null, 'Checking cache…');
  announce('Audio decoded. Loading the speech model.');

  worker?.terminate();
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const started = performance.now();
  worker.onmessage = async (e: MessageEvent<WorkerResponse>) => {
    const m = e.data;
    switch (m.type) {
      case 'status':
        setStep('st-model', null, m.message);
        break;
      case 'download':
        setStep('st-model', (m.loaded / m.total) * 100, `${mb(m.loaded)} of ${mb(m.total)}`);
        break;
      case 'ready':
        setStep('st-model', 100, m.device === 'webgpu' ? 'Ready · WebGPU' : 'Ready · WebAssembly', 'done');
        setStep('st-asr', 0, 'Starting…');
        announce('Model ready. Transcribing.');
        break;
      case 'chunk': {
        const elapsed = (performance.now() - started) / 1000;
        setStep('st-asr', (m.done / m.total) * 100, `Part ${m.done} of ${m.total} · ${Math.round(elapsed)} s`);
        const partial = document.getElementById('partial');
        if (partial) partial.textContent = m.segments.slice(-4).map((s) => s.text).join(' ');
        break;
      }
      case 'done':
        worker?.terminate();
        worker = undefined;
        if (!m.segments.length) return renderHome('No speech was recognised in this recording.');
        await createSession({ title: name.replace(/\.[a-z0-9]+$/i, ''), segments: m.segments, source, audio: blob, audioName: name });
        announce('Transcript and notes ready.');
        break;
      case 'error':
        worker?.terminate();
        worker = undefined;
        renderHome(m.message);
        break;
    }
  };
  worker.onerror = (e) => {
    e.preventDefault();
    worker?.terminate();
    worker = undefined;
    renderHome(`The transcription worker stopped: ${e.message || 'unknown error'}.`);
  };
  // Transfer a copy so the main thread does not keep a large buffer around.
  const copy = audio.slice();
  worker.postMessage({ type: 'transcribe', model, audio: copy }, [copy.buffer]);
}

// ---------- sessions ----------
async function createSession(init: Pick<Session, 'title' | 'segments' | 'source'> & Partial<Session>) {
  const now = Date.now();
  current = { id: newId(), createdAt: now, updatedAt: now, checked: {}, ...init };
  try {
    await saveSession(current);
  } catch (err) {
    console.warn('Could not save session', err);
    toast('Could not save to this browser’s storage. Export your notes before leaving.');
  }
  renderSession();
  refreshList();
}

function loadSample() {
  createSession({ title: SAMPLE_TITLE, segments: sampleSegments(), source: 'sample' });
}

let saveTimer = 0;
function persistSoon() {
  if (!current) return;
  current.updatedAt = Date.now();
  clearTimeout(saveTimer);
  const s = current;
  saveTimer = window.setTimeout(() => saveSession(s).then(refreshList).catch(() => undefined), 400);
}

function markdown() {
  if (!current || !notes) return '';
  return toMarkdown({
    title: current.title,
    date: new Date(current.createdAt),
    notes,
    checked: current.checked,
    fictional: current.source === 'sample',
    segments: includeTranscript ? current.segments : undefined,
  });
}

function download(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let player: HTMLAudioElement | undefined;
function seek(t?: number) {
  if (t === undefined) return;
  if (player) {
    player.currentTime = t;
    void player.play().catch(() => undefined);
  }
  const row = main.querySelector<HTMLElement>(`[data-start="${t}"]`);
  if (row) {
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    row.classList.add('flash');
    setTimeout(() => row.classList.remove('flash'), 1200);
  }
}

function renderSession() {
  const s = current!;
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = s.audio ? URL.createObjectURL(s.audio) : undefined;
  player = audioUrl ? h('audio', { controls: true, src: audioUrl, preload: 'metadata', class: 'player', 'aria-label': 'Meeting audio' }) : undefined;

  const title = h('input', { class: 'title-input', value: s.title, 'aria-label': 'Meeting title', maxlength: 120, oninput: (e: Event) => {
    s.title = (e.target as HTMLInputElement).value || 'Untitled meeting';
    persistSoon();
  } });

  const notesEl = h('div', { class: 'notes', id: 'notes' });
  const transcriptEl = h('ol', { class: 'transcript', id: 'transcript', 'aria-label': 'Transcript' });

  const regen = () => {
    notes = generateNotes(s.segments);
    renderNotes(notesEl);
  };
  let regenTimer = 0;
  s.segments.forEach((seg, i) => {
    const text = h('p', { class: 'seg-text', contentEditable: 'true', spellcheck: true, role: 'textbox', 'aria-label': `Transcript at ${clock(seg.start)}` }, seg.text);
    text.addEventListener('input', () => {
      s.segments[i] = { ...s.segments[i], text: text.textContent ?? '' };
      persistSoon();
      clearTimeout(regenTimer);
      regenTimer = window.setTimeout(regen, 500);
    });
    transcriptEl.append(
      h(
        'li',
        { class: 'seg', 'data-start': seg.start },
        h('button', { type: 'button', class: 'ts', title: player ? 'Play from here' : 'No audio saved for this meeting', 'aria-label': `Play from ${clock(seg.start)}`, disabled: !player, onclick: () => seek(seg.start) }, clock(seg.start)),
        text
      )
    );
  });

  if (player) {
    const p = player;
    let last: Element | null = null;
    p.addEventListener('timeupdate', () => {
      const t = p.currentTime;
      let idx = -1;
      for (let i = 0; i < s.segments.length && s.segments[i].start <= t; i++) idx = i;
      const row = idx >= 0 ? transcriptEl.children[idx] : null;
      if (row !== last) {
        last?.classList.remove('playing');
        row?.classList.add('playing');
        last = row;
      }
    });
  }

  const mdToggle = h('label', { class: 'check tiny' }, h('input', { type: 'checkbox', checked: includeTranscript, onchange: (e: Event) => {
    includeTranscript = (e.target as HTMLInputElement).checked;
    localStorage.setItem('lmn-md-transcript', includeTranscript ? '1' : '0');
  } }), 'Include transcript in Markdown');

  const exportBar = h(
    'div',
    { class: 'export', role: 'toolbar', 'aria-label': 'Export' },
    h('button', { type: 'button', class: 'btn primary', id: 'copy-md', onclick: async () => {
      try {
        await navigator.clipboard.writeText(markdown());
        toast('Markdown copied to the clipboard');
      } catch {
        toast('Copy was blocked by the browser. Use Download instead.');
      }
    } }, 'Copy Markdown'),
    h('button', { type: 'button', class: 'btn', id: 'dl-md', onclick: () => download(markdown(), fileName(s.title, 'md'), 'text/markdown') }, '.md'),
    h('button', { type: 'button', class: 'btn', id: 'dl-txt', onclick: () => download(toTXT(s.segments), fileName(s.title, 'txt'), 'text/plain') }, '.txt'),
    h('button', { type: 'button', class: 'btn', id: 'dl-srt', onclick: () => download(toSRT(s.segments), fileName(s.title, 'srt'), 'application/x-subrip') }, '.srt'),
    mdToggle
  );

  const del = h('button', { type: 'button', class: 'btn ghost danger', onclick: async () => {
    if (!confirm(`Delete “${s.title}” from this browser?`)) return;
    await deleteSession(s.id).catch(() => undefined);
    current = undefined;
    renderHome();
    refreshList();
    toast('Meeting deleted');
  } }, 'Delete');

  const duration = s.segments.length ? s.segments[s.segments.length - 1].end : 0;
  main.replaceChildren(
    h(
      'section',
      { class: 'session' },
      h(
        'div',
        { class: 'session-head' },
        h('div', { class: 'title-wrap' }, title, h('p', { class: 'muted tiny' }, `${new Date(s.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} · ${clock(duration)} · ${s.segments.length} segments`)),
        del
      ),
      s.source === 'sample'
        ? h('p', { class: 'fiction', role: 'note' }, h('strong', {}, 'Fictional sample. '), 'The company, people and numbers are made up. There is no audio, so timestamps do not play.')
        : null,
      player ?? null,
      exportBar,
      h(
        'div',
        { class: 'cols' },
        h('section', { class: 'card notes-card', 'aria-labelledby': 'notes-h' }, h('h2', { id: 'notes-h' }, 'Notes'), notesEl),
        h(
          'section',
          { class: 'card transcript-card', 'aria-labelledby': 'tr-h' },
          h('div', { class: 'card-head' }, h('h2', { id: 'tr-h' }, 'Transcript'), h('span', { class: 'tiny muted' }, 'Click text to edit · notes update as you type')),
          transcriptEl
        )
      )
    )
  );
  regen();
  main.focus({ preventScroll: true });
  window.scrollTo({ top: 0 });
}

function renderNotes(el: HTMLElement) {
  const s = current!;
  const n = notes!;
  const time = (t?: number) =>
    t === undefined ? null : h('button', { type: 'button', class: 'tlink', 'aria-label': `Go to ${clock(t)} in the transcript`, onclick: () => seek(t) }, clock(t));
  const by = (sp?: string) => (sp ? h('span', { class: 'who' }, sp) : null);
  const section = (title: string, id: string, items: Node[], empty: string) =>
    h('div', { class: 'note-section', id }, h('h3', {}, title, items.length ? h('span', { class: 'n' }, String(items.length)) : null), items.length ? h('ul', {}, ...items) : h('p', { class: 'muted tiny' }, empty));

  el.replaceChildren(
    ...[
    section('Summary', 'n-summary', n.summary.map((x) => h('li', {}, x.text, ' ', time(x.start))), 'Not enough text to summarise yet.'),
    section('Decisions', 'n-decisions', n.decisions.map((x) => h('li', {}, x.text, ' ', by(x.speaker), time(x.start))), 'No decisions detected.'),
    section(
      'Action items',
      'n-actions',
      n.actions.map((a) => {
        const id = `ai-${a.id}`;
        const li = h(
          'li',
          { class: `action${s.checked[a.id] ? ' done' : ''}` },
          h('input', { type: 'checkbox', id, checked: !!s.checked[a.id], onchange: (e: Event) => {
            const on = (e.target as HTMLInputElement).checked;
            if (on) s.checked[a.id] = true;
            else delete s.checked[a.id];
            li.classList.toggle('done', on);
            persistSoon();
          } }),
          h(
            'div',
            {},
            h('label', { for: id }, a.task),
            h('div', { class: 'chips' }, a.owner ? h('span', { class: 'chip owner' }, a.owner) : h('span', { class: 'chip muted' }, 'No owner'), a.due ? h('span', { class: 'chip due' }, a.due) : null, time(a.start))
          )
        );
        return li;
      }),
      'No action items detected.'
    ),
    section('Open questions', 'n-questions', n.questions.map((x) => h('li', {}, x.text, ' ', by(x.speaker), time(x.start))), 'No open questions.'),
    n.keywords.length ? h('div', { class: 'keywords' }, h('h3', {}, 'Keywords'), h('p', {}, ...n.keywords.map((k) => h('span', { class: 'kw' }, k)))) : null,
    h('p', { class: 'tiny muted method' }, 'Extracted with on-device rules and TextRank, not an AI model. Check before you share.'),
    ].filter((x) => x !== null) as Node[]
  );
}

// ---------- boot ----------
renderHome();
refreshList();
