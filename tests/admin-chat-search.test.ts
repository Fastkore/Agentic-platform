import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { fixture } from './library-app.js';
import type { AdminSearchInput } from '../shared/admin-chat-search.js';
import { DatabaseSync } from 'node:sqlite';
import { AdminChatIndex } from '../server/admin-chat-index.js';

const filter: AdminSearchInput = {query:'«заказ 184»',mode:'text',since:'',until:'',role:'user',project:''};
const message = (text:string) => ({id:randomUUID(),text,status:'complete' as const,role:'user' as const,
  createdAt:'2026-11-12T08:00:00.000Z',attachments:[]});
test('local administrator searches historical private messages and gets cited analysis',async()=>{
  const f = await fixture();
  try {
    const chat = await f.workspace.addChat(f.project.id,'Поставка','',f.employee.id);
    const original = message('Проверил заказ 184. Нажал ещё раз, потому что ничего не появилось.');
    chat.messages.push(original,message('Согласован заказ 1840.'),...Array.from({length:40},()=>message('Продолжаем работу.')));
    await f.workspace.store.save();
    const url = '/api/admin/chat-search';
    const search = (body:AdminSearchInput) => f.req('POST',url,f.admin,body);
    assert.equal((await f.req('POST',url,f.token,filter)).statusCode,403);
    const result = await search(filter);
    assert.equal(result.statusCode,200,result.body);
    assert.deepEqual(result.json().hits.map((h:{id:string})=>h.id),[original.id]);
    for (const exclude of [{role:'assistant' as const},{project:f.project2.id},{since:'2026-12-01T00:00:00.000Z'}])
      assert.deepEqual((await search({...filter,...exclude})).json().hits,[]);
    const ref = url+'/'+chat.id+'/'+original.id;
    assert.equal((await f.req('GET',ref,f.token)).statusCode,403);
    assert.equal((await f.req('GET',ref,f.admin)).json()[0].excerpt,original.text);
    f.holder.respond = async()=>JSON.stringify([
      {id:original.id,quote:'Нажал ещё раз',themes:['Повторная отправка']},
      {id:'unknown',quote:'Выдумано',themes:['Ложный вывод']},
    ]);
    f.workspace.models = async()=>({source:'codex',fetchedAt:new Date().toISOString(),models:[{id:'test-model',name:'Test',description:'',isDefault:true}]});
    const report = await search({...filter,mode:'meaning',model:'test-model',query:'Сомнение в отправке',question:'Что пошло не так?'});
    assert.equal(report.statusCode,200,report.body);
    assert.deepEqual(report.json().themes,[{label:'Повторная отправка',ids:[original.id]}]);
    assert.equal(report.json().hits[0].excerpt,'Нажал ещё раз');
    assert.equal(f.calls.at(-1)?.model,'test-model');
    assert.ok(report.json().next);
    assert.deepEqual((await search({...filter,mode:'meaning',query:'Сомнение',through:report.json().through,after:report.json().next})).json().hits,[]);
    original.text='Исправленная запись.';
    await f.workspace.store.save();
    assert.deepEqual((await search(filter)).json().hits,[]);
    chat.messages.splice(0,1);
    await f.workspace.store.save();
    assert.equal((await f.req('GET',ref,f.admin)).statusCode,404);
  } finally { await f.app.close(); }
});
test('existing messages are indexed exactly once on upgrade',()=>{
  const db = new DatabaseSync(':memory:');
  try {
    for (const table of ['projects','chats','messages']) db.exec('CREATE TABLE '+table+'(id TEXT PRIMARY KEY,parent TEXT,position INTEGER,payload TEXT)');
    db.exec("INSERT INTO projects VALUES('p','',0,'{}'); INSERT INTO chats VALUES('c','p',0,'{}')");
    db.prepare("INSERT INTO messages VALUES('m','c',0,?)").run(JSON.stringify(message('Заказ 184 в работе.')));
    for (let i=0;i<2;i++) {
      const index = new AdminChatIndex(db);
      assert.deepEqual(index.rows(filter,index.watermark(),10).map(row=>row.id),['m']);
      db.prepare('UPDATE chats SET payload=?').run(JSON.stringify({fastkoreBinding:{installationId:'A'}}));
      assert.deepEqual(index.rows(filter,index.watermark(),10,'A').map(row=>row.id),['m']);
      assert.deepEqual(index.rows(filter,index.watermark(),10,'B'),[]);
      assert.throws(()=>index.context('c','m','B'));
      assert.equal(index.context('c','m','A')[0].id,'m');
    }
  } finally {db.close();}
});
