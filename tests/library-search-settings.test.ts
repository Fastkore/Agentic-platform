import assert from 'node:assert/strict';
import test from 'node:test';
import { ProjectLibrary } from '../server/library/index.js';
import type { PlatformDirectory } from '../server/library/policy.js';
import { fixture, grantedFolder, idle } from './library-app.js';

test('only admins can disable FRIDA, persist the choice and resume the index', async t => {
  const previous = process.env.BRIDGE_LIBRARY_FRIDA_URL;
  const previousDefault = process.env.BRIDGE_LIBRARY_FRIDA_DEFAULT_ENABLED;
  process.env.BRIDGE_LIBRARY_FRIDA_URL = 'http://frida.test';
  process.env.BRIDGE_LIBRARY_FRIDA_DEFAULT_ENABLED = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.BRIDGE_LIBRARY_FRIDA_URL;
    else process.env.BRIDGE_LIBRARY_FRIDA_URL = previous;
    if (previousDefault === undefined) delete process.env.BRIDGE_LIBRARY_FRIDA_DEFAULT_ENABLED;
    else process.env.BRIDGE_LIBRARY_FRIDA_DEFAULT_ENABLED = previousDefault;
  });
  const f = await fixture();
  const endpoint = '/api/library/semantic';
  let cudaAvailable = true;
  const unload = t.mock.method(globalThis, 'fetch', async (url: URL, options?: RequestInit) => {
    if (url.pathname === '/health') return Response.json({cudaAvailable});
    if (url.pathname === '/text') {
      const { texts } = JSON.parse(String(options?.body)) as { texts: string[] };
      return Response.json(texts.map(() => Buffer.alloc(8192).toString('base64')));
    }
    assert.equal(url.href,'http://frida.test/unload');
    return Response.json({pending:false});
  });
  const old = f.workspace.library.semantic!;
  try {
    assert.equal((await f.req('GET',endpoint,f.token)).statusCode,403);
    assert.equal((await f.req('PUT',endpoint,f.token,{enabled:false})).statusCode,403);
    assert.equal((await f.req('GET',endpoint,f.admin)).json().enabled,true);
    const {folder} = await grantedFolder(f, {'retry.cs': 'public void Retry() {}'});
    const chat = (await f.req('POST', `/api/projects/${f.project.id}/chats`, f.token, {})).json();
    const ask = async (text: string) => {
      assert.equal((await f.req('POST', `/api/projects/${f.project.id}/chats/${chat.id}/messages`, f.token, {text})).statusCode,202);
      await idle(f.workspace);
      return f.calls.at(-1)!;
    };
    const url = '/api/library/' + folder.id;
    const before = (await f.req('GET',url,f.admin)).json();
    assert.equal(before.semanticEnabled,false);
    assert.doesNotMatch((await ask('Найди реализацию')).developerInstructions!, /mode=semantic/);
    assert.equal((await f.req('PATCH',url,f.token,{revision:before.revision,semanticEnabled:true})).statusCode,404);
    cudaAvailable = false;
    assert.equal((await f.req('PATCH',url,f.admin,{revision:before.revision,semanticEnabled:true})).statusCode,409);
    cudaAvailable = true;
    assert.equal((await f.req('PATCH',url,f.admin,{revision:before.revision,semanticEnabled:true})).json().semanticEnabled,true);
    const enabled = await ask('Где повторно запускают упавшие задачи?');
    assert.match(enabled.developerInstructions!, /поведение кода.*начни с library_search с mode=semantic/);
    assert.match(enabled.developerInstructions!, /имя метода или класса.*mode=exact/);
    cudaAvailable = false;
    assert.deepEqual((await f.req('PUT',endpoint,f.admin,{enabled:false,device:'cpu'})).json(),
      {configured:true,enabled:false,device:'cpu',cudaAvailable:false});
    const disabled = await ask('Где рассчитаны интервалы повторов?');
    assert.doesNotMatch(disabled.developerInstructions!, /mode=semantic/);
    assert.match(disabled.developerInstructions!, /mode=fulltext/);
    assert.equal(f.workspace.library.semantic,undefined);
    await assert.rejects(old.search([], 'запрос','',0,new AbortController().signal));
    const reopened = new ProjectLibrary(f.workspace.store.root,{},{} as PlatformDirectory);
    try { assert.equal((await reopened.semanticStatus()).device,'cpu'); assert.equal((await reopened.semanticStatus()).enabled,false); }
    finally { await reopened.stop(); }
    assert.equal((await f.req('PUT',endpoint,f.admin,{enabled:true,device:'cuda'})).statusCode,409);
    assert.equal((await f.req('PUT',endpoint,f.admin,{enabled:true})).json().enabled,true);
    assert.notEqual(f.workspace.library.semantic,old);
    assert.equal(unload.mock.calls.filter(call => call.arguments[0].pathname === '/unload').length,1);
  } finally { await f.app.close(); }
});
