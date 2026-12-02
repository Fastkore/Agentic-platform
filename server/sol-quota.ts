import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Usage } from '../shared/types.js';

export const quotaFile = '/home/node/.codex/sol-quota.sqlite';
type Window = { usedPercent?: number; windowDurationMins?: number | null; resetsAt?: number | null };
export function quotaSnapshot(account?: string | null, bucket?: {
  limitId?: string | null; planType?: string | null; primary?: Window | null; secondary?: Window | null;
}) {
  if (!account || !bucket || (bucket.limitId && bucket.limitId !== 'codex')) return null;
  const windows = [bucket.primary, bucket.secondary].flatMap((w, slot) => {
    if (!w) return [];
    const { usedPercent: used, windowDurationMins: minutes, resetsAt } = w;
    if (used == null || !Number.isFinite(used) || used < 0 || used > 100 ||
        !minutes || !Number.isSafeInteger(minutes) || minutes < 1 ||
        !resetsAt || !Number.isSafeInteger(resetsAt)) return [];
    return [{slot, minutes, resetsAt, used, remaining: 100 - used}];
  });
  if (!windows.length) return null;
  const key = createHash('sha256').update(JSON.stringify([account, bucket.planType])).digest('hex').slice(0, 24);
  return { at: Date.now(), key, windows };
}
type Snapshot = ReturnType<typeof quotaSnapshot>;
type Status = 'running' | 'completed' | 'cancelled' | 'failed';
export interface Measurement {
  id: string; boot: string; sequence: number; started: number; elapsedMs?: number; effort?: string;
  auxiliary: boolean; overlap: boolean; before: Snapshot; after: Snapshot; status: Status; usage?: Usage;
}

function save(row: Measurement) {
  closeSync(openSync(quotaFile, 'a', 0o600));
  const db = new DatabaseSync(quotaFile);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS samples(id TEXT PRIMARY KEY, started INTEGER, payload TEXT)');
    db.prepare('INSERT OR REPLACE INTO samples VALUES (?, ?, ?)').run(row.id, row.started, JSON.stringify(row));
    db.prepare('DELETE FROM samples WHERE started < ?').run(Date.now() - 90 * 86_400_000);
  } finally { db.close(); }
}

// All Codex lanes count as potential interference, even aliases and other models.
export class QuotaJournal {
  private boot = randomUUID();
  private sequence = 0;
  private active = new Set<Measurement>();
  constructor(private persist: (r: Measurement) => void = save) {}
  async begin(read?: () => Promise<Snapshot>, auxiliary = false, effort?: string) {
    const row: Measurement = { id: randomUUID(), boot: this.boot, sequence: ++this.sequence, started: Date.now(),
      effort, auxiliary, overlap: !!this.active.size, before: null, after: null, status: 'running' };
    for (const other of this.active) other.overlap = true;
    this.active.add(row);
    const write = () => { try { this.persist(row); } catch { console.warn('Sol quota journal write failed'); } };
    const sample = async () => { try { return await read!(); } catch { return null; } };
    if (read) { row.before = await sample(); write(); }
    const start = performance.now();
    return {
      usage: (u: Usage) => { row.usage = {inputTokens:u.inputTokens, cachedInputTokens:u.cachedInputTokens, outputTokens:u.outputTokens}; },
      finish: async (status: Status) => {
        row.elapsedMs = Math.round(performance.now() - start);
        row.status = status;
        if (read) { row.after = await sample(); write(); }
        this.active.delete(row);
      },
    };
  }
}

export function compare(row: Measurement, minutes = 10080) {
  const { before, after, usage } = row;
  if (row.status !== 'completed') return row.status;
  if (row.overlap || row.auxiliary) return row.overlap ? 'parallel' : 'auxiliary';
  if (!usage || !usage.inputTokens || usage.cachedInputTokens > usage.inputTokens) return 'missing_usage';
  if (!before || !after) return 'missing_snapshot';
  const prev = before.windows.find(w => w.minutes === minutes);
  const next = after.windows.find(w => w.minutes === minutes);
  if (!prev || !next) return 'missing_window';
  if (before.key !== after.key || prev.slot !== next.slot || prev.resetsAt !== next.resetsAt ||
      next.used < prev.used || after.at < before.at || after.at >= next.resetsAt * 1000) return 'window_changed';
  if (next.used >= 100) return 'exhausted';
  return { before: prev.remaining, after: next.remaining, pp: next.used - prev.used,
    reset: next.resetsAt, key: before.key, cachePct: 100 * usage.cachedInputTokens / usage.inputTokens };
}
