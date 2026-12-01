import assert from 'node:assert/strict';
import test from 'node:test';
import { SemanticLibrary } from '../server/library/semantic.js';
import { LibraryRegistry } from '../server/library/registry.js';
import path from 'node:path';
import { admin, current, libraryFixture, upload } from './library-helpers.js';

test('dense library search ranks only granted paths and reuses embeddings across file updates', async t => {
  const f = await libraryFixture();
  const folder = f.registry.createFolder(admin, { name: 'Материалы', profile:'documents', semanticEnabled:true });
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
    const other = f.registry.createFolder(admin,{name:'Без FRIDA'});
    await upload(f,other.id,{'чужой.txt':'масло','свой.txt':'отдельный'});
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
    const off = {folderId:other.id,stateId:current(f.registry,other.id).id};
    assert.deepEqual((await index.search([off],'масло','',0,signal)).hits,[]);
    assert.deepEqual((await lookup()).hits.map(h=>h.path),['новое.txt']);
    const revision = f.registry.getFolder(admin,folder.id).revision;
    f.registry.updateFolder(admin,folder.id,{revision,semanticEnabled:false});
    assert.deepEqual((await lookup()).hits,[]);
    f.registry.updateFolder(admin,folder.id,{revision:revision+1,semanticEnabled:true});
    assert.equal(await index.indexOne(),false);
    assert.deepEqual((await lookup()).hits.map(h=>h.path),['новое.txt']);
  } finally { await index.stop(); await f.indexer.stop(); f.registry.close(); }
});

test('upgrading an enabled server keeps its published libraries indexed and new libraries opt in', async () => {
  const f = await libraryFixture();
  const existing = f.registry.createFolder(admin,{name:'Существующая'});
  const empty = f.registry.createFolder(admin,{name:'Без материалов'});
  await upload(f,existing.id,{'old.txt':'текст'});
  await f.indexer.stop();
  f.registry.db.exec(`ALTER TABLE folders DROP COLUMN semantic_enabled;
    CREATE TABLE frida_settings(id INTEGER PRIMARY KEY,enabled INTEGER NOT NULL);
    INSERT INTO frida_settings VALUES(1,1); PRAGMA user_version=6`);
  f.registry.close();
  const upgraded = new LibraryRegistry(path.join(f.root,'data'),{});
  try {
    assert.equal(upgraded.getFolder(admin,existing.id).semanticEnabled,true);
    assert.equal(upgraded.getFolder(admin,empty.id).semanticEnabled,false);
    assert.equal(upgraded.createFolder(admin,{name:'Новая'}).semanticEnabled,false);
  } finally { upgraded.close(); }
});
