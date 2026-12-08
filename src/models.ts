export type ModelKey = 'tiny' | 'base';

export const MODELS: Record<ModelKey, { id: string; label: string; size: string; note: string }> = {
  tiny: { id: 'onnx-community/whisper-tiny.en', label: 'Tiny', size: '≈ 40 MB (120 MB with WebGPU)', note: 'fast' },
  base: { id: 'onnx-community/whisper-base.en', label: 'Base', size: '≈ 80 MB (210 MB with WebGPU)', note: 'more accurate' },
};

export type WorkerRequest =
  | { type: 'transcribe'; model: ModelKey; audio: Float32Array };

export type WorkerResponse =
  | { type: 'status'; message: string }
  | { type: 'download'; loaded: number; total: number; file?: string }
  | { type: 'ready'; device: 'webgpu' | 'wasm' }
  | { type: 'chunk'; done: number; total: number; segments: { start: number; end: number; text: string }[] }
  | { type: 'done'; segments: { start: number; end: number; text: string }[] }
  | { type: 'error'; message: string };
