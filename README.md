# Local Meeting Notes

Turn a recording or a pasted transcript into notes you can edit and export. Choose **Try a sample** to open the fictional Riverbend Bikes meeting without downloading a speech model. Choose **Export → Subtitles** to save an SRT file. The sample contains text only, so its timestamps have no audio to play.

For development, use Node.js 22 and npm.

**Transcript, summary and action items without uploading your audio.**

Record a meeting in the browser or drop in an audio or video file. Local Meeting Notes transcribes it with Whisper on your own device, then pulls out a summary, decisions, action items (with owners and due dates) and open questions. Nothing is sent to a server, and there is no cloud LLM involved.

![Desktop: notes and transcript for the fictional sample meeting](docs/screenshot-desktop.png)

## Privacy

- Audio is decoded and transcribed inside the browser tab (Web Audio + a Web Worker).
- The notes are produced by plain TypeScript (TextRank and rules), not an AI service.
- The **only network request** is the one-time download of the Whisper model from Hugging Face (`huggingface.co` and its CDN). The browser caches it. The ONNX Runtime WebAssembly binary is served from this site, not a third-party CDN.
- No accounts, analytics, cookies or web fonts.
- Meetings are saved in your browser's IndexedDB (title, transcript, ticked action items and the original audio, so timestamps still seek after a reload). Delete them any time.

## What it does

| Step | How |
| --- | --- |
| Input | Microphone (`MediaRecorder`), drag-and-drop or file picker; anything the browser can decode (MP3, M4A, WAV, OGG, WebM, MP4…) |
| Decode | `decodeAudioData`, then an `OfflineAudioContext` resamples to 16 kHz mono Float32 |
| Transcribe | Whisper via [`@huggingface/transformers`](https://github.com/huggingface/transformers.js) in a Web Worker. WebGPU when available, otherwise WebAssembly. Choose **Fast** (Whisper Tiny, about 40 MB) or **Better** (Whisper Base, about 80 MB; larger on WebGPU) under **More options**. English models (`onnx-community/whisper-*.en`) |
| Long audio | Split into 30-second windows that overlap by 5 seconds on each side. Only the middle of each window is kept, so words cut at an edge come from the neighbouring window. Real download and per-window progress |
| Summary | TextRank: sentence similarity graph + weighted PageRank, top sentences returned in their original order. Filler and questions are skipped |
| Action items | Rules for commitments (“I’ll…”, “we will…”, “Priya will…”), requests (“Sam, can you…”), obligations (“need to…”), markers (“action item”, “todo”) and dated tasks. Owner: the `Name:` speaker, the person addressed, “Speaker” for an unlabelled “I”, or “Team” for “we/let’s”. Due phrase: today, tomorrow, weekdays, “by March 3rd”, “before the 15th”, “end of the week”, EOD… |
| Decisions | “we decided”, “agreed”, “let’s go with”, “settled on”… |
| Open questions | Sentences ending in `?`, minus requests and filler like “Does that make sense?” |
| Keywords | Frequent content words and repeated two-word phrases |
| Output | Editable transcript (click a timestamp to seek the audio; notes update as you type), notes and transcript tabs, action items with checkboxes, **Copy notes** (Markdown) and an **Export** menu (Markdown, `.txt`, `.srt`) |

**Try a sample** loads a bundled transcript of a fictional meeting, so you can see the notes without downloading a model. You can also paste a transcript (`Name:` prefixes and `[m:ss]` timestamps are understood).

<img src="docs/screenshot-mobile.png" alt="Mobile layout" width="300">

## Limits

- Rules and TextRank are predictable but literal: they will miss tasks phrased unusually and sometimes pick up a sentence that only sounds like one. Check the notes before you share them.
- Whisper does not identify speakers, so owners for recorded audio fall back to “Speaker”, “Team” or a name that is said out loud. Add `Name:` prefixes in the transcript to improve owners; notes regenerate as you edit.
- Transcribing with WebAssembly is slower than real time on many laptops; WebGPU is much faster.

## Develop

```bash
npm ci
npm run dev      # local server
npm test         # unit tests covering notes pipeline, dates, SRT/Markdown, chunk planning
npm run build    # static site in dist/
```

The notes pipeline lives in [`src/notes/`](src/notes) and the formatters in [`src/format.ts`](src/format.ts); chunk planning and merging are in [`src/chunks.ts`](src/chunks.ts). None of them touch the DOM.

## Ideas

- Speaker diarisation on device
- Multilingual models and translation
- Export action items to `.ics` or a task app

## License

MIT
