import test from 'node:test';
import assert from 'node:assert/strict';
import { DictationPhrases } from '../client/dictation-phrases.js';
import { validateDictation } from '../server/dictation.js';

test('dictation emits during a pause, skips silence and flushes the last spoken phrase only once', async () => {
  const chunks: Blob[] = [];
  const phrases = new DictationPhrases(48_000, blob => chunks.push(blob));
  const push = (n: number, amplitude: number) => {
    for (let i = 0; i < n; i++) phrases.push(new Float32Array(1536).fill(amplitude));
  };
  push(50, 0);
  assert.equal(chunks.length, 0);
  push(12, 0.1);
  push(20, 0);
  assert.equal(chunks.length, 1);
  push(12, -0.1);
  phrases.finish();
  phrases.finish();
  assert.equal(chunks.length, 2);
  for (const [index, chunk] of chunks.entries()) {
    const wav = Buffer.from(await chunk.arrayBuffer());
    validateDictation(wav);
    const samples = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2);
    assert.equal(samples.filter(value => index === 0 ? value > 0 : value < 0).length, 12 * 512);
  }
});

test('continuous speech yields bounded chunks without dropping samples', async () => {
  const chunks: Blob[] = [];
  const phrases = new DictationPhrases(16_000, blob => chunks.push(blob));
  for (let n = 0; n < 300; n++) phrases.push(new Float32Array(512).fill(0.1));
  assert.equal(chunks.length, 1);
  phrases.finish();
  assert.equal(chunks.length, 2);
  assert.equal(chunks.reduce((sum, blob) => sum + (blob.size - 44) / 2, 0), 300 * 512);
});
