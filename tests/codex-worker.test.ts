import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCodexWorker } from '../server/codex-worker.js';
import { RunRecovery } from '../server/run-recovery.js';
import { RemoteCodexRunner } from '../server/codex-remote.js';
import { withFastkoreCliDescription } from '../server/codex-tools.js';
import { Store } from '../server/store.js';
import { Workspace } from '../server/workspace.js';
import type { CodexRunner } from '../server/codex.js';
import type { CliInfo } from '../shared/types.js';

test('the worker offers office tools only for a staged writable job', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'bridge-office-worker-')));
  const workDirectoryId = randomUUID();
  const fake: CodexRunner = {
    inspect: async () => ({ path: '/fake', version: '0.167.1', authentication: 'chatgpt', status: 'Fixture' }),
    run: async request => {
      const available = request.tools?.definitions.some(tool => tool.name === 'workspace_office');
      assert.equal(!!available, request.allowWrite);
      if (available) {
        assert.equal(request.workspace, path.join(root, workDirectoryId));
        const result = await request.tools!.call('workspace_office', { program: 'sh', args: [] }, AbortSignal.timeout(1000));
        assert.equal(result.success, false);
      }
      return { response: 'Completed' };
    },
  };
  const worker = createCodexWorker(fake, root);
  try {
    await mkdir(path.join(root, workDirectoryId));
    for (const id of [undefined, workDirectoryId]) {
      const response = await worker.inject({ method: 'POST', url: '/run', payload: { prompt: 'Test', workDirectoryId: id } });
      assert.match(response.body, /"response":"Completed"/);
    }
  } finally {
    await worker.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('isolated worker transports login status, limits and chat over a private socket', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'bridge-worker-'));
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\bridge-' + randomUUID() : path.join(root, 'worker.sock');
  const store = new Store(root);
  let authentication: CliInfo['authentication'] = 'signed-out';
  const sessionId = randomUUID();
  const usage = { inputTokens: 3, cachedInputTokens: 0, outputTokens: 2 };
  let usedPercent = 11;
  const limits = () => ({ buckets: [{ name: 'Codex', windows: [{ usedPercent, windowDurationMins: 300, resetsAt: null }] }], resetsAvailable: null });
  const fake: CodexRunner = {
    inspect: async () => ({ path: '/fake', version: '0.167.1', authentication, status: 'Fixture' }),
    listModels: async () => ({ models: [{ id: 'test', name: 'Test', description: '', isDefault: true }], fetchedAt: new Date().toISOString(), source: 'codex' }),
    readLimits: async () => limits(),
    run: async (request, event) => {
      assert.equal(request.workspace, '/runner');
      assert.equal(request.allowWrite, false);
      assert.ok(request.prompt.endsWith('Только тестовый текст.'));
      assert.match(request.developerInstructions!, /Общие инструкции агента/);
      if (request.tools?.definitions.some(tool => tool.name === 'fastkore_GetCurrentUserInfo')) assert.deepEqual(await request.tools.call('fastkore_GetCurrentUserInfo', {}, new AbortController().signal), { success: true, text: 'Пользователь ERP' });
      if (request.tools?.definitions.some(tool => tool.name === 'knowledge')) {
        const result = await request.tools.call('knowledge', { action: 'index', section: 'fastkore' }, new AbortController().signal);
        assert.equal(result.success, true);
        assert.equal(JSON.parse(result.text).files.length, 4);
      }
      await event({ kind: 'session', text: sessionId });
      await event({ kind: 'message', text: 'Проверено.' });
      await event({ kind: 'usage', usage });
      usedPercent = 12;
      return { sessionId, response: 'Проверено.', usage };
    },
  };
  const worker = createCodexWorker(fake);
  const remote = new RemoteCodexRunner(socket);
  const workspace = new Workspace(store, remote);
  try {
    await worker.listen({ path: socket });
    const project = await workspace.addProject(root, 'Тест');
    const chat = await workspace.addChat(project.id);
    assert.equal((await workspace.codexConnection())?.authentication, 'signed-out');
    assert.equal(await workspace.limits(), null);
    await assert.rejects(workspace.send(project.id, chat.id, 'Только тестовый текст.', []), /вход в ChatGPT/i);
    assert.equal(workspace.queuedRuns.length, 0);
    authentication = 'chatgpt';
    assert.equal((await workspace.codexConnection(true))?.authentication, 'chatgpt');
    assert.deepEqual(await workspace.limits(), limits());
    assert.equal(workspace.codexLimitsRevision, 0);
    assert.equal((await workspace.models()).models[0].id, 'test');
    await assert.rejects(workspace.send(project.id, chat.id, 'Только тестовый текст.', ['file']), /вложение не найдено/i);
    const run = await workspace.send(project.id, chat.id, 'Только тестовый текст.', []);
    const deadline = Date.now() + 5000;
    while (!run.completedAt && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(run.status, 'complete');
    assert.equal(run.response, 'Проверено.');
    assert.deepEqual(run.usage, usage);
    assert.equal(chat.sessionId, sessionId);
    assert.equal(workspace.codexLimitsRevision, 1);
    assert.deepEqual(await workspace.limits(), limits());
    const recovery = new RunRecovery();
    const toolRun = await remote.run({ allowRunRecovery: true, cliPath: '/unused', workspace: '/unused', allowWrite: false, prompt: 'Только тестовый текст.',
      developerInstructions: 'Общие инструкции агента', tools: {
        definitions: [{ type: 'function', name: 'fastkore_GetCurrentUserInfo', description: 'ERP identity', inputSchema: { type: 'object' } }],
        async call(name, args, signal) {
          assert.equal(name, 'fastkore_GetCurrentUserInfo'); assert.deepEqual(args, {});
          recovery.pause(run.id, 'old', 'window', () => assert.fail('unexpected timeout'));
          setTimeout(() => recovery.finish(run.id), 25);
          await recovery.wait(run.id, signal);
          return { success: true, text: 'Пользователь ERP' };
        },
      },
    }, async () => {}, new AbortController().signal);
    assert.equal(toolRun.response, 'Проверено.');
  } finally {
    await workspace.shutdown();
    await worker.close();
    await rm(root, { recursive: true, force: true });
  }
});
test('the worker accepts a large tool response only for a CLI call with its own requested limit', async () => {
  const id = randomUUID();
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\bridge-' + id : path.join(tmpdir(), 'bridge-' + id + '.sock');
  const controller = new AbortController();
  const text = 'Ж'.repeat(186_687);
  const fake: CodexRunner = {
    inspect: async () => ({ path: '/fake', version: 'test', authentication: 'chatgpt', status: '' }),
    run: async (request, _event, signal) => {
      const name = request.prompt === 'other tool' ? 'knowledge' : 'fastkore_cli_execute';
      const args = request.prompt === 'default CLI' ? {} : { maxResponseChars: 200_000 };
      const result = await request.tools!.call(name, args, signal);
      assert.equal(result.text, text);
      return { response: 'Received' };
    },
  };
  const worker = createCodexWorker(fake), remote = new RemoteCodexRunner(socket);
  const input = { cliPath: '/unused', workspace: '/unused', allowWrite: false, tools: {
    definitions: ['fastkore_cli_execute', 'knowledge'].map(name => ({ type: 'function' as const, name, description: 'Fixture', inputSchema: { type: 'object' } })),
    call: async () => ({ success: true, text }),
  } };
  const run = (prompt: string) => remote.run({ ...input, prompt }, async () => {}, controller.signal);
  try {
    await worker.listen({ path: socket });
    assert.equal((await run('expanded CLI')).response, 'Received');
    await assert.rejects(run('default CLI'), /отклонил запрос/);
    await assert.rejects(run('other tool'), /отклонил запрос/);
  } finally { controller.abort(); await worker.close(); }
});

test('the worker admits an ephemeral specialist only while its main turn is waiting for a consultation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'bridge-worker-consultation-'));
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\bridge-' + randomUUID() : path.join(root, 'worker.sock');
  const fake: CodexRunner = {
    inspect: async () => ({ path: '/fake', version: 'test', authentication: 'chatgpt', status: '' }),
    async run(request, _event, signal) {
      if (request.consultation) {
        assert.equal(request.ephemeral, true);
        assert.equal(request.sessionId, undefined);
        assert.equal(request.allowWrite, false);
        const tool = await request.tools!.call('library_list', {}, signal);
        return { response: tool.text };
      }
      const tool = await request.tools!.call('consult_specialist', {}, signal);
      return { response: tool.text };
    },
  };
  const worker = createCodexWorker(fake);
  const remote = new RemoteCodexRunner(socket);
  const signal = new AbortController().signal;
  const request = { cliPath: '/unused', workspace: '/unused', allowWrite: false, prompt: 'Проверить вопрос' };
  const toolDefinition = (name: string) => ({ type: 'function' as const, name, description: name, inputSchema: { type: 'object' } });
  const child = { ...request, consultation: true, ephemeral: true, tools: {
    definitions: [toolDefinition('library_list')],
    async call() { return { success: true, text: 'Источники проверены.' }; },
  } };
  try {
    await worker.listen({ path: socket });
    await assert.rejects(remote.run(child, async () => {}, signal), { statusCode: 409 });
    const parent = await remote.run({ ...request, tools: {
      definitions: [toolDefinition('consult_specialist')],
      async call(_name, _args, signal) {
        await assert.rejects(remote.run({ ...child, sessionId: randomUUID() }, async () => {}, signal), { statusCode: 409 });
        const result = await remote.run(child, async () => {}, signal);
        return { success: true, text: result.response };
      },
    } }, async () => {}, signal);
    assert.equal(parent.response, 'Источники проверены.');
  } finally {
    await worker.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('CLI tools expose only fixed offline descriptions and recheck the session', async () => {
  const calls: string[] = [];
  let authorized = true;
  const tools = withFastkoreCliDescription({ definitions: [], call: async () => ({ success: false, text: '' }) }, async command => {
    calls.push(command);
    return { authenticated: false, erpReadAvailable: false };
  }, () => { if (!authorized) throw new Error('Session ended'); });
  const signal = new AbortController().signal;
  assert.equal((await tools.call('fastkore_cli_describe', { command: 'data query', password: 'ignored' }, signal)).success, false);
  assert.equal((await tools.call('fastkore_cli_describe', { command: 'data delete' }, signal)).success, false);
  assert.deepEqual(calls, []);
  assert.match((await tools.call('fastkore_cli_describe', { command: 'data query' }, signal)).text, /"erpReadAvailable":false/);
  authorized = false;
  await assert.rejects(tools.call('fastkore_cli_describe', { command: 'data get' }, signal), /Session ended/);
  assert.deepEqual(calls, ['data-query']);
});

test('different providers share the same execution limit', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'bridge-parallel-'));
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { ExecutionAccountStore } = await import('../server/execution-accounts.js');
  const store = new ExecutionAccountStore(root);
  const gemini = await store.create('Google', 'gemini');
  await mkdir(path.join(store.home(gemini.id), '.gemini'), { recursive: true });
  await writeFile(path.join(store.home(gemini.id), '.gemini', 'oauth_creds.json'), JSON.stringify({ refresh_token: 'private-google' }));
  const glm = await store.create('GLM', 'glm');
  await writeFile(path.join(store.home(glm.id), 'config.toml'), 'model_provider = "ZAI"\nexperimental_bearer_token = "zai-key-1234567890abcdef1234567890"\n');
  await store.activate(gemini.id);
  await store.activate(glm.id);
  const sessionId = randomUUID();
  const gates = new Map<string, () => void>();
  const started = new Set<string>();
  store.runner = (id = store.active) => {
    const provider = id === gemini.id ? 'gemini' : 'glm';
    return {
      inspect: async () => ({ path: '', version: 'fake', authentication: provider === 'gemini' ? 'google' as const : 'glm' as const, status: '', provider }),
      listModels: async () => ({ models: [{ id: 'gm-x', name: 'X', description: '', isDefault: true }], fetchedAt: new Date().toISOString(), source: provider as 'gemini' | 'glm' }),
      readLimits: async () => null,
      run: async (request: { prompt: string }, event: (input: unknown) => Promise<void>) => {
        started.add(provider);
        await new Promise<void>(resolve => gates.set(provider, resolve));
        await event({ kind: 'session', text: sessionId });
        return { sessionId, response: 'OK-' + provider };
      },
    } as unknown as ReturnType<typeof store.runner>;
  };
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\bridge-par-' + randomUUID() : path.join(root, 'worker.sock');
  const worker = createCodexWorker(undefined, undefined, store);
  try {
    await worker.listen({ path: socket });
    const pendingGemini = worker.inject({ method: 'POST', url: '/run', payload: { prompt: 'Первый', model: 'gemini/gm-x', executionConcurrency: 2 } });
    const pendingGlm = worker.inject({ method: 'POST', url: '/run', payload: { prompt: 'Второй', model: 'glm/gm-x', executionConcurrency: 2 } });
    const deadline = Date.now() + 5000;
    while (gates.size < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(started.has('gemini') && started.has('glm'), 'both providers must be running at the same time');
    const blocked = await worker.inject({ method: 'POST', url: '/run', payload: { prompt: 'Третий', model: 'gemini/gm-x', executionConcurrency: 2 } });
    assert.equal(blocked.statusCode, 409);
    assert.match(JSON.parse(blocked.body).error, /занят/);
    gates.get('gemini')!(); gates.get('glm')!();
    const first = await pendingGemini, second = await pendingGlm;
    assert.equal(JSON.parse(first.body.trim().split('\n').at(-1)!).result.response, 'OK-gemini');
    assert.equal(JSON.parse(second.body.trim().split('\n').at(-1)!).result.response, 'OK-glm');
  } finally { for (const release of gates.values()) release(); await worker.close(); store.close(); await rm(root, { recursive: true, force: true }); }
});

test('the shared limit serves eight Codex sessions and rejects duplicate sessions', async () => {
  const gates = new Map<string, () => void>();
  const worker = createCodexWorker({
    inspect: async () => ({ path: '', version: 'fake', authentication: 'chatgpt', status: '' }),
    async run(request) {
      await new Promise<void>(resolve => gates.set(request.prompt, resolve));
      return { response: request.prompt };
    },
  });
  const limit = 8;
  const run = (prompt: string, sessionId: string) => worker.inject({ method: 'POST', url: '/run', payload: { prompt, sessionId, executionConcurrency: limit } });
  const waitFor = async (slots: number) => {
    const deadline = Date.now() + 5000;
    while (gates.size < slots && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(gates.size, slots);
  };
  const firstSession = randomUUID();
  try {
    const first = run('first', firstSession);
    await waitFor(1);
    assert.equal((await run('duplicate', firstSession.toUpperCase())).statusCode, 409);
    const others = Array.from({ length: 7 }, (_, i) => run('job-' + i, randomUUID()));
    await waitFor(8);
    assert.deepEqual((await worker.inject('/health')).json().concurrency, limit);
    assert.equal((await run('ninth', randomUUID())).statusCode, 409);
    gates.get('first')!();
    await first;
    const resumed = run('resumed', firstSession);
    await waitFor(9);
    for (const release of gates.values()) release();
    assert.match((await resumed).body, /"response":"resumed"/);
    assert.ok((await Promise.all(others)).every(result => result.statusCode === 200));
  } finally {
    for (const release of gates.values()) release();
    await worker.close();
  }
});

test('parallel specialist consultations keep their parent cancellation and tool results separate', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'bridge-consult-parallel-'));
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { ExecutionAccountStore } = await import('../server/execution-accounts.js');
  const accounts = new ExecutionAccountStore(root);
  const google = await accounts.create('Google', 'gemini');
  await mkdir(path.join(accounts.home(google.id), '.gemini'));
  await writeFile(path.join(accounts.home(google.id), '.gemini', 'oauth_creds.json'), '{"refresh_token":"fixture"}');
  await writeFile(path.join(root, 'auth.json'), '{"tokens":{"access_token":"fixture"}}');
  await accounts.activate(google.id); await accounts.activate('default');
  const children = new Map<string, { signal: AbortSignal; release: () => void }>();
  accounts.runner = (id = accounts.active) => ({
    inspect: async () => ({ path: '', version: 'fake', authentication: id === 'default' ? 'chatgpt' : 'google', status: '' }),
    run: async (request, _event, signal) => {
      if (request.consultation) {
        await new Promise<void>((resolve, reject) => {
          children.set(id, { signal, release: resolve });
          signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true });
        });
        return { response: id };
      }
      const result = await request.tools!.call('consult_specialist', {}, signal);
      return { response: result.text };
    },
  });
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\consult-' + randomUUID() : path.join(root, 'worker.sock');
  const worker = createCodexWorker(undefined, undefined, accounts), remote = new RemoteCodexRunner(socket);
  const stopA = new AbortController();
  const base = { cliPath: '', workspace: root, allowWrite: false, prompt: 'Test' };
  const parent = (model: string, signal: AbortSignal) => remote.run({ ...base, model, tools: {
    definitions: [{ type: 'function', name: 'consult_specialist', description: '', inputSchema: { type: 'object' } }],
    call: async (_name, _args, childSignal) => {
      const result = await remote.run({ ...base, model, consultation: true, ephemeral: true }, async () => {}, childSignal);
      return { success: true, text: result.response };
    },
  } }, async () => {}, signal);
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!check()) { if (Date.now() > deadline) throw Error('timeout'); await new Promise(resolve => setTimeout(resolve, 10)); }
  };
  try {
    await worker.listen({ path: socket });
    const a = parent('codex/test', stopA.signal).then(() => 'completed', () => 'cancelled');
    const b = parent('gemini/test', AbortSignal.timeout(10000));
    await until(() => children.size === 2);
    stopA.abort(); await until(() => children.get('default')!.signal.aborted);
    assert.equal(children.get(google.id)!.signal.aborted, false);
    children.get(google.id)!.release();
    assert.equal((await b).response, google.id);
    assert.equal(await a, 'cancelled');
  } finally {
    stopA.abort(); for (const child of children.values()) child.release(); await worker.close(); await rm(root, { recursive: true, force: true });
  }
});

test('an administrator can stop, reactivate, remove and reconnect Antigravity while another account is busy', async () => {
  const { writeFile } = await import('node:fs/promises');
  const { ExecutionAccountStore } = await import('../server/execution-accounts.js');
  const { ExecutionAccountStopped } = await import('../server/codex.js');
  const root = await mkdtemp(path.join(tmpdir(), 'bridge-force-account-'));
  const accounts = new ExecutionAccountStore(root);
  const agy = await accounts.create('Antigravity', 'antigravity');
  await writeFile(path.join(accounts.home(agy.id), '.antigravity-connected.json'), JSON.stringify({ session: 'fixture' }));
  await writeFile(path.join(root, 'auth.json'), JSON.stringify({ tokens: { access_token: 'fixture' } }));
  await accounts.activate(agy.id);
  const originalHome = accounts.home(agy.id);
  const otherEntered = Promise.withResolvers<void>(), finishOther = Promise.withResolvers<void>();
  accounts.runner = id => ({
    inspect: async () => ({ path: '', version: 'test', authentication: id === agy.id ? 'google' : 'chatgpt', status: '' }),
    run: async (request, _event, signal) => {
      if (id === 'default') {
        otherEntered.resolve();
        await finishOther.promise;
        signal.throwIfAborted();
        return { response: 'other completed' };
      }
      const result = await request.tools!.call('knowledge', {}, signal);
      signal.throwIfAborted();
      return { response: result.text };
    },
  });
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\account-' + randomUUID() : path.join(root, 'worker.sock');
  const worker = createCodexWorker(undefined, undefined, accounts), remote = new RemoteCodexRunner(socket);
  const signal = AbortSignal.timeout(15000);
  const base = { cliPath: '', workspace: root, allowWrite: false, prompt: 'Test', executionConcurrency: 2 };
  try {
    await worker.listen({ path: socket });
    const other = remote.run({ ...base, model: 'codex/test' }, async () => {}, signal);
    await otherEntered.promise;
    for (const action of ['deactivate', 'remove'] as const) {
      const toolEntered = Promise.withResolvers<void>();
      let toolAborted = false;
      const run = remote.run({ ...base, model: 'antigravity/test', tools: {
        definitions: [{ type: 'function', name: 'knowledge', description: 'test', inputSchema: { type: 'object' } }],
        call: async (_name, _args, stop) => {
          toolEntered.resolve();
          await new Promise<void>(resolve => stop.addEventListener('abort', () => { toolAborted = true; resolve(); }, { once: true }));
          return { success: false, text: '' };
        },
      } }, async () => {}, signal);
      const cancelled = assert.rejects(run, ExecutionAccountStopped);
      await toolEntered.promise;
      assert.equal((await remote.accountAction(action, agy.id)).accounts.some((a: { id: string; active: boolean }) => a.id === agy.id && a.active), false);
      await cancelled;
      assert.equal(toolAborted, true);
      if (action === 'deactivate') {
        assert.equal((await accounts.list()).accounts.find(a => a.id === agy.id)?.signedIn, true);
        await remote.accountAction('activate', agy.id);
      }
    }
    const replacement = await remote.accountAction('create', undefined, 'Antigravity', 'antigravity');
    assert.notEqual(accounts.home(replacement.id), originalHome);
    finishOther.resolve();
    assert.equal((await other).response, 'other completed');
  } finally { finishOther.resolve(); await worker.close(); await rm(root, { recursive: true, force: true }); }
});

test('freeing one of two GLM slots does not lose the other controller', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'bridge-glm-slots-'));
  const { writeFile } = await import('node:fs/promises');
  const { ExecutionAccountStore } = await import('../server/execution-accounts.js');
  const accounts = new ExecutionAccountStore(root), account = await accounts.create('GLM', 'glm');
  await writeFile(path.join(accounts.home(account.id), 'config.toml'), 'experimental_bearer_token = "fixture-key-12345678901234567890"\n');
  await accounts.activate(account.id);
  const gates = new Map<string, () => void>();
  accounts.runner = () => ({
    inspect: async () => ({ path: '', version: 'fake', authentication: 'glm', status: '' }),
    run: async request => { await new Promise<void>(resolve => gates.set(request.prompt, resolve)); return { response: request.prompt }; },
  });
  const worker = createCodexWorker(undefined, undefined, accounts);
  const run = (prompt: string) => worker.inject({ method: 'POST', url: '/run', payload: { prompt, model: 'glm/glm-test', executionConcurrency: 2 } });
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!check()) { if (Date.now() > deadline) throw Error('timeout'); await new Promise(resolve => setTimeout(resolve, 10)); }
  };
  try {
    const a = run('a'), b = run('b'); await until(() => gates.size === 2);
    assert.equal((await run('full')).statusCode, 409);
    gates.get('a')!(); await a;
    const c = run('c'); await until(() => gates.has('c'));
    assert.equal((await run('still-full')).statusCode, 409);
    gates.get('b')!(); gates.get('c')!();
    assert.match((await b).body, /"response":"b"/); assert.match((await c).body, /"response":"c"/);
  } finally { for (const release of gates.values()) release(); await worker.close(); await rm(root, { recursive: true, force: true }); }
});
