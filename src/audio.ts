import { downmix, resampledLength, SAMPLE_RATE } from './chunks';

/**
 * Decodes any audio or video file the browser can play into 16 kHz mono Float32 samples,
 * resampling with an OfflineAudioContext. Nothing leaves the page.
 */
export async function decodeToMono16k(data: ArrayBuffer): Promise<Float32Array> {
  const Ctx: typeof AudioContext = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(data.slice(0));
  } catch {
    throw new Error('This file could not be decoded. Try an MP3, M4A, WAV, OGG, WebM or MP4 file.');
  } finally {
    void ctx.close();
  }
  if (decoded.sampleRate === SAMPLE_RATE) {
    return downmix(Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i)));
  }
  const length = resampledLength(decoded.length, decoded.sampleRate);
  const offline = new OfflineAudioContext(1, length, SAMPLE_RATE);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination); // a mono destination downmixes the channels
  src.start();
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0);
}

/** Picks a MediaRecorder format the browser supports. */
export function recorderMime(): string | undefined {
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  return types.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t));
}
