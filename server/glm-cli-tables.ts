import type { CodexToolResult } from './codex-tools.js';

const json = JSON.stringify;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const simpleKey = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const reads = new Set(['data query', 'data get', 'data aggregate', 'schema entity-set list',
  'schema entity-set show', 'schema find', 'workflow list', 'solution tree']);

// Keep mixed shapes as values. In particular, absent properties must not become null.
function table(items: Record<string, unknown>[]) {
  const common: Record<string, unknown> = Object.create(null), columns: string[] = [];
  const rows: unknown[][] = items.map(() => []);
  function visit(values: unknown[], path: string, depth: number) {
    const first = values[0], encoded = json(first);
    if (path && values.every(v => json(v) === encoded)) {
      common[path] = first;
      return;
    }
    if (depth < 5 && record(first)) {
      const keys = Object.keys(first);
      const shape = json(keys);
      if (keys.length && keys.every(k => simpleKey.test(k) && !['__proto__', 'prototype', 'constructor'].includes(k)) &&
          values.every(v => record(v) && json(Object.keys(v)) === shape)) {
        for (const key of keys) visit(values.map(v => (v as typeof first)[key]), path ? path + '.' + key : key, depth + 1);
        return;
      }
    }
    // Flatten property slots only if the same GUID identifies each column on every row.
    if (path === 'properties' && Array.isArray(first) && first.length && first.every(p => typeof p?.guid === 'string') &&
        values.every(v => Array.isArray(v) && v.length === first.length && first.every((p, i) => p.guid === v[i]?.guid))) {
      first.forEach((_, i) => visit(values.map(v => (v as unknown[])[i]), path + '[' + i + ']', depth + 1));
      return;
    }
    columns.push(path);
    values.forEach((v, i) => rows[i].push(v));
  }
  visit(items, '', 0);
  if (!columns.length || !columns[0] || columns.length > 20) return;
  const packed = { $table: { common, columns, rows } };
  return json(packed).length < json(items).length * 0.9 ? packed : undefined;
}

function pack(value: unknown, depth = 0): unknown {
  if (depth > 6) return value;
  if (Array.isArray(value)) {
    if (value.length >= 3 && value.every(record)) {
      const packed = table(value);
      if (packed) return packed;
    }
    return value.map(v => pack(v, depth + 1));
  }
  if (!record(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k,
    ['readScope', 'agentContext', 'propertyDefinitions', 'warnings', 'errors'].includes(k) ? v : pack(v, depth + 1)]));
}

// Only the GLM model boundary uses this representation. Native CLI and scripted consumers keep JSON.
export function compactGlmCli(name: string, args: unknown, result: CodexToolResult): CodexToolResult {
  if (!result.success || result.imageUrl || result.text.length < 1500 || result.text.length > 200_000) return result;
  const catalog = name === 'fastkore_cli_catalog';
  if (!catalog && (name !== 'fastkore_cli_execute' || !record(args) || !reads.has(String(args.command)) ||
      !Array.isArray(args.args) || args.args.includes('--agent-full'))) return result;
  try {
    const original = JSON.parse(result.text);
    // Noncanonical input can contain duplicate keys or numbers that JS cannot round-trip.
    if (json(original) !== result.text || result.text.includes('"$table"') || original.tableFormat !== undefined) return result;
    const envelope = catalog ? original.capabilities : original;
    if (envelope?.success !== true || envelope.exitCode !== 0 || !envelope.data) return result;
    if ([envelope, envelope.data].some(v => v.success === false || v.partial || v.partialResult || v.error || v.errors?.length)) return result;
    envelope.data = pack(envelope.data);
    const text = json({ tableFormat: '$table заменяет массив. Каждая строка rows содержит значения путей columns по порядку. Поля common одинаковы для всех строк. Индексы с нуля. Для обычного JSON команды доступен --agent-full.', ...original });
    return text.length < result.text.length * 0.92 ? { ...result, text } : result;
  } catch { return result; }
}
