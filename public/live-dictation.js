export function encodeWav(chunks) {
  const count = chunks.reduce((sum, chunk) => sum + chunk.length, 0),
    buffer = new ArrayBuffer(44 + count * 2),
    view = new DataView(buffer);
  const word = (at, value) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  word(0, 'RIFF');
  view.setUint32(4, 36 + count * 2, true);
  word(8, 'WAVE');
  word(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, 'data');
  view.setUint32(40, count * 2, true);
  let at = 44;
  for (const chunk of chunks)
    for (const sample of chunk) {
      const clipped = Math.max(-1, Math.min(1, sample));
      view.setInt16(at, Math.round(clipped * (clipped < 0 ? 32768 : 32767)), true);
      at += 2;
    }
  return new Uint8Array(buffer);
}
export function dataURI(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return 'data:audio/wav;base64,' + btoa(text);
}

export function shouldFlushUtterance({ now, lastFlushAt, lastSpeechAt, lastFlushedSpeechAt }) {
  if (!lastSpeechAt || lastSpeechAt <= lastFlushedSpeechAt) return false;
  return now - lastSpeechAt >= 500 || now - lastFlushAt >= 8000;
}

export class LiveDictation {
  constructor(options) {
    this.options = options;
    this.context = null;
    this.cancelled = false;
    this.chunks = [];
    this.samples = 0;
    this.sent = 0;
    this.sequence = 0;
    this.pending = false;
    this.lastText = '';
    this.generation = 0;
    this.noiseFloor = 0.003;
    this.lastSpeechAt = 0;
    this.lastFlushedSpeechAt = 0;
    this.lastFlushAt = 0;
  }
  prepare() {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    try {
      this.context = new Context({ latencyHint: 'interactive' });
      this.context.resume().catch(() => {});
    } catch {
      this.context = null;
    }
  }
  async start(stream, binding) {
    this.binding = { ...binding, recordingId: crypto.randomUUID() };
    const generation = ++this.generation;
    if (!this.context?.audioWorklet)
      throw new Error(
        'Live dictation is unavailable in this browser. Audio is still recorded and transcribed when you stop.',
      );
    await this.context.audioWorklet.addModule('/pcm-worklet.js');
    if (this.cancelled || generation !== this.generation) return;
    this.source = this.context.createMediaStreamSource(stream);
    this.node = new AudioWorkletNode(this.context, 'inspection-pcm');
    this.silence = this.context.createGain();
    this.silence.gain.value = 0;
    this.startedAt = new Date().toISOString();
    this.lastFlushAt = Date.now();
    this.source.connect(this.node);
    this.node.connect(this.silence);
    this.silence.connect(this.context.destination);
    this.node.port.onmessage = (event) => {
      if (event.data?.flushed) {
        this.finishResolve?.();
        return;
      }
      if (this.cancelled || this.samples >= 1920000) return;
      const chunk = event.data;
      this.chunks.push(chunk);
      this.samples += chunk.length;
      const rms = Math.sqrt(chunk.reduce((sum, x) => sum + x * x, 0) / chunk.length);
      const now = Date.now();
      const speechThreshold = Math.max(0.008, this.noiseFloor * 2.5);
      if (rms >= speechThreshold) {
        this.lastSpeechAt = now;
      } else if (!this.lastSpeechAt || now - this.lastSpeechAt >= 8000) {
        this.noiseFloor = this.noiseFloor * 0.95 + rms * 0.05;
      }
      this.options.onLevel?.(Math.min(1, rms * 12));
      const clipping =
        chunk.reduce((sum, x) => sum + (Math.abs(x) >= 0.99 ? 1 : 0), 0) / chunk.length;
      this.options.onQuality?.({
        rms,
        clipping,
        sampleRate: this.context.sampleRate,
      });
    };
    await this.context.resume();
    if (this.cancelled || generation !== this.generation) return;
    this.options.onState?.('Listening · words appear as you speak');
    this.timer = setInterval(() => {
      if (
        shouldFlushUtterance({
          now: Date.now(),
          lastFlushAt: this.lastFlushAt,
          lastSpeechAt: this.lastSpeechAt,
          lastFlushedSpeechAt: this.lastFlushedSpeechAt,
        })
      )
        this.flush();
    }, 250);
  }
  async flush() {
    if (this.cancelled || this.pending || this.samples < 12000 || this.samples - this.sent < 8000)
      return;
    this.pending = true;
    this.sent = this.samples;
    this.lastFlushAt = Date.now();
    this.lastFlushedSpeechAt = this.lastSpeechAt;
    const generation = this.generation,
      sequence = ++this.sequence;
    this.controller = new AbortController();
    const controller = this.controller;
    const timeout = setTimeout(() => controller.abort(), 45000);
    try {
      const response = await fetch('/api/transcribe/live', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...this.binding,
          sequence,
          audio: dataURI(encodeWav(this.chunks.slice(-150))),
          language: this.binding.language || 'en',
        }),
      });
      const result = await response.json();
      if (this.cancelled || generation !== this.generation) return;
      if (response.status === 422) {
        this.options.onState?.('Listening · speak clearly near the microphone');
        return;
      }
      if (response.status === 429) {
        this.options.onState?.('Listening · transcription catching up');
        return;
      }
      if (!response.ok) throw new Error(result.error || 'Live transcription delayed.');
      if (result.sequence !== sequence) return;
      if (result.text && result.text !== this.lastText) {
        this.lastText = result.text;
        this.options.onPartial(result);
      }
      this.options.onState?.(
        'Live draft · utterance after pause · final words are checked after stopping',
      );
    } catch (error) {
      if (!this.cancelled)
        this.options.onState?.(
          'Still recording · live text delayed; full transcription will retry when you stop.',
        );
    } finally {
      clearTimeout(timeout);
      this.pending = false;
    }
  }
  async finish() {
    if (!this.node || this.cancelled) return null;
    clearInterval(this.timer);
    this.controller?.abort();
    await new Promise((resolve) => {
      const timeout = setTimeout(resolve, 500);
      this.finishResolve = () => {
        clearTimeout(timeout);
        resolve();
      };
      this.node.port.postMessage('flush');
    });
    const bytes = this.samples >= 4800 ? encodeWav(this.chunks) : null;
    this.stop();
    return bytes;
  }
  stop() {
    this.cancelled = true;
    ++this.generation;
    clearInterval(this.timer);
    this.controller?.abort();
    if (this.node) this.node.port.onmessage = null;
    this.source?.disconnect();
    this.node?.disconnect();
    this.silence?.disconnect();
    this.context?.close().catch(() => {});
    this.context = null;
    this.options.onLevel?.(0);
  }
}
