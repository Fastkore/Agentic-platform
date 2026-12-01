// Capture contiguous mono PCM while earlier phrases are being transcribed.
class DictationCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Float32Array(Math.round(sampleRate * 0.032));
    this.used = 0;
    this.finished = false;
    this.port.onmessage = () => {
      if (this.used) this.port.postMessage(this.frame.slice(0, this.used));
      this.finished = true;
      this.port.postMessage('finished');
    };
  }
  process(inputs) {
    if (this.finished) return false;
    const input = inputs[0][0];
    if (!input) return true;
    let offset = 0;
    while (offset < input.length) {
      const n = Math.min(this.frame.length - this.used, input.length - offset);
      this.frame.set(input.subarray(offset, offset + n), this.used);
      this.used += n;
      offset += n;
      if (this.used === this.frame.length) {
        this.port.postMessage(this.frame);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor('dictation-capture', DictationCapture);
