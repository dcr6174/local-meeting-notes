import './style.css';
import { decodeToMono16k, recorderMime } from './audio';
import { clock, fileName, toMarkdown, toSRT, toTXT } from './format';
import { icon, type IconName } from './icons';
import { MODELS, type ModelKey, type WorkerResponse } from './models';
import { generateNotes, type Notes } from './notes';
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

// Friendly names for the two Whisper sizes; the stored keys stay 'tiny' and 'base'.
const MODEL_NAMES: Record<ModelKey, string> = { tiny: 'Fast', base: 'Better' };

// ---------- sessions sidebar (drawer on small screens) ----------
const sessionsEl = $('sessions');
const scrim = $('scrim');
const menuBtn = $<HTMLButtonElement>('menu-btn');
menuBtn.append(icon('menu', 20));
$('drawer-close').append(icon('x', 20));
$('new-session').prepend(icon('plus', 18));
const wide = matchMedia('(min-width: 900px)');

function setDrawer(open: boolean) {
  const isOpen = open && !wide.matches;
  sessionsEl.classList.toggle('open', isOpen);
  scrim.hidden = !isOpen;
  menuBtn.setAttribute('aria-expanded', String(isOpen));
  document.body.classList.toggle('drawer-open', isOpen);
  if (wide.matches) sessionsEl.removeAttribute('inert');
  else sessionsEl.toggleAttribute('inert', !isOpen);
  if (isOpen) sessionsEl.querySelector<HTMLElement>('.session-item.active, #new-session')?.focus();
}
const closeDrawer = (returnFocus = true) => {
  const wasOpen = sessionsEl.classList.contains('open');
  setDrawer(false);
  if (wasOpen && returnFocus) menuBtn.focus();
};
menuBtn.addEventListener('click', () => setDrawer(!sessionsEl.classList.contains('open')));
$('drawer-close').addEventListener('click', () => closeDrawer());
scrim.addEventListener('click', () => closeDrawer());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sessionsEl.classList.contains('open')) closeDrawer();
});
wide.addEventListener('change', () => setDrawer(false));
setDrawer(false);

const relDate = (t: number) => {
  const d = new Date(t);
  const today = new Date();
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const yest = new Date(today.getTime() - 864e5);
  if (same(d, today)) return `Today, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  if (same(d, yest)) return 'Yesterday';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

async function refreshList() {
  let sessions: Session[] = [];
  try {
    sessions = await listSessions();
  } catch {
    /* IndexedDB unavailable (private mode in some browsers) */
  }
  const list = $('session-list');
  $('session-count').textContent = sessions.length ? String(sessions.length) : '';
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
              h('span', { class: 'session-meta' }, `${relDate(s.createdAt)} · ${sourceLabel(s.source)}`)
            )
          )
        )
      : [h('li', { class: 'empty-list' }, 'No meetings yet. Your notes will appear here.')])
  );
}

const sourceLabel = (s: Session['source']) => ({ sample: 'Sample', recording: 'Recording', file: 'File', paste: 'Pasted' })[s];

$('new-session').addEventListener('click', () => {
  current = undefined;
  renderHome();
  refreshList();
  closeDrawer(false);
  main.focus({ preventScroll: true });
});

async function openSession(id: string) {
  const s = await getSession(id);
  if (!s) return;
  current = s;
  renderSession();
  refreshList();
  closeDrawer(false);
}

// ---------- home / empty state ----------
let recorder: MediaRecorder | undefined;
let recTimer = 0;

const iconBox = (name: IconName) => h('span', { class: 'choice-icon', 'aria-hidden': 'true' }, icon(name, 24));

function renderHome(error?: string) {
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = undefined;
  const fileInput = h('input', { type: 'file', accept: 'audio/*,video/*', class: 'sr-only', id: 'file', onchange: (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) transcribe(f, f.name, 'file');
  } });
  const recordBtn = h(
    'button',
    { type: 'button', class: 'choice choice-primary', id: 'record', 'aria-pressed': 'false', onclick: () => toggleRecording(recordBtn) },
    iconBox('mic'),
    h('span', { class: 'choice-text' }, h('span', { class: 'choice-title' }, 'Record'), h('span', { class: 'choice-sub', id: 'rec-time', 'aria-live': 'off' }, 'Use your microphone'))
  );
  const drop = h(
    'label',
    { class: 'choice', for: 'file' },
    fileInput,
    iconBox('upload'),
    h('span', { class: 'choice-text' }, h('span', { class: 'choice-title' }, 'Upload audio'), h('span', { class: 'choice-sub' }, 'Or drop a file · MP3, M4A, WAV, MP4…'))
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

  const hint = h('span', { class: 'model-hint' });
  const setHint = () => (hint.textContent = `Whisper ${MODELS[model].label} · ${MODELS[model].size}, downloaded once`);
  setHint();
  const modelPicker = h(
    'fieldset',
    { class: 'model-pick' },
    h('legend', {}, 'Speech model'),
    h(
      'div',
      { class: 'seg-control' },
      ...(Object.keys(MODELS) as ModelKey[]).map((k) =>
        h(
          'label',
          { class: 'seg-option', title: `${MODELS[k].label}: ${MODELS[k].note}` },
          h('input', { type: 'radio', name: 'model', value: k, checked: model === k, onchange: () => {
            model = k;
            localStorage.setItem('lmn-model', k);
            setHint();
          } }),
          h('span', {}, MODEL_NAMES[k])
        )
      )
    ),
    hint
  );

  const paste = h('textarea', { id: 'paste', rows: 6, placeholder: 'Maya: Let’s keep the launch date.\nArjun: I’ll fix the sync by Thursday.', 'aria-label': 'Transcript text' });

  main.replaceChildren(
    h(
      'section',
      { class: 'home' },
      h('h1', {}, 'Meeting notes, made on your device'),
      h('p', { class: 'lede' }, 'Record or upload a meeting. Get a summary, decisions, action items and a timestamped transcript.'),
      error ? h('div', { class: 'alert', role: 'alert' }, h('strong', {}, 'That didn’t work. '), error, ' Try another file, or try the sample.') : null,
      h('div', { class: 'choices' }, recordBtn, drop),
      h(
        'div',
        { class: 'home-row' },
        h('button', { type: 'button', class: 'btn ghost', id: 'try-sample', onclick: loadSample }, icon('sparkle', 18), 'Try a sample'),
        h('span', { class: 'home-row-note' }, 'A fictional meeting. No download needed.')
      ),
      h('p', { class: 'promise' }, icon('lock', 16), h('span', {}, 'Audio never leaves this device. Only the speech model is downloaded, once.')),
      h(
        'details',
        { class: 'more' },
        h('summary', {}, 'More options', icon('chevron', 16)),
        h(
          'div',
          { class: 'more-body' },
          modelPicker,
          h(
            'div',
            { class: 'paste' },
            h('label', { for: 'paste', class: 'field-label' }, 'Paste a transcript'),
            h('p', { class: 'field-help' }, 'One line per turn. “Name:” prefixes and [m:ss] timestamps are understood.'),
            paste,
            h('button', { type: 'button', class: 'btn secondary', onclick: () => {
              const segs = parsePlainTranscript(paste.value);
              if (!segs.length) return paste.focus();
              createSession({ title: 'Pasted transcript', segments: segs, source: 'paste' });
            } }, 'Make notes')
          )
        )
      )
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
    timeEl.textContent = 'No microphone access. Allow it in your browser, or upload a file.';
    btn.classList.add('error');
    return;
  }
  btn.classList.remove('error');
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
  btn.querySelector('.choice-title')!.textContent = 'Stop and transcribe';
  btn.querySelector('.choice-icon')!.replaceChildren(icon('stop', 24));
  btn.setAttribute('aria-pressed', 'true');
  const tick = () => (timeEl.textContent = `Recording · ${clock((Date.now() - started) / 1000)}`);
  tick();
  recTimer = window.setInterval(tick, 500);
  announce('Recording started');
}

// ---------- transcription ----------
const STEP_LABELS: Record<string, string> = {
  'st-decode': 'Preparing audio',
  'st-model': 'Downloading speech model',
  'st-asr': 'Transcribing',
};

function progressView(name: string) {
  const step = (id: string, n: number, label: string) =>
    h('li', { id, class: 'step' }, h('span', { class: 'step-dot', 'aria-hidden': 'true' }, h('span', { class: 'step-n' }, String(n)), icon('check', 14)), h('span', { class: 'step-label' }, label));
  const cancel = h('button', { type: 'button', class: 'btn secondary', onclick: () => {
    worker?.terminate();
    worker = undefined;
    renderHome();
  } }, 'Cancel');
  main.replaceChildren(
    h(
      'section',
      { class: 'progress' },
      h('p', { class: 'eyebrow' }, 'Working on it'),
      h('h1', { class: 'progress-title' }, name),
      h('ol', { class: 'stepper', 'aria-label': 'Steps' }, step('st-decode', 1, 'Prepare'), step('st-model', 2, 'Model'), step('st-asr', 3, 'Transcribe')),
      h(
        'div',
        { class: 'progress-main' },
        h('div', { class: 'progress-row' }, h('span', { class: 'progress-label', id: 'p-label' }, 'Starting…'), h('span', { class: 'progress-detail', id: 'p-detail' })),
        h('div', { class: 'bar', role: 'progressbar', 'aria-labelledby': 'p-label', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0, id: 'p-bar' }, h('span', {}))
      ),
      h('div', { class: 'partial-wrap' }, h('span', { class: 'partial-label' }, 'Live preview'), h('p', { class: 'partial', id: 'partial', 'aria-live': 'off' })),
      h('div', { class: 'progress-foot' }, h('span', { class: 'progress-note' }, icon('lock', 15), 'Runs on this device. Keep this tab open.'), cancel)
    )
  );
}

function setStep(id: string, pct: number | null, detail: string, state: 'active' | 'done' = 'active') {
  const el = document.getElementById(id);
  if (!el) return;
  el.className = `step ${state}`;
  if (state === 'active') el.setAttribute('aria-current', 'step');
  else el.removeAttribute('aria-current');
  const bar = $('p-bar');
  if (!bar) return;
  // The big bar follows the active step; finished steps only tick in the stepper.
  if (state === 'done' && id !== 'st-asr') return;
  $('p-label').textContent = STEP_LABELS[id] ?? '';
  $('p-detail').textContent = detail;
  bar.classList.toggle('indeterminate', pct === null);
  bar.setAttribute('aria-valuetext', detail);
  if (pct !== null) {
    bar.setAttribute('aria-valuenow', String(Math.round(pct)));
    (bar.firstChild as HTMLElement).style.width = `${pct}%`;
  } else bar.removeAttribute('aria-valuenow');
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

async function loadSample() {
  // Pressing "Try a sample" again should bring back the sample already in the list,
  // not add another identical meeting every time it is pressed.
  try {
    const existing = (await listSessions()).find((s) => s.source === 'sample');
    if (existing) {
      await openSession(existing.id);
      return;
    }
  } catch {
    /* Storage unavailable: fall through and make one in memory. */
  }
  await createSession({ title: SAMPLE_TITLE, segments: sampleSegments(), source: 'sample' });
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
let showTab: (tab: 'notes' | 'transcript') => void = () => undefined;
function seek(t?: number) {
  if (t === undefined) return;
  showTab('transcript');
  if (player) {
    player.currentTime = t;
    void player.play().catch(() => undefined);
  }
  const row = main.querySelector<HTMLElement>(`[data-start="${t}"]`);
  if (row) {
    row.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    row.classList.add('flash');
    setTimeout(() => row.classList.remove('flash'), 1200);
  }
}

// Closes any open popover when clicking elsewhere or pressing Escape.
let closeExport: (() => void) | undefined;
document.addEventListener('click', (e) => {
  if (closeExport && !(e.target as Element).closest('.export')) closeExport();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && closeExport) closeExport();
});

function exportMenu(s: Session) {
  const panel = h('div', { class: 'menu', id: 'export-menu', hidden: true });
  const btn = h('button', { type: 'button', class: 'btn secondary', id: 'export-btn', 'aria-expanded': 'false', 'aria-controls': 'export-menu' }, icon('download', 18), h('span', { class: 'label' }, 'Export'), icon('chevron', 16));
  const setOpen = (open: boolean, focusBtn = false) => {
    panel.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    closeExport = open ? () => setOpen(false, true) : undefined;
    if (open) panel.querySelector<HTMLElement>('button')?.focus();
    else if (focusBtn) btn.focus();
  };
  btn.addEventListener('click', () => setOpen(panel.hidden));
  const item = (id: string, title: string, ext: string, run: () => void) =>
    h('button', { type: 'button', class: 'menu-item', id, onclick: () => {
      run();
      setOpen(false, true);
    } }, h('span', {}, title), h('span', { class: 'menu-ext' }, ext));
  panel.append(
    item('dl-md', 'Markdown', '.md', () => download(markdown(), fileName(s.title, 'md'), 'text/markdown')),
    item('dl-txt', 'Plain text transcript', '.txt', () => download(toTXT(s.segments), fileName(s.title, 'txt'), 'text/plain')),
    item('dl-srt', 'Subtitles', '.srt', () => download(toSRT(s.segments), fileName(s.title, 'srt'), 'application/x-subrip')),
    h('hr', {}),
    h('label', { class: 'check menu-check' }, h('input', { type: 'checkbox', checked: includeTranscript, onchange: (e: Event) => {
      includeTranscript = (e.target as HTMLInputElement).checked;
      localStorage.setItem('lmn-md-transcript', includeTranscript ? '1' : '0');
    } }), h('span', {}, 'Include transcript in Markdown and Copy notes'))
  );
  panel.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...panel.querySelectorAll<HTMLElement>('button, input')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    e.preventDefault();
  });
  return h('div', { class: 'export' }, btn, panel);
}

function renderSession() {
  const s = current!;
  closeExport = undefined;
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = s.audio ? URL.createObjectURL(s.audio) : undefined;
  player = audioUrl ? h('audio', { controls: true, src: audioUrl, preload: 'metadata', class: 'player', 'aria-label': 'Meeting audio' }) : undefined;

  // A one-line textarea so long titles wrap instead of being cut off.
  const title = h('textarea', { class: 'title-input', rows: 1, 'aria-label': 'Meeting title', maxlength: 120, spellcheck: false });
  title.value = s.title;
  const fit = () => {
    title.style.height = 'auto';
    title.style.height = `${title.scrollHeight}px`;
  };
  title.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      title.blur();
    }
  });
  title.addEventListener('input', () => {
    title.value = title.value.replace(/\s*\n\s*/g, ' ');
    s.title = title.value || 'Untitled meeting';
    fit();
    persistSoon();
  });
  new ResizeObserver(fit).observe(title);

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

  const copyBtn = h('button', { type: 'button', class: 'btn primary', id: 'copy-notes', onclick: async () => {
    try {
      await navigator.clipboard.writeText(markdown());
      toast('Notes copied as Markdown');
    } catch {
      toast('Copy was blocked by the browser. Use Export instead.');
    }
  } }, icon('copy', 18), 'Copy notes');

  const del = h('button', { type: 'button', class: 'icon-btn danger', title: 'Delete meeting', 'aria-label': 'Delete meeting', onclick: async () => {
    if (!confirm(`Delete “${s.title}” from this browser?`)) return;
    await deleteSession(s.id).catch(() => undefined);
    current = undefined;
    renderHome();
    refreshList();
    toast('Meeting deleted');
  } }, icon('trash', 18));

  // Tabs: notes first, transcript second.
  const tabBtn = (id: 'notes' | 'transcript', label: string, count?: number) =>
    h('button', { type: 'button', role: 'tab', class: 'tab', id: `tab-${id}`, 'aria-controls': `panel-${id}`, onclick: () => showTab(id) }, label, count !== undefined ? h('span', { class: 'tab-count' }, String(count)) : null);
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'View' }, tabBtn('notes', 'Notes'), tabBtn('transcript', 'Transcript', s.segments.length));
  const notesPanel = h('section', { class: 'panel doc', id: 'panel-notes', role: 'tabpanel', 'aria-labelledby': 'tab-notes' }, notesEl);
  const transcriptPanel = h(
    'section',
    { class: 'panel doc transcript-panel', id: 'panel-transcript', role: 'tabpanel', 'aria-labelledby': 'tab-transcript' },
    h('p', { class: 'panel-help' }, 'Click any line to fix it. The notes update as you type.'),
    transcriptEl
  );
  showTab = (tab) => {
    for (const [id, panel] of [['notes', notesPanel], ['transcript', transcriptPanel]] as const) {
      const on = id === tab;
      panel.hidden = !on;
      const b = tabs.querySelector(`#tab-${id}`)!;
      b.setAttribute('aria-selected', String(on));
      b.setAttribute('tabindex', on ? '0' : '-1');
    }
  };
  tabs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = notesPanel.hidden ? 'notes' : 'transcript';
    showTab(next);
    $(`tab-${next}`).focus();
  });
  showTab('notes');

  const duration = s.segments.length ? s.segments[s.segments.length - 1].end : 0;
  main.replaceChildren(
    h(
      'article',
      { class: 'session' },
      h(
        'header',
        { class: 'session-head' },
        title,
        h('div', { class: 'head-row' }, h('p', { class: 'meta' }, `${new Date(s.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} · ${clock(duration)} · ${sourceLabel(s.source)}`), h('div', { class: 'actions' }, copyBtn, exportMenu(s), del))
      ),
      s.source === 'sample'
        ? h('p', { class: 'fiction', role: 'note' }, h('strong', {}, 'Fictional sample. '), 'People, company and numbers are made up. There is no audio, so timestamps don’t play.')
        : null,
      player ?? null,
      tabs,
      notesPanel,
      transcriptPanel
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
  const section = (title: string, id: string, items: Node[], empty: string, listClass = '') =>
    h(
      'section',
      { class: 'note-section', id, 'aria-labelledby': `${id}-h` },
      h('h2', { id: `${id}-h` }, title, items.length ? h('span', { class: 'n' }, String(items.length)) : null),
      items.length ? h('ul', { class: listClass }, ...items) : h('p', { class: 'empty' }, empty)
    );
  const done = n.actions.filter((a) => s.checked[a.id]).length;

  el.replaceChildren(
    ...[
    section('Summary', 'n-summary', n.summary.map((x) => h('li', {}, h('span', {}, x.text), ' ', time(x.start))), 'Not enough text to summarise yet.', 'prose'),
    section('Decisions', 'n-decisions', n.decisions.map((x) => h('li', {}, h('span', {}, x.text), ' ', by(x.speaker), time(x.start))), 'No decisions found.', 'prose marked'),
    section(
      'Action items',
      'n-actions',
      n.actions.map((a) => {
        const id = `ai-${a.id}`;
        const li = h(
          'li',
          { class: `action${s.checked[a.id] ? ' done' : ''}` },
          h('input', { type: 'checkbox', id, class: 'box', checked: !!s.checked[a.id], onchange: (e: Event) => {
            const on = (e.target as HTMLInputElement).checked;
            if (on) s.checked[a.id] = true;
            else delete s.checked[a.id];
            li.classList.toggle('done', on);
            const c = el.querySelector('#n-actions .n');
            if (c) c.textContent = `${n.actions.filter((x) => s.checked[x.id]).length}/${n.actions.length}`;
            persistSoon();
          } }),
          h(
            'div',
            { class: 'action-body' },
            h('label', { for: id }, a.task),
            h(
              'div',
              { class: 'chips' },
              a.owner ? h('span', { class: 'chip owner' }, icon('user', 13), a.owner) : h('span', { class: 'chip none' }, icon('user', 13), 'No owner'),
              a.due ? h('span', { class: 'chip due' }, icon('calendar', 13), a.due) : null,
              time(a.start)
            )
          )
        );
        return li;
      }),
      'No action items found.',
      'action-list'
    ),
    section('Open questions', 'n-questions', n.questions.map((x) => h('li', {}, h('span', {}, x.text), ' ', by(x.speaker), time(x.start))), 'No open questions.', 'prose'),
    n.keywords.length ? h('section', { class: 'keywords', 'aria-label': 'Keywords' }, h('h2', {}, 'Keywords'), h('p', {}, ...n.keywords.map((k) => h('span', { class: 'kw' }, k)))) : null,
    h('p', { class: 'method' }, 'Found with on-device rules and TextRank, not an AI model. Check before you share.'),
    ].filter((x) => x !== null) as Node[]
  );
  const c = el.querySelector('#n-actions .n');
  if (c && n.actions.length) c.textContent = `${done}/${n.actions.length}`;
}

// ---------- boot ----------
renderHome();
refreshList();
