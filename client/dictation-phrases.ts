const outputRate = 16_000;

export function encodePhrase(frames: Float32Array[], rate: number) {
  const pcm = new Float32Array(frames.reduce((sum, frame) => sum + frame.length, 0));
  let offset = 0;
  for (const frame of frames) { pcm.set(frame, offset); offset += frame.length; }
  const count = Math.max(1, Math.round(pcm.length * outputRate / rate));
  const wav = new ArrayBuffer(44 + count * 2);
  const view = new DataView(wav);
  const label = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  label(0, 'RIFF'); view.setUint32(4, wav.byteLength - 8, true);
  label(8, 'WAVEfmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, outputRate, true); view.setUint32(28, outputRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  label(36, 'data'); view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const start = Math.min(pcm.length - 1, Math.floor(i * rate / outputRate));
    const end = Math.min(pcm.length, Math.max(start + 1, Math.floor((i + 1) * rate / outputRate)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += pcm[j];
    const value = Math.max(-1, Math.min(1, sum / (end - start)));
    view.setInt16(44 + 2 * i, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return new Blob([wav], { type: 'audio/wav' });
}

// Frames arrive every 32 ms. Keep a little leading silence so soft onsets survive the speech threshold.
export class DictationPhrases {
  private frames: Float32Array[] = [];
  private samples = 0;
  private quiet = 0;
  private speaking = false;
  constructor(private rate: number, private emit: (wav: Blob) => void) {}

  push(frame: Float32Array) {
    let energy = 0;
    for (const x of frame) energy += x * x;
    const level = Math.sqrt(energy / frame.length);
    this.frames.push(frame);
    this.samples += frame.length;
    if (level >= 0.008) {
      this.speaking = true;
      this.quiet = 0;
    } else {
      this.quiet += frame.length;
    }
    if (!this.speaking) {
      while (this.frames.length > 1 && this.samples > this.rate * 0.24) this.samples -= this.frames.shift()!.length;
    } else if (this.quiet >= this.rate * 0.55 || this.samples >= this.rate * 7 ||
      (this.samples >= this.rate * 4 && this.quiet >= this.rate * 0.16)) {
      this.finish();
    }
    return level;
  }

  finish() {
    if (this.speaking) this.emit(encodePhrase(this.frames, this.rate));
    this.frames = [];
    this.samples = this.quiet = 0;
    this.speaking = false;
  }
}
