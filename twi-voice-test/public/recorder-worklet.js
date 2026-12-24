// Turns microphone audio into ~100 ms chunks of 16-bit PCM.
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Int16Array(Math.round(sampleRate / 10));
    this.filled = 0;
    this.port.onmessage = () => { // flush, then confirm
      this.emit();
      this.port.postMessage('done');
    };
  }
  emit() {
    if (!this.filled) return;
    const out = this.chunk.slice(0, this.filled);
    this.filled = 0;
    this.port.postMessage(out.buffer, [out.buffer]);
  }
  process([input]) {
    for (const sample of input[0] ?? []) {
      const s = Math.max(-1, Math.min(1, sample));
      this.chunk[this.filled++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.filled === this.chunk.length) this.emit();
    }
    return true;
  }
}
registerProcessor('recorder', Recorder);
