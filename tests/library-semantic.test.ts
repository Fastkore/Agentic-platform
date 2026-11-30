import assert from 'node:assert/strict';
import test from 'node:test';
import { SemanticLibrary } from '../server/library/semantic.js';
import { admin, current, libraryFixture, upload } from './library-helpers.js';

test('dense library search ranks only granted paths and reuses embeddings across file updates', async t => {
  const f = await libraryFixture();
  const folder = f.registry.createFolder(admin, { name: 'Материалы', profile:'documents' });
  const index = new SemanticLibrary(f.registry, 'http://frida.test');
  const signal = new AbortController().signal;
  let documents = 0;
  t.mock.method(globalThis, 'fetch', async (_url: URL, options: RequestInit) => {
    const {texts,query} = JSON.parse(String(options.body)) as {texts:string[]; query?:boolean};
    if (!query) documents += texts.length;
    return Response.json(texts.map(s => {
      const v = Buffer.alloc(8192);
      v.writeFloatLE(1, s.includes('масло') ? 0 : 4);
      return v.toString('base64');
    }));
  });
  try {
    await upload(f,folder.id,{'цех/a.txt':'масло','склад/b.txt':'детали'});
    const target = () => ({folderId:folder.id,stateId:current(f.registry,folder.id).id});
    const lookup = (paths?:string[], prefix='') => index.search([{...target(),allow:paths && new Set(paths)}],'масло',prefix,0,signal);
    assert.match((await lookup()).note!,/2/);
    while (await index.indexOne()) {}
    assert.deepEqual((await lookup()).hits.map(h=>h.path),['цех/a.txt','склад/b.txt']);
    assert.deepEqual((await lookup(['склад/b.txt'])).hits.map(h=>h.path),['склад/b.txt']);
    assert.deepEqual((await lookup([], 'цех')).hits,[]);
    assert.deepEqual((await lookup(undefined, 'склад')).hits.map(h=>h.path),['склад/b.txt']);
    await upload(f,folder.id,{'новое.txt':'детали'});
    assert.equal(await index.indexOne(),false);
    assert.equal(documents,2);
    assert.deepEqual((await lookup()).hits.map(h=>h.path),['новое.txt']);
  } finally { await index.stop(); await f.indexer.stop(); f.registry.close(); }
});
