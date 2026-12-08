/// <reference lib="webworker" />
// Speech recognition runs here, off the main thread. The only network traffic is the
// one-time model download from Hugging Face; the browser caches the files afterwards.
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { mergeChunks, planChunks, SAMPLE_RATE, type ChunkResult } from './chunks';
import { MODELS, type WorkerRequest, type WorkerResponse } from './models';

declare const self: DedicatedWorkerGlobalScope;
env.allowLocalModels = false;
// Serve the ONNX Runtime WebAssembly binary from this site instead of a CDN, so Hugging Face
// (for the model files) is the only outside host the app ever contacts.
const ortWasm = env.backends.onnx.wasm;
if (ortWasm) ortWasm.wasmPaths = { wasm: new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm', import.meta.url).href };

const post = (msg: WorkerResponse) => self.postMessage(msg);
let cached: { key: string; asr: AutomaticSpeechRecognitionPipeline; device: 'webgpu' | 'wasm' } | undefined;

async function hasWebGPU(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function load(model: keyof typeof MODELS) {
  const preferGpu = await hasWebGPU();
  const key = `${model}:${preferGpu}`;
  if (cached?.key === key) return cached;
  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (p: { status: string; file?: string; loaded?: number; total?: number }) => {
    if (p.status === 'progress' && p.file && p.total) {
      files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
      let loaded = 0;
      let total = 0;
      for (const f of files.values()) {
        loaded += f.loaded;
        total += f.total;
      }
      post({ type: 'download', loaded, total, file: p.file });
    }
  };
  const attempt = async (device: 'webgpu' | 'wasm') => {
    post({ type: 'status', message: `Loading Whisper ${MODELS[model].label} (${device === 'webgpu' ? 'WebGPU' : 'WebAssembly'})…` });
    const asr = (await pipeline('automatic-speech-recognition', MODELS[model].id, {
      device,
      dtype: device === 'webgpu' ? { encoder_model: 'fp32', decoder_model_merged: 'q4' } : 'q8',
      progress_callback,
    })) as AutomaticSpeechRecognitionPipeline;
    return { key, asr, device };
  };
  try {
    cached = preferGpu ? await attempt('webgpu') : await attempt('wasm');
  } catch (err) {
    if (!preferGpu) throw err;
    console.warn('WebGPU failed, falling back to WebAssembly', err);
    cached = await attempt('wasm');
  }
  return cached;
}

function friendly(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/fetch|network|Failed to load|ERR_|404|403|Could not locate/i.test(msg)) {
    return `The speech model could not be downloaded from Hugging Face (${msg}). Check your connection or network filters, then try again. You can still paste a transcript or try the sample.`;
  }
  return msg;
}

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  if (req.type !== 'transcribe') return;
  try {
    const { asr, device } = await load(req.model);
    post({ type: 'ready', device });
    const chunks = planChunks(req.audio.length, SAMPLE_RATE, 30, 5);
    const results: ChunkResult[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      const out = (await asr(req.audio.subarray(c.start, c.end), { return_timestamps: true })) as {
        text: string;
        chunks?: { timestamp: [number, number | null]; text: string }[];
      };
      const segments = (out.chunks ?? [{ timestamp: [0, null] as [number, number | null], text: out.text }]).map((ch) => ({
        start: ch.timestamp[0] ?? 0,
        end: ch.timestamp[1],
        text: ch.text,
      }));
      results.push({ chunk: c, segments });
      post({ type: 'chunk', done: i + 1, total: chunks.length, segments: mergeChunks(results) });
    }
    post({ type: 'done', segments: mergeChunks(results) });
  } catch (err) {
    console.error(err);
    post({ type: 'error', message: friendly(err) });
  }
};
