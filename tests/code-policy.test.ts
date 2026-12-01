import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, idle } from './library-app.js';
import type { AuditEvent } from '../shared/types.js';

test('server code policy reaches writable turns without changing file or ERP grants; published code is not an execution', async () => {
  const f = await fixture(async () => '\x60\x60\x60python\nprint(7)\n\x60\x60\x60', {workerFiles:true});
  try {
    const roles = structuredClone(f.workspace.store.state.sso?.rolePermissions);
    assert.equal((await f.req('PATCH','/api/settings',f.token,{allowCodeExecution:false})).statusCode,403);
    assert.equal((await f.req('PATCH','/api/settings',f.admin,{allowCodeExecution:false})).statusCode,200);
    const base='/api/projects/'+f.project.id+'/chats';
    const chat=(await f.req('POST',base,f.token,{})).json();
    const res=await f.req('POST',base+'/'+chat.id+'/messages',f.token,{text:'Покажи пример кода'});
    assert.equal(res.statusCode,202,res.body); await idle(f.workspace);
    const request=f.calls.at(-1)!;
    assert.equal(request.allowCodeExecution,false);
    assert.equal(request.allowWrite,true);assert.ok(request.workDirectoryId);
    assert.deepEqual(f.workspace.store.state.sso?.rolePermissions,roles);
    const events=(await f.req('GET','/api/audit',f.admin)).json<AuditEvent[]>().filter(e=>e.details?.runId===res.json().id);
    assert.ok(events.some(e=>e.action==='code.snippet' && e.actorId===f.employee.id && e.details?.chatId===chat.id));
    assert.ok(!events.some(e=>e.action==='code.executed'));
  } finally { await f.app.close(); }
});
