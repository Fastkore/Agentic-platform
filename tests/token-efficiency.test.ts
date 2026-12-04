import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CodexClient } from '../server/codex.js';
import { TurnUsage } from '../server/turn-usage.js';
import { compactGlmCli } from '../server/glm-cli-tables.js';
import { formatFastkoreCliResult } from '../server/fastkore-cli-tools.js';

const usage = (n: number) => ({ inputTokens: n * 100, cachedInputTokens: n * 80, outputTokens: n });
test('App Server counts only the active turn and sets waiting policy only for code-enabled Sol', async () => {
  const client = new CodexClient([fileURLToPath(new URL('./fake-cli.mjs', import.meta.url))], 'worker');
  for (const [model, allowCodeExecution, expected, cli] of [
    ['gpt-6.2-sol', true, true, true], ['gpt-6.2-sol', true, true, false],
    ['gpt-6.2-sol', false, false, true], ['other', true, false, true],
  ] as const) {
    const totals: unknown[] = [];
    const result = await client.run({
      cliPath: process.execPath, workspace: process.cwd(), prompt: 'VERIFY_TURN_USAGE',
      sessionId: '87db344a-98f3-42c8-bba8-c7d9f3dcff11', allowWrite: false,
      developerInstructions: 'keep', consultation: true, model, allowCodeExecution,
      tools: cli ? { definitions: [{ type: 'function', name: 'fastkore_cli_execute', description: '', inputSchema: {} }],
        async call() { throw new Error('Unexpected call'); } } : undefined,
    }, async e => { if (e.kind === 'usage') totals.push(e.usage); }, AbortSignal.timeout(10000));
    assert.deepEqual(totals, [usage(1), usage(2)]);
    assert.deepEqual(result.usage, usage(2));
    const { args, instructions } = JSON.parse(result.response);
    assert.equal(args.includes('features.code_mode.default_exec_yield_time_ms=60000'), expected);
    assert.equal(instructions.includes('yield_time_ms'), expected);
    for (const rule of ['data aggregate', 'считай в exec', 'повторе курсора', 'readScope', 'детализация']) {
      assert.equal(instructions.includes(rule), expected && cli);
    }
    assert.ok(instructions.startsWith('keep'));
  }
});
test('resumed thread excludes history, ignores repeated totals, recovers skipped steps and counter resets', () => {
  const tally = new TurnUsage(true);
  assert.deepEqual(tally.update({ total: usage(9), last: usage(1) }), usage(1));
  assert.equal(tally.update({ total: usage(9), last: usage(1) }), undefined);
  assert.deepEqual(tally.update({ total: usage(12), last: usage(1) }), usage(4));
  assert.deepEqual(tally.update({ total: usage(1), last: usage(1) }), usage(5));
  assert.deepEqual(tally.update({ last: usage(1) }), usage(6));
  assert.deepEqual(tally.update({ total: usage(3), last: usage(1) }), usage(7));
});
test('new thread counts cumulative first event, last-only identical steps both count', () => {
  assert.deepEqual(new TurnUsage(false).update({ total: usage(5), last: usage(2) }), usage(5));
  const tally = new TurnUsage(false);
  tally.update({ last: usage(1) });
  assert.deepEqual(tally.update({ last: usage(1) }), usage(2));
});

test('code-disabled OpenAI sessions expose platform tools directly with the code host off', async () => {
  const client = new CodexClient([fileURLToPath(new URL('./fake-cli.mjs', import.meta.url))], 'worker');
  const definitions = [{ type: 'function' as const, name: 'fastkore_cli_html_show', description: 'HTML', inputSchema: {} }];
  const result = await client.run({
    cliPath: process.execPath, workspace: process.cwd(), prompt: 'VERIFY_TURN_USAGE',
    allowWrite: false, allowCodeExecution: false, model: 'gpt-6.2-astra',
    tools: { definitions, async call() { throw new Error('Unexpected call'); } },
  }, async () => {}, AbortSignal.timeout(10_000));
  const { args, dynamicTools } = JSON.parse(result.response);
  assert.ok(args.includes('features.code_mode_host=false'));
  assert.ok(args.includes('features.code_mode.direct_only_tool_namespaces=["platform"]'));
  assert.deepEqual(dynamicTools.map(({ type, name, tools }: any) => ({ type, name, tools })),
    [{ type: 'namespace', name: 'platform', tools: definitions }]);
});

const command = { command: 'data query', args: [] };
const items = Array.from({length: 25}, (_, i) => ({
  entitySetGuid: 'same-component', guid: String(i), name: 'Заказ ' + i,
  properties: [{ guid: 'price', loaded: true, value: i === 1 ? null : i, displayValue: String(i) }],
  extra: i % 2 ? { note: null } : {},
}));
const data = { items, readScope: { state: 'restricted' }, nextCursor: 'page2', hasMore: true,
  propertyDefinitions: { price: 'Сумма' } };
const result = { success: true, text: JSON.stringify({ success: true, exitCode: 0, data }) };
test('GLM tables keep identifiers, column alignment, null vs missing and scope', () => {
  const packed = JSON.parse(compactGlmCli('fastkore_cli_execute', command, result).text);
  const { columns, common, rows } = packed.data.items.$table;
  assert.deepEqual({ ...packed.data, items }, data);
  assert.equal(common['properties[0].guid'], 'price');
  assert.equal(common['properties[0].loaded'], true);
  assert.equal(rows.length, items.length);
  rows.forEach((row: unknown[], i: number) => {
    assert.equal(row[columns.indexOf('guid')], items[i].guid);
    assert.equal(row[columns.indexOf('properties[0].value')], items[i].properties[0].value);
    assert.deepEqual(row[columns.indexOf('extra')], items[i].extra);
  });
});
test('writes, full JSON, errors, partial responses and unsafe numeric conversions pass through', () => {
  for (const args of [{command:'data update', args:[]}, {...command,args:['--agent-full']}]) {
    assert.equal(compactGlmCli('fastkore_cli_execute', args, result), result);
  }
  for (const text of [result.text.replace('"exitCode":0','"exitCode":5'),
    result.text.replace('"value":0','"value":9007199254740993'), result.text.replace('"items"', '"$table"')]) {
    assert.equal(compactGlmCli('fastkore_cli_execute', command, { ...result, text }).text, text);
  }
});
test('field projection retains access, continuation and property names in both CLI envelopes', () => {
  for (const nested of [false, true]) {
    const payload = nested ? {data} : data;
    const output = formatFastkoreCliResult({ success: true, exitCode: 0, data: payload }, 'data query',
      [nested ? 'data.data.items' : 'data.items']);
    assert.deepEqual(JSON.parse(output.text).data, payload);
  }
});
