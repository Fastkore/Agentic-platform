import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { compare, quotaFile, type Measurement } from './sol-quota.js';

export function report(rows: Measurement[], minutes = 10080) {
  const excluded: Record<string, number> = {};
  const groups: { key: string; account: string; start: string; end: string; tasks: number; effort?: string; band: string;
    before: number; after: number; pp: number; fresh: number; cached: number; output: number; cachePct: number; elapsedMs: number }[] = [];
  let last: Measurement | undefined;
  for (const r of rows) {
    const c = compare(r, minutes);
    if (typeof c === 'string') { excluded[c] = (excluded[c] ?? 0) + 1; last = undefined; continue; }
    const band = c.cachePct < 50 ? '<50%' : c.cachePct < 90 ? '50–<90%' : '>=90%';
    const key = JSON.stringify([r.boot, c.key, c.reset, band, r.effort]);
    const gap = last ? r.before!.at - last.after!.at : Infinity;
    let g = groups.at(-1);
    if (!g || g.key !== key || g.after !== c.before || gap < 0 || gap > 900_000 || last?.sequence !== r.sequence - 1) {
      g = {key, account:c.key, start:new Date(r.before!.at).toISOString(), end:'', tasks:0, effort:r.effort, band,
        before:c.before, after:c.after, pp:0, fresh:0, cached:0, output:0, cachePct:0, elapsedMs:0};
      groups.push(g);
    }
    const u = r.usage!;
    g.tasks++; g.end = new Date(r.after!.at).toISOString(); g.after = c.after; g.pp = g.before - g.after;
    g.fresh += u.inputTokens - u.cachedInputTokens; g.cached += u.cachedInputTokens;
    g.cachePct = 100 * g.cached / (g.fresh + g.cached); g.output += u.outputTokens;
    g.elapsedMs += r.elapsedMs ?? 0;
    last = r;
  }
  return {minutes, samples:rows.length, excluded, series:groups.map(({key, ...g})=>g)};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = existsSync(quotaFile) ? new DatabaseSync(quotaFile, {readOnly:true}) : undefined;
  try {
    const rows = db?.prepare('SELECT payload FROM samples ORDER BY started, rowid').all().map(r=>JSON.parse(String(r.payload))) ?? [];
    console.log(JSON.stringify(report(rows, Number(process.argv[2] ?? 10080)), null, 2));
  } finally { db?.close(); }
}
