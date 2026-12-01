import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, idle } from './library-app.js';
import { roleAllowsCodeExecution } from '../server/erp-roles.js';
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

test('only an explicitly granted role in the current ERP installation can override the default', async () => {
  const f = await fixture(async () => 'OK', {workerFiles:true});
  try {
    await f.workspace.settings({allowCodeExecution:false});
    const role = f.project.rolePolicy!.roles[0];
    const url = '/api/admin/erp-roles/' + role.installationId + '/' + role.roleId + '/permissions';
    const grant = {mcp:true,cli:true,codeExecution:true,revision:0};
    assert.equal((await f.req('PATCH',url,f.token,grant)).statusCode,403);
    const saved=await f.req('PATCH',url,f.admin,grant);
    assert.equal(saved.statusCode,200,saved.body);
    const session=f.workspace.store.state.security!.credentials.find(c=>c.userId===f.employee.id && c.source==='fastkore')!;
    assert.equal(roleAllowsCodeExecution(f.workspace.store.state,session),true);
    for(const invalid of [{...session,installationId:'other'}, {...session,externalRoles:[]},
      {...session,externalRoles:[{id:'other',name:'Руководитель'}]}, {...session,source:'local' as const}, {...session,browserParentId:'settings'}])
      assert.equal(roleAllowsCodeExecution(f.workspace.store.state,invalid),false);
    const base='/api/projects/'+f.project.id+'/chats';
    const chat=(await f.req('POST',base,f.token,{})).json();
    const ask=async()=>{const r=await f.req('POST',base+'/'+chat.id+'/messages',f.token,{text:'Рабочая задача'});assert.equal(r.statusCode,202,r.body);await idle(f.workspace);return f.calls.at(-1)!;};
    assert.equal((await ask()).allowCodeExecution,true);
    const revoked=await f.req('PATCH',url,f.admin,{...grant,codeExecution:false,revision:saved.json().revision});
    assert.equal(revoked.statusCode,200,revoked.body);
    const next=await ask();
    assert.equal(next.allowCodeExecution,false);
    assert.equal(next.sessionId,undefined);
    assert.equal(next.allowWrite,true);
  } finally { await f.app.close(); }
});
