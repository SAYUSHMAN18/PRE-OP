// Convert the microphone's native sample rate to 16 kHz mono PCM.
// This node does not own or stop the stream used by MediaRecorder.
class InspectionPCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(1600);
    this.offset = 0;
    this.phase = 0;
    this.taps = new Float32Array(63);
    this.history = new Float32Array(63);
    this.position = 0;
    this.previous = 0;
    const cutoff = Math.min(6800 / sampleRate, 0.45);
    let sum = 0;
    for (let i = 0; i < 63; i++) {
      const x = i - 31;
      const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
      this.taps[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / 62));
      sum += this.taps[i];
    }
    for (let i = 0; i < 63; i++) this.taps[i] /= sum;
    this.port.onmessage = (event) => {
      if (event.data !== 'flush') return;
      if (this.offset) this.port.postMessage(this.buffer.slice(0, this.offset));
      this.offset = 0;
      this.port.postMessage({ flushed: true });
    };
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const sample of input) {
      this.history[this.position] = sample;
      let filtered = 0;
      for (let i = 0; i < 63; i++)
        filtered += this.taps[i] * this.history[(this.position - i + 63) % 63];
      this.position = (this.position + 1) % 63;
      this.phase += 16000;
      if (this.phase >= sampleRate) {
        this.phase -= sampleRate;
        const fraction = 1 - this.phase / 16000;
        this.buffer[this.offset++] = this.previous + fraction * (filtered - this.previous);
        if (this.offset === this.buffer.length) {
          this.port.postMessage(this.buffer, [this.buffer.buffer]);
          this.buffer = new Float32Array(1600);
          this.offset = 0;
        }
      }
      this.previous = filtered;
    }
    return true;
  }
}
registerProcessor('inspection-pcm', InspectionPCM);
