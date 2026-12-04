import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../server/store.js';
import { Workspace } from '../server/workspace.js';
import { CodexClient, type CodexRequest, type CodexRunner } from '../server/codex.js';
import { markErpDispatch } from '../server/run-recovery.js';
import { FastkoreSso } from '../server/fastkore.js';
import { FastkoreMcp } from '../server/fastkore-mcp.js';
import { FastkoreCli } from '../server/fastkore-cli.js';
import { createApp } from '../server/app.js';
import { assistantName, assistantProjectId, type FastkoreRole } from '../shared/types.js';
import { fastkorePrompt } from '../server/fastkore-prompt.js';
import { parseFastkoreContext } from '../shared/fastkore-context.js';
import { erpBrowser, seedLegacyInstallation } from './erp-browser.js';

const password = 'Test-password-for-fastis-2026';

async function fixture(run?: CodexRunner['run'], withDelegation = false) {
  const root = await mkdtemp(path.join(tmpdir(), 'bridge-fastis-'));
  const directory = path.join(root, 'project-a');
  await mkdir(directory);
  const dataDir = path.join(root, 'data');
  const store = new Store(dataDir);
  const cli = new CodexClient([fileURLToPath(new URL('./fake-cli.mjs', import.meta.url))]);
  const workspace = new Workspace(store, {
    isolated: true,
    inspect: (_path, signal) => cli.inspect(process.execPath, signal),
    listModels: () => cli.listModels(process.execPath),
    run: run ?? ((input, events, signal) => cli.run({ ...input, cliPath: process.execPath }, events, signal)),
  });
  await workspace.settings({ cliPath: process.execPath, includePreviews: false });
  const project = await workspace.addProject(directory, 'Проект Альфа');
  const erp = erpBrowser(undefined, withDelegation);
  const app = await createApp(workspace, { ...erp.options });
  const req = erp.request(app);
  const boot = (await app.inject({ method: 'POST', url: '/api/local-login', headers: { host: 'localhost:8787', 'x-bridge-local': '1' } })).json();
  const setup = await req('POST', '/api/auth/setup', boot.token, { username: 'boss', name: 'Руководитель', password });
  assert.equal(setup.statusCode, 200);
  const admin = setup.json().token as string;
  const enter = await erp.pair(app, admin);
  async function employee(username: string, roles: FastkoreRole[] = [{ id: randomUUID(), name: username }]) {
    const { user, cookie, projectRoles } = await enter(username, undefined, roles);
    assert.equal((await req('PATCH', '/api/users/' + user.id, admin, { roleId: 'employee' })).statusCode, 200);
    return { id: user.id, token: cookie, projectRoles, role: projectRoles[0] };
  }
  const setRoleAssistant = async (installationId: string, roleId: string, assistant: boolean, revision = 0) => {
    const res = await req('PATCH', `/api/admin/erp-roles/${encodeURIComponent(installationId)}/${encodeURIComponent(roleId)}/permissions`, admin, {
      mcp: true, cli: true, assistant, revision,
    });
    assert.equal(res.statusCode, 200);
    return res.json();
  };
  return { root, dataDir, store, workspace, project, erp, app, req, admin, enter, employee, setRoleAssistant };
}

async function waitIdle(workspace: Workspace) {
  const deadline = Date.now() + 10_000;
  while (workspace.busy) {
    assert.ok(Date.now() < deadline, 'Workspace remained busy');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test('Android resumes one live model call across two SSO exchanges and stops on an uncertain write', async t => {
  const sessions = new Set<string>();
  let writes = 0, modelCalls = 0;
  let uncertain = false, denyReads = false;
  t.mock.method(FastkoreMcp.prototype, 'prepare', async function (this: FastkoreMcp, credential: {id: string}) {
    const definitions = ['fastkore_GetOrders', 'fastkore_UpdateOrder'].map(name => ({ name, type: 'function', inputSchema: {}, description: name }));
    return { tools: { definitions, call: async (name: string) => {
      if (name === 'fastkore_UpdateOrder') {
        if (!sessions.size) {
          sessions.add(credential.id);
          await this.invalidate(credential.id, 'expired');
          return { success: false, text: 'CLI ticket denied before dispatch' };
        }
        markErpDispatch();
        writes++;
        return { success: !uncertain, text: uncertain ? 'outcome unknown' : 'saved' };
      }
      sessions.add(credential.id);
      if (sessions.size < 3 || denyReads) {
        await this.invalidate(credential.id, 'expired');
        return { success: false, text: 'denied' };
      }
      return { success: true, text: 'orders' };
    } } };
  });
  const f = await fixture(async (input, _events, signal) => {
    modelCalls++;
    assert.match(input.prompt, /Для MCP выбери операцию/);
    assert.doesNotMatch(input.prompt, /Имя инструмента CLI/);
    assert.ok(input.tools);
    await input.tools.call('fastkore_UpdateOrder', {}, signal);
    signal.throwIfAborted();
    assert.equal((await input.tools.call('fastkore_GetOrders', {}, signal)).text, 'orders');
    return { sessionId: randomUUID(), response: 'Готово.' };
  }, true);
  try {
    const role = { id: randomUUID(), name: 'Сотрудник' }, external = randomUUID();
    const user = await f.enter('Анна', external, [role]);
    const installation = user.projectRoles[0].installationId;
    await f.setRoleAssistant(installation, role.id, true);
    assert.equal((await f.req('PATCH', '/api/admin/fastkore/installations/' + installation, f.admin,
      { mcpUrl: 'https://erp.example.test/webapi/mcp' })).statusCode, 200);
    let { cookie } = await f.enter('Анна', external, [role]);
    const window = { 'x-fastkore-window': randomUUID() };
    const chat = (await f.req('POST', '/api/assistant/chats', cookie, {})).json();
    const send = async () => (await f.req('POST', '/api/assistant/chats/' + chat.id + '/messages', cookie,
      { text: 'Проверка' }, window)).json().id;
    const runId = await send();
    const tokens = new Set<string>();
    for (let i = 0; i < 2; i++) {
      let token: string | undefined;
      for (let poll = 0; poll < 100 && !token; poll++) {
        token = (await f.req('GET', '/api/status', cookie, undefined, window)).json().recoveryId;
        if (!token) await new Promise(resolve => setTimeout(resolve, 30));
      }
      assert.match(token ?? '', /^[A-Za-z0-9_-]{43}$/);
      tokens.add(token!);
      assert.equal((await f.req('GET', '/api/status', cookie, undefined,
        { 'x-fastkore-window': randomUUID() })).json().recoveryId, undefined);
      assert.equal(f.workspace.activeRuns[0]?.id, runId);
      cookie = (await f.enter('Анна', external, [role], cookie, token)).cookie;
    }
    await waitIdle(f.workspace);
    assert.equal(f.store.state.runs.find(r => r.id === runId)?.status, 'complete');
    assert.equal(tokens.size, 2);
    assert.equal(modelCalls, 1);
    assert.equal(writes, 1);
    uncertain = true;
    const failed = await send();
    await waitIdle(f.workspace);
    assert.equal(f.store.state.runs.find(r => r.id === failed)?.status, 'cancelled');
    assert.match(f.store.state.runs.find(r => r.id === failed)?.error ?? '', /Проверьте результат/);
    assert.equal(writes, 2);

    uncertain = false;
    denyReads = true;
    for (const action of ['unrelated-login', 'different-user', 'role-change', 'logout', 'tool-permission']) {
      cookie = (await f.enter('Анна', external, [role])).cookie;
      const id = await send();
      let token: string | undefined;
      for (let poll = 0; poll < 100 && !token; poll++) {
        token = (await f.req('GET', '/api/status', cookie, undefined, window)).json().recoveryId;
        if (!token) await new Promise(resolve => setTimeout(resolve, 30));
      }
      assert.ok(token, action);
      const priorCalls = modelCalls;
      if (action === 'logout') await f.req('POST', '/api/auth/logout', cookie);
      else if (action === 'tool-permission') {
        assert.equal((await f.req('PATCH', '/api/admin/erp-roles/' + installation + '/' + role.id + '/permissions',
          f.admin, { revision: 1, mcp: false, cli: true, assistant: true })).statusCode, 200);
      } else await f.enter('Анна', action === 'different-user' ? randomUUID() : external,
        action === 'role-change' ? [] : [role], cookie, action === 'unrelated-login' ? undefined : token);
      await waitIdle(f.workspace);
      assert.equal(f.store.state.runs.find(r => r.id === id)?.status, 'cancelled', action);
      assert.equal(modelCalls, priorCalls, action);
    }
  } finally { await f.app.close(); }
});

test('closing an Android window lets its job finish, while denial stops a detached job', async t => {
  let started = Promise.withResolvers<void>();
  let proceed = Promise.withResolvers<void>();
  let denied = false;
  t.mock.method(FastkoreMcp.prototype, 'prepare', async function (this: FastkoreMcp, credential: { id: string }) {
    return { tools: { definitions: [{ name: 'fastkore_GetOrders', type: 'function', inputSchema: {}, description: 'orders' }],
      call: async () => {
        if (denied) await this.invalidate(credential.id, 'mcp_token_denied');
        return { success: !denied, text: denied ? 'denied' : 'orders' };
      } } };
  });
  const f = await fixture(async (input, _events, signal) => {
    started.resolve();
    await proceed.promise;
    const result = await input.tools!.call('fastkore_GetOrders', {}, signal);
    signal.throwIfAborted();
    return { sessionId: randomUUID(), response: result.text };
  }, true);
  try {
    const external = randomUUID(), role = { id: randomUUID(), name: 'Сотрудник' };
    const employee = await f.enter('Анна', external, [role]);
    const installation = employee.projectRoles[0].installationId;
    await f.setRoleAssistant(installation, role.id, true);
    await f.req('PATCH', '/api/admin/fastkore/installations/' + installation, f.admin, { mcpUrl: 'https://erp.example.test/webapi/mcp' });
    let { cookie } = await f.enter('Анна', external, [role]);
    const chat = (await f.req('POST', '/api/assistant/chats', cookie, {})).json();
    const sso = new FastkoreSso(f.store, f.erp.options.ssoKey!, f.erp.options.publicOrigin!);
    for (denied of [false, true]) {
      const run = await f.req('POST', '/api/assistant/chats/' + chat.id + '/messages', cookie, { text: 'Заказы' }, { 'x-fastkore-window': randomUUID() });
      assert.equal(run.statusCode, 202);
      await started.promise;
      assert.equal((await f.req('POST', '/api/auth/close-window', cookie)).statusCode, 200);
      assert.equal((await f.req('GET', '/api/status', cookie)).statusCode, 401);
      const session = f.store.state.security!.credentials.find(c => c.windowClosed)!;
      assert.ok(sso.openDelegation(session, session.erpDelegation!.revision));
      cookie = (await f.enter('Анна', external, [role], cookie)).cookie;
      proceed.resolve();
      await waitIdle(f.workspace);
      const stored = f.store.state.runs.find(r => r.id === run.json().id);
      assert.equal(stored?.status, denied ? 'cancelled' : 'complete');
      if (denied) assert.match(stored?.error ?? '', /ERP отклонила/);
      assert.ok(!f.store.state.security!.credentials.some(c => c.id === session.id));
      const reopened = await f.req('GET', '/api/assistant/chats/' + chat.id, cookie);
      assert.equal(reopened.statusCode, 200);
      assert.match(reopened.body, /orders/);
      started = Promise.withResolvers<void>();
      proceed = Promise.withResolvers<void>();
    }
  } finally { proceed.resolve(); await f.app.close(); }
});

test('only the running ERP job can outlive its window, until the grant ends or access is revoked', async t => {
  const oldSocket = process.env.BRIDGE_FASTKORE_CLI_SOCKET;
  process.env.BRIDGE_FASTKORE_CLI_SOCKET = 'test-runner';
  t.after(() => {
    if (oldSocket === undefined) delete process.env.BRIDGE_FASTKORE_CLI_SOCKET;
    else process.env.BRIDGE_FASTKORE_CLI_SOCKET = oldSocket;
  });
  t.mock.method(FastkoreCli.prototype, 'checkTrust', async () => ({ htmlFields: false }));
  let reads = 0, denyTicket = false;
  t.mock.method(FastkoreCli.prototype, 'run', async (_operation, sso, current, forget) => {
    const credential = current();
    assert.ok(sso.openDelegation(credential, credential.erpDelegation.revision));
    if (denyTicket) {
      await forget(credential.id);
      throw new Error('ERP denied the CLI ticket');
    }
    reads++;
    return { success: true, exitCode: 0, data: { count: 1 } };
  });
  const now = Date.now;
  let offset = 0;
  t.mock.method(Date, 'now', () => now() + offset);
  let started = Promise.withResolvers<AbortSignal>();
  let resume = Promise.withResolvers<void>();
  const f = await fixture(async (input, _events, signal) => {
    started.resolve(signal);
    await resume.promise;
    signal.throwIfAborted();
    const result = await input.tools!.call('fastkore_cli_execute', { command: 'data query', args: [] }, signal);
    assert.equal(result.success, true, result.text);
    return { sessionId: randomUUID(), response: 'Готово' };
  }, true);
  try {
    const external = randomUUID(), role = { id: randomUUID(), name: 'Тест' };
    const first = await f.enter('Анна', external, [role]);
    await f.setRoleAssistant(first.projectRoles[0].installationId, role.id, true);
    for (const scenario of ['complete', 'logout', 'role removed', 'grant expired', 'ERP denied', 'CLI disabled']) {
      started = Promise.withResolvers<AbortSignal>();
      resume = Promise.withResolvers<void>();
      const { cookie } = await f.enter('Анна', external, [role]);
      const chat = (await f.req('POST', '/api/assistant/chats', cookie, {})).json();
      const url = '/api/assistant/chats/' + chat.id + '/messages';
      const run = await f.req('POST', url, cookie, { text: 'Проверка' });
      assert.equal(run.statusCode, 202, run.body);
      const signal = await started.promise;
      const id = f.store.state.jobs!.find(j => j.runId === run.json().id)!.credentialId!;
      const queued = scenario === 'complete' ? await f.req('POST', url, cookie, { text: 'В очереди' }) : undefined;
      const before = reads;
      offset += 31 * 60_000;
      assert.equal((await f.req('GET', '/api/status', cookie)).statusCode, 401);
      assert.equal((await f.req('POST', url, cookie, { text: 'Новый запрос' })).statusCode, 401);
      const next = await f.enter('Анна', external, scenario === 'role removed' ? [] : [role],
        scenario === 'complete' ? cookie : undefined);
      if (scenario === 'logout') assert.equal((await f.req('POST', '/api/auth/logout', next.cookie)).statusCode, 200);
      if (scenario === 'grant expired') offset += 30 * 60_000;
      if (scenario === 'CLI disabled') {
        const url = '/api/admin/erp-roles/' + first.projectRoles[0].installationId + '/' + role.id + '/permissions';
        assert.equal((await f.req('PATCH', url, f.admin, { revision: 1, mcp: true, cli: false, assistant: true })).statusCode, 200);
        assert.ok(signal.aborted);
      }
      denyTicket = scenario === 'ERP denied';
      if (denyTicket) resume.resolve();
      if (scenario !== 'complete') {
        if (!signal.aborted) await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('Run did not stop after ' + scenario)), 2000);
          signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
      resume.resolve();
      await waitIdle(f.workspace);
      const saved = f.store.state.runs.find(r => r.id === run.json().id)!;
      assert.equal(saved.status, scenario === 'complete' ? 'complete' : 'cancelled', scenario + ': ' + saved.error);
      if (denyTicket) assert.match(saved.error ?? '', /ERP отклонила/);
      if (queued) {
        assert.equal(queued.statusCode, 202);
        assert.notEqual(f.store.state.runs.find(r => r.id === queued.json().id)?.status, 'complete');
      }
      assert.equal(reads - before, scenario === 'complete' ? 1 : 0);
      assert.ok(!f.store.state.security!.credentials.some(c => c.id === id));
    }
  } finally { resume.resolve(); await f.app.close(); }
});

test('failed CLI previews reach the model while an uncertain write stops the Android run', async t => {
  const socket = process.env.BRIDGE_FASTKORE_CLI_SOCKET;
  process.env.BRIDGE_FASTKORE_CLI_SOCKET = 'test-runner';
  t.after(() => {
    if (socket === undefined) delete process.env.BRIDGE_FASTKORE_CLI_SOCKET;
    else process.env.BRIDGE_FASTKORE_CLI_SOCKET = socket;
  });
  t.mock.method(FastkoreCli.prototype, 'checkTrust', async () => ({ htmlFields: false }));
  t.mock.method(FastkoreCli.prototype, 'run', async () => {
    markErpDispatch();
    return { success: false, exitCode: 1, data: { message: 'Invalid form spec' } };
  });

  let cliArgs: string[] = [];
  let cliCommand = 'form group create';
  const f = await fixture(async (input, _events, signal) => {
    assert.ok(input.tools);
    const result = await input.tools.call('fastkore_cli_execute', { command: cliCommand, args: cliArgs }, signal);
    signal.throwIfAborted();
    assert.equal(result.success, false);
    assert.match(result.text, /Invalid form spec/);
    return { sessionId: randomUUID(), response: 'Получил ошибку проверки формы.' };
  }, true);
  try {
    const role = { id: randomUUID(), name: 'Сотрудник' }, external = randomUUID();
    const user = await f.enter('Анна', external, [role]);
    await f.setRoleAssistant(user.projectRoles[0].installationId, role.id, true);
    const { cookie } = await f.enter('Анна', external, [role]);
    const chat = (await f.req('POST', '/api/assistant/chats', cookie, {})).json();
    const window = { 'x-fastkore-window': randomUUID() };
    for (const [command, args, expected] of [
      ['data update validate', [], 'complete'],
      ['data create validate', [], 'complete'],
      ['data update', [], 'cancelled'],
      ['form group create', ['--spec', 'group.json', '--json', '--dry-run'], 'complete'],
      ['form group create', ['--spec', 'group.json'], 'cancelled'],
      ['form group create', ['--spec', '--dry-run'], 'cancelled'],
      ['form group create', ['--spec', 'group.json', '--dry-run=false'], 'cancelled'],
    ] as const) {
      cliCommand = command;
      cliArgs = [...args];
      const response = await f.req('POST', '/api/assistant/chats/' + chat.id + '/messages', cookie, { text: 'Изменить форму' }, window);
      assert.equal(response.statusCode, 202, response.body);
      await waitIdle(f.workspace);
      const run = f.store.state.runs.find(r => r.id === response.json().id);
      assert.equal(run?.status, expected, JSON.stringify({ args, error: run?.error }));
      if (expected === 'cancelled') assert.match(run?.error ?? '', /Проверьте результат операции/);
    }
  } finally { await f.app.close(); }
});

test('Fastis is opt-in per ERP role, can be completely disabled by role or globally, and never leaks into projects API', async () => {
  const f = await fixture();
  try {
    const salesRole = { id: randomUUID(), name: 'Менеджер продаж' };
    const warehouseRole = { id: randomUUID(), name: 'Кладовщик' };
    const alice = await f.employee('Алиса', [salesRole]);
    const bob = await f.employee('Боб', [warehouseRole]);

    // By default, Fastis is hidden for employee roles and visible for platform admin.
    assert.equal((await f.req('GET', '/api/status', f.admin)).json().assistantAvailable, true);
    assert.equal((await f.req('GET', '/api/status', alice.token)).json().assistantAvailable, false);
    assert.equal((await f.req('GET', '/api/assistant/chats', alice.token)).statusCode, 403);
    assert.equal((await f.req('POST', '/api/assistant/chats', alice.token, {})).statusCode, 403);

    // Enable Fastis ONLY for Менеджер продаж.
    const enabled = await f.setRoleAssistant(alice.role.installationId, salesRole.id, true, 0);
    assert.equal(enabled.assistant, true);
    assert.equal((await f.req('GET', '/api/status', alice.token)).json().assistantAvailable, true);
    assert.equal((await f.req('GET', '/api/status', bob.token)).json().assistantAvailable, false);
    assert.equal((await f.req('GET', '/api/assistant/chats', bob.token)).statusCode, 403);

    // Alice creates a Fastis chat; it must NOT appear in /api/projects or /api/projects/__fastis__/*.
    const created = await f.req('POST', '/api/assistant/chats', alice.token, { title: 'Сводка по заказам' });
    assert.equal(created.statusCode, 201);
    const chatId = created.json().id as string;
    assert.equal((await f.req('GET', `/api/projects/${assistantProjectId}/chats`, alice.token)).statusCode, 404);
    assert.equal((await f.req('GET', `/api/projects/${assistantProjectId}/chats`, f.admin)).statusCode, 404);
    const adminProjects = (await f.req('GET', '/api/projects', f.admin)).json() as { id: string }[];
    assert.ok(!adminProjects.some(p => p.id === assistantProjectId));
    assert.equal((await f.req('GET', '/api/chats/without-project', alice.token)).json().length, 0);

    // Enable Fastis for Bob too — Bob still must NOT see or access Alice's personal Fastis chat.
    await f.setRoleAssistant(bob.role.installationId, warehouseRole.id, true, 0);
    assert.equal((await f.req('GET', '/api/assistant/chats', bob.token)).json().length, 0);
    assert.equal((await f.req('GET', `/api/assistant/chats/${chatId}`, bob.token)).statusCode, 404);
    assert.equal((await f.req('PATCH', `/api/assistant/chats/${chatId}/title`, bob.token, { title: 'Чужой' })).statusCode, 404);

    // Disabling Fastis for Alice's role immediately hides and blocks her access.
    await f.setRoleAssistant(alice.role.installationId, salesRole.id, false, enabled.revision);
    assert.equal((await f.req('GET', '/api/status', alice.token)).json().assistantAvailable, false);
    assert.equal((await f.req('GET', '/api/assistant/chats', alice.token)).statusCode, 403);
    assert.equal((await f.req('GET', `/api/assistant/chats/${chatId}`, alice.token)).statusCode, 403);

    // Global disable and avatar selection persist and propagate through /api/status.
    const settingsBefore = (await f.req('GET', '/api/admin/assistant/settings', f.admin)).json();
    assert.equal(settingsBefore.enabled, true);
    assert.equal(settingsBefore.avatar, 'falcon-helmet');
    const disabled = await f.req('PUT', '/api/admin/assistant/settings', f.admin, {
      enabled: false, avatar: 'bird-hat', instructions: 'Проверяй критерии просрочки.', revision: settingsBefore.revision,
    });
    assert.equal(disabled.statusCode, 200);
    assert.equal(disabled.json().avatar, 'bird-hat');
    const adminStatusAfter = (await f.req('GET', '/api/status', f.admin)).json();
    assert.equal(adminStatusAfter.assistantAvailable, false);
    assert.equal(adminStatusAfter.assistantAvatar, 'bird-hat');
    assert.equal((await f.req('GET', '/api/status', bob.token)).json().assistantAvailable, false);
    assert.equal((await f.req('GET', '/api/assistant/chats', f.admin)).statusCode, 403);
    assert.equal((await f.req('GET', '/api/assistant/chats', bob.token)).statusCode, 403);
  } finally { await f.app.close(); }
});

test('Fastis inherits employee ERP role permissions, uses reference screen context, zero project libraries, and survives restart + move', async () => {
  const captured: CodexRequest[] = [];
  const forceReadOnlyCalls: boolean[] = [];
  const f = await fixture(async (input, events) => {
    captured.push(input);
    await events({ kind: 'session', text: randomUUID() });
    await events({ kind: 'message', text: 'Сводка готова.' });
    return { sessionId: randomUUID(), response: 'Сводка готова.' };
  });
  const originalPrepare = f.workspace.prepareFastkoreTools;
  f.workspace.prepareFastkoreTools = async (credentialId, context, authorize, signal, run, options) => {
    forceReadOnlyCalls.push(options?.forceReadOnly === true);
    return originalPrepare ? originalPrepare(credentialId, context, authorize, signal, run, options) : {};
  };
  try {
    const role = { id: randomUUID(), name: 'Финансист' };
    const alice = await f.employee('Алиса', [role]);
    await f.setRoleAssistant(alice.role.installationId, role.id, true, 0);
    const settingsBefore = (await f.req('GET', '/api/admin/assistant/settings', f.admin)).json();
    assert.equal((await f.req('PUT', '/api/admin/assistant/settings', f.admin, {
      enabled: true, instructions: 'Исключай отменённые заказы.', revision: settingsBefore.revision,
    })).statusCode, 200);

    const chat = (await f.req('POST', '/api/assistant/chats', alice.token, { model: 'test-b', reasoningEffort: 'low' })).json();
    assert.equal(chat.model, 'test-b');
    assert.equal(chat.reasoningEffort, 'low');
    // 1) System-wide question WITHOUT screen context.
    const r1 = await f.req('POST', `/api/assistant/chats/${chat.id}/messages`, alice.token, {
      text: 'Какие заказы просрочены на этой неделе?',
    });
    assert.equal(r1.statusCode, 202);
    await waitIdle(f.workspace);
    assert.equal(captured[0].model, 'test-b');
    assert.equal(captured[0].reasoningEffort, 'low');
    assert.equal(forceReadOnlyCalls[0], false, 'Fastis inherits employee ERP role CLI/MCP permissions');
    assert.match(captured[0].prompt, /общесистемный помощник Финист/);
    assert.match(captured[0].prompt, /Исключай отменённые заказы/);
    assert.doesNotMatch(captured[0].prompt, /library_list|Контекст открытой папки пока недоступен/);

    // 2) Question WITH optional attached screen context in reference mode.
    const setId = randomUUID(), entityId = randomUUID();
    const r2 = await f.req('POST', `/api/assistant/chats/${chat.id}/messages`, alice.token, {
      text: 'Почему этот заказ задерживается?',
      fastkoreContext: {
        type: 'fastkore.context', version: 1, view: 'card',
        entity_set_id: setId, entity_set_name: 'Заказы', entity_ids: [entityId],
        entity_name: 'Заказ #142', scope_reproducible: true, filter_status: 'none',
      },
    });
    assert.equal(r2.statusCode, 202);
    await waitIdle(f.workspace);
    assert.equal(forceReadOnlyCalls[1], false);
    assert.match(captured[1].prompt, /приложил открытое окно Fastkore как справочный контекст/);
    assert.match(captured[1].prompt, /Заказ #142/);

    // 3) Isolation across ERP installations: another installation must not see chats from installation 1.
    const secondInst = (await seedLegacyInstallation(f.store, f.erp.options, 'ERP-2')).installationId;
    const enter2 = await f.erp.pair(f.app, f.admin, secondInst);
    const secondRole = { id: randomUUID(), name: 'Финансист 2' };
    const alice2 = await enter2('Алиса-2', undefined, [secondRole]);
    await f.setRoleAssistant(secondInst, secondRole.id, true, 0);
    assert.equal((await f.req('GET', '/api/assistant/chats', alice2.cookie)).json().length, 0);
    assert.equal((await f.req('GET', `/api/assistant/chats/${chat.id}`, alice2.cookie)).statusCode, 404);

    // 4) Archive shows Finist chat in both personal and admin archive, and the employee can restore it directly.
    assert.equal((await f.req('PATCH', `/api/assistant/chats/${chat.id}/archive`, alice.token, { archived: true })).statusCode, 200);
    const aliceArchive = (await f.req('GET', '/api/chats/archive', alice.token)).json() as { id: string; projectId: string; projectName: string }[];
    assert.ok(aliceArchive.some(item => item.id === chat.id && item.projectId === assistantProjectId && item.projectName === assistantName));
    const archiveList = (await f.req('GET', '/api/admin/chats/archive', f.admin)).json() as { id: string; projectId: string; projectName: string }[];
    assert.ok(archiveList.some(item => item.id === chat.id && item.projectId === assistantProjectId && item.projectName === assistantName));
    assert.equal((await f.req('PATCH', `/api/assistant/chats/${chat.id}/archive`, alice.token, { archived: false })).statusCode, 200);

    // 5) Move Fastis chat into an accessible project cleanly.
    await f.erp.setProjectRoles(f.app, f.admin, f.project.id, alice.projectRoles);
    const moved = await f.req('PATCH', `/api/assistant/chats/${chat.id}/move`, alice.token, {
      projectId: f.project.id, title: 'Разбор заказа #142',
    });
    assert.equal(moved.statusCode, 200);
    assert.equal((await f.req('GET', '/api/assistant/chats', alice.token)).json().length, 0);
    const projectChats = (await f.req('GET', `/api/projects/${f.project.id}/chats`, alice.token)).json() as { id: string; title: string }[];
    assert.ok(projectChats.some(item => item.id === chat.id && item.title === 'Разбор заказа #142'));

    const projectPath = `/api/projects/${f.project.id}/chats`;
    const ordinary = await f.req('POST', projectPath, f.admin, { model: 'test-b', reasoningEffort: 'medium' });
    assert.equal(ordinary.statusCode, 201);
    const first = await f.req('POST', `${projectPath}/${ordinary.json().id}/messages`, f.admin, { text: 'Hello' });
    assert.equal(first.statusCode, 202);
    await waitIdle(f.workspace);
    assert.equal(captured.at(-1)?.model, 'test-b');
    assert.equal(captured.at(-1)?.reasoningEffort, 'medium');

    // 6) Persistence across SQLite Store reload.
    const persistent = (await f.req('POST', '/api/assistant/chats', f.admin, { title: 'Переживёт рестарт' })).json();
    await f.app.close();
    const reopened = new Store(f.dataDir);
    try {
      assert.equal(reopened.state.assistant?.settings?.instructions, 'Исключай отменённые заказы.');
      assert.ok(reopened.state.assistant?.chats.some(item => item.id === persistent.id && item.title === 'Переживёт рестарт'));
    } finally { await reopened.close(); }
    return;
  } catch (err) {
    await f.app.close();
    throw err;
  }
});

test('fastkorePrompt reference mode frames attached screen as optional and keeps system-wide prompt clean', () => {
  const withoutScreen = fastkorePrompt(undefined, undefined, true, 'reference');
  assert.match(withoutScreen, /Общесистемный запрос в Fastkore/);
  assert.doesNotMatch(withoutScreen, /Контекст открытой папки пока недоступен/);

  const home = parseFastkoreContext({ type: 'fastkore.context', version: 1, view: 'none', chat_key: 'home', entity_ids: [] });
  assert.match(fastkorePrompt(home ?? undefined, undefined, true, 'reference'), /home.*главная страница с общими плитками/);
  assert.doesNotMatch(withoutScreen, /главная страница с общими плитками/);

  const ctx = parseFastkoreContext({
    type: 'fastkore.context', version: 1, view: 'card',
    entity_set_id: randomUUID(), entity_set_name: 'Заказы',
    entity_ids: [randomUUID()], entity_name: 'Заказ #77',
    scope_reproducible: true, filter_status: 'none',
  });
  const withScreen = fastkorePrompt(ctx ?? undefined, undefined, true, 'reference');
  assert.match(withScreen, /приложил открытое окно Fastkore как справочный контекст/);
  assert.match(withScreen, /Заказ #77/);
});
