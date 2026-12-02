import type { Usage } from '../shared/types.js';

const keys = ['inputTokens', 'cachedInputTokens', 'outputTokens'] as const;
const zero = (): Usage => ({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 });
function counters(value?: Partial<Usage>): Usage | undefined {
  if (!value || value.inputTokens == null || value.outputTokens == null) return;
  const result = zero();
  for (const key of keys) {
    const count = value[key] ?? 0;
    if (!Number.isSafeInteger(count) || count < 0) return;
    result[key] = count;
  }
  return result;
}

// App Server totals span the thread, including turns before resume.
export class TurnUsage {
  private previous?: Usage;
  private sum = zero();
  constructor(private resumed: boolean) {}

  update(event: { total?: Partial<Usage>; last?: Partial<Usage> }): Usage | undefined {
    const total = counters(event.total), last = counters(event.last);
    const prev = this.previous;
    let delta = last;
    if (total) {
      if (prev && keys.every(k => total[k] >= prev[k])) {
        delta = zero();
        for (const k of keys) delta[k] = total[k] - prev[k];
      } else if (!prev && !this.resumed) delta = total;
      this.previous = total;
    } else if (prev && last) {
      // Account for a last-only event until cumulative reporting resumes.
      for (const k of keys) prev[k] += last[k];
    }
    this.resumed = true;
    if (!delta || keys.every(k => delta[k] === 0)) return;
    for (const k of keys) this.sum[k] += delta[k];
    return { ...this.sum };
  }
}
