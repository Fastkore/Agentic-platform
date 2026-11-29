import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Chat, Message } from '../shared/types.js';
import type { ReviewReport } from '../shared/request-review.js';
import { fixture } from './library-app.js';
import { Store } from '../server/store.js';

const path = '/api/admin/request-reviews';
function message(authorId: string, text: string): Message {
  return { id: randomUUID(), authorId, text, status: 'complete', createdAt: new Date().toISOString(), role: 'user', attachments: [] };
}
function chat(ownerId: string, messages: Message[]): Chat {
  return {
    id: randomUUID(),
    ownerId,
    title: 'Контрольный диалог',
    visibility: 'project',
    updatedAt: new Date().toISOString(),
    messages,
    model: ''
  };
}
async function finished(f: Awaited<ReturnType<typeof fixture>>) {
  const until = Date.now() + 8000;
  while (Date.now() < until) {
    const res = await f.req('GET', path, f.admin);
    assert.equal(res.statusCode, 200, res.body);
    const report = res.json<ReviewReport>();
    if (!report.status.running) return report;
    await sleep(10);
  }
  throw Error('Review did not finish');
}
test('custom review rules classify the actual author, survive reload, and link to the marked turn with admin authorization', async () => {
  const f = await fixture(async (request) => {
    assert.equal(request.ephemeral, true);
    assert.equal(request.allowWrite, false);
    assert.equal(request.tools, undefined);
    assert.match(request.developerInstructions!, /чертежи изделия/);
    const flagged = JSON.parse(request.prompt).request.includes('Чертёж');
    return JSON.stringify({ flagged, category: flagged ? 'Чертежи' : '', reason: flagged ? 'Запрошен чертёж изделия.' : '' });
  });
  const msg = message(f.employee.id, 'Чертёж для рассылки');
  const other = message('second', 'Добрый день');
  const thread = chat(other.authorId!, [msg, other]);
  try {
    f.project.chats.push(thread);
    const personal = chat(f.employee.id, [message(f.employee.id, 'Приватный запрос')]);
    f.workspace.store.state.assistant!.chats.push(personal);
    await f.workspace.store.save();
    assert.equal((await f.req('GET', path, f.token)).statusCode, 403);
    const unfiltered = await f.req('GET', path + '?days=7&author=&offset=0', f.admin);
    assert.equal(unfiltered.statusCode, 200, unfiltered.body);
    assert.equal(unfiltered.json<ReviewReport>().settings.intervalMinutes, 0);
    assert.equal((await f.req('POST', path + '/scan', f.token, { days: 1 })).statusCode, 403);
    assert.equal((await f.req('POST', path + '/scan', f.admin, { days: 1 })).statusCode, 400);
    const settings = { instruction: 'Отмечай запросы на чертежи изделия', intervalMinutes: 0, revision: 0 };
    assert.equal((await f.req('PUT', path + '/settings', f.admin, settings)).statusCode, 200);
    assert.equal((await f.req('PUT', path + '/settings', f.admin, settings)).statusCode, 409);
    assert.equal((await f.req('POST', path + '/scan', f.admin, { days: 1 })).statusCode, 202);
    const report = await finished(f);
    assert.equal(report.total, 1);
    assert.equal(report.entries[0].id, msg.id);
    assert.equal(report.entries[0].authorId, f.employee.id);
    assert.equal(report.entries[0].chatId, thread.id);
    assert.equal(report.employees.find((e) => e.id === 'second')!.checked, 1);
    assert.equal(report.status.processed, 2);
    const link = path + '/' + msg.id;
    assert.equal((await f.req('GET', link + '/dialogue', f.token)).statusCode, 403);
    const detail = (await f.req('GET', link + '/dialogue', f.admin)).json();
    assert.equal(detail.instruction, settings.instruction);
    assert.equal(detail.targetId, msg.id);
    assert.deepEqual(
      detail.chat.messages.map((m: Message) => m.text),
      [msg.text, other.text]
    );
    const decision = { decision: 'normal', previous: 'new', ruleVersion: 1 };
    assert.equal((await f.req('PATCH', link, f.admin, decision)).statusCode, 200);
    assert.equal((await f.req('PATCH', link, f.admin, { ...decision, decision: 'confirmed' })).statusCode, 409);
    assert.equal((await f.req('POST', path + '/scan', f.admin, { days: 7 })).statusCode, 202);
    assert.equal((await finished(f)).entries[0].decision, 'normal');
    assert.equal(f.calls.length, 2);
    f.project2.chats.push(f.project.chats.splice(f.project.chats.indexOf(thread), 1)[0]);
    await f.workspace.store.save();
    assert.equal((await finished(f)).entries[0].projectId, f.project2.id);
  } finally {
    await f.app.close();
  }
  const reopened = new Store(f.workspace.store.root);
  try {
    assert.equal(reopened.requestReviews.config().instruction, 'Отмечай запросы на чертежи изделия');
    assert.equal(reopened.requestReviews.flagged(msg.id)?.decision, 'normal');
  } finally {
    await reopened.close();
  }
});

test('due checks process new messages, retry malformed output, and discard a response to superseded rules', async () => {
  let release: ((s: string) => void) | undefined;
  const f = await fixture(async () => 'invalid response');
  try {
    const review = f.workspace.requestReviews;
    const msg = message(f.employee.id, 'Пример');
    f.project.chats.push(chat(f.employee.id, [msg]));
    await f.workspace.store.save();
    review.configure({ instruction: 'Первое правило', intervalMinutes: 15, revision: 0 }, 'admin');
    const repo = f.workspace.store.requestReviews;
    repo.save({ ...repo.config(), autoSince: '2000-01-01T00:00:00.000Z', nextAt: Date.now() - 1 });
    review.start();
    for (let i = 0; i < 300 && !repo.config().lastAt; i++) await sleep(10);
    assert.ok(repo.config().error);
    assert.equal(repo.rows('').length, 0);
    f.holder.respond = async () =>
      new Promise((resolve) => {
        release = resolve;
      });
    review.manual(1, 'admin');
    for (let i = 0; i < 300 && !release; i++) await sleep(10);
    assert.ok(release);
    assert.throws(() => review.manual(1, 'admin'), /уже идёт/);
    review.configure({ instruction: 'Новое правило', intervalMinutes: 0, revision: 1 }, 'admin');
    release(JSON.stringify({ flagged: true, category: 'Старое', reason: 'Старое правило' }));
    await finished(f);
    assert.equal(repo.rows('').length, 0);
    f.holder.respond = async () => JSON.stringify({ flagged: true, category: 'Новое', reason: 'Новое правило' });
    review.manual(1, 'admin');
    const updated = await finished(f);
    assert.equal(updated.entries[0].ruleVersion, 2);
    assert.equal(updated.status.nextAt, undefined);
    f.project.chats = [];
    await f.workspace.store.save();
    assert.equal(repo.flagged(msg.id), undefined);
  } finally {
    await f.app.close();
  }
});
test('foreground chat queues behind a review only while its worker slot is occupied', async () => {
  let finishReview: ((answer: string) => void) | undefined;
  const f = await fixture(async (request) => {
    if (request.textOnly)
      return new Promise<string>((resolve) => {
        finishReview = resolve;
      });
    return 'Ответ сотруднику';
  });
  try {
    await f.workspace.settings({ executionConcurrency: 1 });
    f.project.chats.push(chat(f.employee.id, [message(f.employee.id, 'Проверить заявку')]));
    await f.workspace.store.save();
    f.workspace.requestReviews.configure({ instruction: 'Проверять заявки', intervalMinutes: 0, revision: 0 }, 'admin');
    f.workspace.requestReviews.manual(1, 'admin');
    for (let i = 0; i < 300 && !finishReview; i++) await sleep(10);
    assert.ok(finishReview);
    const base = '/api/projects/' + f.project.id + '/chats';
    const next = (await f.req('POST', base, f.token, {})).json();
    const result = await f.req('POST', base + '/' + next.id + '/messages', f.token, { text: 'Обычный вопрос' });
    assert.equal(result.statusCode, 202, result.body);
    assert.equal(f.workspace.getRun(result.json().id).status, 'queued');
    assert.equal(f.calls.length, 1);
    finishReview('{"flagged":false,"category":"","reason":""}');
    await finished(f);
    for (let i = 0; i < 300 && f.workspace.busy; i++) await sleep(10);
    assert.equal(f.workspace.getRun(result.json().id).status, 'complete');
    assert.equal(f.calls.length, 2);
  } finally {
    finishReview?.('{"flagged":false,"category":"","reason":""}');
    await f.app.close();
  }
});
