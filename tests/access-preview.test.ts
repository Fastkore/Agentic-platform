import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AccessPreview } from '../shared/access-preview.js';
import { fixture, grantedFolder } from './library-app.js';

test('settings admin can compare project and specialist access without starting a run or assuming the employee session', async () => {
  const f = await fixture(undefined, { workerFiles: true });
  try {
    const route = '/api/admin/users/' + f.employee.id + '/access-preview';
    const get = async (query = '') => {
      const response = await f.req('GET', route + '?project=' + f.project.id + query, f.admin);
      assert.equal(response.statusCode, 200, response.body);
      return response.json<AccessPreview>();
    };
    assert.equal((await f.req('GET', route, f.token)).statusCode, 403);
    await grantedFolder(f, { 'price.txt': 'sample price' });
    const specialist = f.workspace.corporate.data.profiles.find(p => p.id === 'estimator')!;
    specialist.enabled = true;
    f.project.agentPolicy = { revision: 1, connections: [{ profileId: specialist.id, fileIds: null, toolIds: [] }] };
    const state = f.workspace.store.state;
    const before = JSON.stringify(state.security!.credentials);
    const chat = await get();
    assert.equal(chat.agentId, 'universal');
    assert.equal(chat.live, true);
    assert.equal(chat.projectReason, undefined);
    assert.ok(chat.projects.find(p => p.id === f.project2.id)?.reason);
    assert.deepEqual(chat.folders[0].reasons, []);
    assert.equal(chat.folders[0].indexed, 1);
    assert.equal(chat.folders[0].outputPolicy, 'explanation_only');
    assert.equal(chat.folders[0].publicLinks, undefined);
    assert.equal(chat.tools.find(t => t.name === 'Создание файлов ответа')?.reason, undefined);
    const agent = await get('&agent=estimator');
    assert.match(agent.folders[0].reasons.join(' '), /не назначена/i);
    assert.ok(agent.tools.find(t => t.name === 'Чтение вложений')?.reason);
    assert.equal(JSON.stringify(state.security!.credentials), before);
    assert.equal(f.calls.length, 0);

    // An expired delegation must not be revoked by simply viewing the inspector.
    const session = state.security!.credentials.find(c => c.userId === f.employee.id && c.source === 'fastkore')!;
    session.erpDelegation = { expiresAt: Date.now() - 1000, revision: 'old', sealedGrant: 'fixture' };
    await get();
    assert.equal(session.erpDelegation?.sealedGrant, 'fixture');
    assert.equal(session.erpDelegationRevoked, undefined);

    await f.req('POST', '/api/auth/logout', f.token);
    const snapshot = await get();
    assert.equal(snapshot.live, false);
    assert.deepEqual(snapshot.roles, ['Чтение проекта']);
    assert.equal(snapshot.projectReason, undefined);
    assert.ok(snapshot.tools.find(t => t.name === 'Fastkore MCP')?.reason);
    const other = { installationId: randomUUID(), externalUserId: randomUUID(), userId: f.employee.id };
    state.externalIdentities!.push(other);
    state.sso!.roleSnapshots!.push({ ...other, roles: [], updatedAt: new Date().toISOString() });
    const separate = await get('&identity=' + encodeURIComponent(other.installationId + '/' + other.externalUserId));
    assert.ok(separate.projectReason);
    assert.equal(separate.folders.filter(folder => !folder.reasons.length).length, 0);
    assert.deepEqual(separate.roles, []);
    specialist.operationIds = ['technology'];
    const blocked = await get('&agent=estimator&identity=' + encodeURIComponent(snapshot.identityId));
    assert.match(blocked.runReason!, /операции/);
    assert.ok(blocked.tools.every(t => t.reason));
    assert.equal((await f.req('GET', route + '?agent=missing', f.admin)).statusCode, 404);
    await f.req('PATCH', '/api/users/' + f.employee.id, f.admin, { disabled: true });
    assert.match((await get()).projectReason!, /отключена/);
  } finally { await f.app.close(); }
});
