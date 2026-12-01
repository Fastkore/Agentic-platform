import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import test from 'node:test';
import { RemoteCodexRunner } from '../server/codex-remote.js';
import { fixture } from './library-app.js';
import { scenarios } from './answer-quality-cases.js';

const socket = process.env.BRIDGE_CODEX_SOCKET;
const model = process.env.QUALITY_MODEL;
assert.ok(socket && model, 'Для проверки ответов задайте BRIDGE_CODEX_SOCKET и QUALITY_MODEL.');
const runner = new RemoteCodexRunner(socket);

for (const { id, name, evaluate } of scenarios) {
  test(`${model} / ${name}`, async t => {
    const workerFiles = id === 'document' ? process.env.BRIDGE_CODEX_JOB_FILES : undefined;
    if (id === 'document' && !workerFiles) return t.skip('Для выдачи файла требуется общий каталог BRIDGE_CODEX_JOB_FILES');
    const f = await fixture(undefined, { runner, workerFiles });
    t.after(async () => {
      await f.app.close();
      await rm(f.root, { recursive: true, force: true });
    });
    await f.workspace.settings({ model, reasoningEffort: 'low' });
    await evaluate(f);
  });
}
