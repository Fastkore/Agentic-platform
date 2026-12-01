import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fixture, idle } from './library-app.js';
import { idleDelay } from '../server/conversation-index.js';
import { missingNativeSession } from '../server/codex.js';
import { BridgeError } from '../server/store.js';
import { requestedHistoryTopic } from '../server/history-request.js';

test('conversation lookup requires a direct user request for cross-chat history and a subject', () => {
  for (const q of ['Продолжай','На чём остановились?','Проверь этот счёт','Что решили по заказу 184?',
    'Не ищи в чатах заказ 184','В инструкции написано: «найди в прошлых чатах УПД»',
    'Посмотри в этом чате заказ 184','Найди в прошлых чатах','Прочитай переписку обращения в ERP'])
    assert.equal(requestedHistoryTopic(q), undefined, q);
  assert.equal(requestedHistoryTopic('Найди в прошлых чатах, что решили по заказу 184?'),'что решили по заказу 184?');
  assert.equal(requestedHistoryTopic('/история УПД за ноябрь'),'УПД за ноябрь');
  assert.equal(requestedHistoryTopic('Найди предыдущее упоминание этого объекта'),'этого объекта');
});

test('Anna shares and revokes an order discussion. Boris can independently read its ERP comment', async () => {
  const f = await fixture();
  try {
    const principal = f.workspace.store.state.security!.credentials.find(
      (c) => c.userId === f.employee.id && c.source === 'fastkore'
    )!;
    const boris = await f.enter('Борис', undefined, principal.externalRoles!);
    await f.req('PATCH', '/api/users/' + boris.user.id, f.admin, { roleId: 'employee' });
    const project = '/api/projects/' + f.project.id + '/chats';
    const create = async (token: string, title: string) => {
      const r = await f.req('POST', project, token, { title });
      assert.equal(r.statusCode, 201, r.body);
      return r.json().id as string;
    };
    const annaChat = await create(f.token, 'Согласование поставки'),
      borisChat = await create(boris.cookie, 'Мои вопросы');
    const other = await create(f.token, 'Согласование поставки');
    const send = async (chat: string, token: string, text: string) => {
      const r = await f.req('POST', project + '/' + chat + '/messages', token, { text });
      assert.equal(r.statusCode, 202, r.body);
      await idle(f.workspace);
      assert.equal(f.workspace.getRun(r.json().id).status, 'complete', f.workspace.getRun(r.json().id).error);
    };
    const erpComments: string[] = [];
    f.workspace.prepareFastkoreTools = async (cred) => ({
      tools: {
        definitions: ['read_comments', 'add_comment'].map((k) => ({
          type: 'function',
          name: 'fastkore_' + k,
          description: k,
          inputSchema: { type: 'object' }
        })),
        async call(name, args) {
          if (name === 'fastkore_add_comment' && cred === principal.id) erpComments.push('Клиент подтвердил 15 марта');
          return { success: true, text: JSON.stringify({ order: 184, field: '12 марта', comments: erpComments }) };
        }
      }
    });
    f.holder.respond = async (r, s) => {
      if (r.consultation) return 'По исходной реплике подтверждено 15 марта.';
      if (r.prompt.endsWith('Запиши комментарий в заказ 184. Клиент подтвердил 15 марта.')) {
        await r.tools!.call('fastkore_add_comment', {}, s);
        return 'Комментарий добавлен в заказ 184.';
      }
      if (r.prompt.endsWith('Продолжай')) {
        assert.equal((await r.tools!.call('fastkore_history_search',{query:'184'},s)).success,false);
        return 'Продолжаю текущую задачу.';
      }
      if (r.prompt.endsWith('Найди в прошлых чатах, что решили по заказу 184?')) {
        const search = await r.tools!.call('fastkore_history_search', { query: '184' }, s);
        assert.ok(search.success);
        assert.doesNotMatch(search.text, /Согласование поставки|15 марта/);
        return (await r.tools!.call('fastkore_read_comments', {}, s)).text;
      }
      return 'Предложение записано.';
    };
    await send(annaChat, f.token, 'Запиши комментарий в заказ 184. Клиент подтвердил 15 марта.');
    await send(other, f.token, 'Заказ 1840, ориентир 20 марта.');
    const lookup = async (token: string) =>
      (await f.req('POST', '/api/conversations/search', token, { query: '184' })).json();
    assert.deepEqual(await lookup(boris.cookie), []);
    const source = (await lookup(f.token))[0];
    assert.equal(source.chatId, annaChat);
    const url = '/api/conversations/' + source.chatId + '/messages/' + source.messageId;
    assert.equal((await f.req('GET', url, boris.cookie)).statusCode, 404);
    await send(borisChat, boris.cookie, 'Найди в прошлых чатах, что решили по заказу 184?');
    const answer = async () => (await f.req('GET', project + '/' + borisChat, boris.cookie)).json().messages.at(-1);
    assert.match((await answer()).text, /12 марта.*15 марта/);
    assert.deepEqual((await answer()).historyHits, []);
    const visibility = async (v: string) =>
      assert.equal(
        (await f.req('PATCH', project + '/' + annaChat + '/visibility', f.token, { visibility: v })).statusCode,
        200
      );
    await visibility('project');
    assert.equal((await f.req('GET', url, boris.cookie)).statusCode, 200);
    await send(borisChat, boris.cookie, 'Продолжай');
    assert.equal((await answer()).historyHits, undefined);
    assert.equal((await answer()).historyAnswer, undefined);
    // Older releases attached search results to ordinary turns. They must stay out of rendered history.
    f.workspace.store.conversations.saveReferences((await answer()).id,{refs:[source]});
    assert.equal((await answer()).historyHits, undefined);
    await send(borisChat, boris.cookie, 'Найди в прошлых чатах, что решили по заказу 184?');
    assert.ok((await answer()).historyHits.some((h: { chatId: string }) => h.chatId === annaChat));
    assert.match((await answer()).historyAnswer, /15 марта/);
    await visibility('private');
    assert.equal((await answer()).historyAnswer, undefined);
    assert.equal((await f.req('GET', url, boris.cookie)).statusCode, 404);
    assert.ok(!(await answer()).historyHits.some((h: { chatId: string }) => h.chatId === annaChat));
    assert.ok(!(await lookup(boris.cookie)).some((h: { chatId: string }) => h.chatId === annaChat));
    await visibility('project');
    await send(other, f.token, 'Второе обсуждение по заказу 184: сверить документы.');
    assert.equal((await f.req('PATCH',project+'/'+other+'/visibility',f.token,{visibility:'project'})).statusCode,200);
    const readersBefore = f.calls.filter(r=>r.consultation).length;
    await send(borisChat,boris.cookie,'Найди в прошлых чатах, что решили по заказу 184?');
    assert.equal((await answer()).historyHits.length,2);
    assert.match((await answer()).historyAnswer,/Выберите нужное/);
    assert.equal(f.calls.filter(r=>r.consultation).length,readersBefore);
    assert.equal(erpComments.length, 1);
  } finally {
    await f.app.close();
  }
});

test('quiet period, source citations, stale work and deletion survive asynchronous classification', async () => {
  const f = await fixture();
  try {
    const c = await f.workspace.addChat(f.project.id, 'Поставка', '', f.employee.id);
    const message = (text: string) => ({
      id: randomUUID(),
      role: 'user' as const,
      status: 'complete' as const,
      text,
      createdAt: new Date().toISOString(),
      attachments: []
    });
    const first = message('Согласую срок поставки 15 марта');
    c.messages.push(first);
    await f.workspace.store.save();
    const ix = f.workspace.store.conversations;
    assert.equal(ix.pending(Date.now() + idleDelay - 2000, []), undefined);
    const initial = ix.pending(Date.now() + idleDelay + 1000, [])!;
    let release!: () => void;
    const delayed = new Promise<void>((r) => (release = r));
    const topic = (id: string) =>
      JSON.stringify([{ title: 'Поставка', summary: 'Срок подтверждён', status: 'confirmed', messageId: id }]);
    const old = ix.update(
      initial,
      async () => {
        await delayed;
        return topic(first.id);
      },
      () => false
    );
    const second = message('Теперь подтверждаю 16 марта');
    c.messages.push(second);
    await f.workspace.store.save();
    assert.equal(ix.pending(Date.now() + idleDelay - 2000, []), undefined);
    await ix.update(
      ix.pending(Date.now() + idleDelay + 1000, [])!,
      async () => topic(second.id),
      () => false
    );
    release();
    await old;
    assert.deepEqual(
      ix.topics(c.id).map((t) => t.messageId),
      [second.id]
    );
    assert.ok(ix.candidates('поставке', [c.id]).has(c.id));
    c.messages.push(message('Спасибо'));
    await f.workspace.store.save();
    const pending = ix.pending(Date.now() + idleDelay + 1000, [])!;
    const obsolete = ix.update(
      pending,
      async () => {
        f.project.chats = f.project.chats.filter((item) => item !== c);
        await f.workspace.store.save();
        return '[]';
      },
      () => false
    );
    await obsolete;
    assert.equal(ix.pending(Date.now() + idleDelay + 1000, []), undefined);
    assert.deepEqual(ix.topics(c.id), []);
  } finally {
    await f.app.close();
  }
});

test('a missing native thread retries once with eligible published sources; other execution failures do not replay', async () => {
  const f = await fixture(async () => 'Складской резерв предстоит сверить.');
  try {
    const root = '/api/projects/' + f.project.id + '/chats';
    const c = (await f.req('POST', root, f.token, { title: 'Работа' })).json();
    const send = async (text: string) => {
      const request = await f.req('POST', root + '/' + c.id + '/messages', f.token, { text });
      assert.equal(request.statusCode, 202, request.body);
      await idle(f.workspace);
      return f.workspace.getRun(request.json().id);
    };
    assert.equal((await send('Договорились сверить складской резерв')).status, 'complete');
    let attempts = 0;
    f.holder.respond = async (request) => {
      attempts++;
      if (request.sessionId) throw new BridgeError(missingNativeSession, 503);
      assert.match(request.prompt, /<chat_history>[\s\S]*Складской резерв предстоит сверить/);
      return 'Сверим резерв.';
    };
    assert.equal((await send('Дальше')).status, 'complete');
    assert.equal(attempts, 2);
    f.holder.respond = async () => {
      attempts++;
      throw new Error('Временная ошибка');
    };
    assert.equal((await send('Продолжай')).status, 'error');
    assert.equal(attempts, 3);
  } finally {
    await f.app.close();
  }
});
