import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Chat, Message, Run } from '../shared/types.js';
import type { fixture } from './library-app.js';

export type QualityFixture = Awaited<ReturnType<typeof fixture>>;

export async function openChat(f: QualityFixture, options: { assistant?: boolean; agentProfileId?: string } = {}) {
  const base = options.assistant ? '/api/assistant/chats' : `/api/projects/${f.project.id}/chats`;
  const created = await f.req('POST', base, f.token, { agentProfileId: options.agentProfileId });
  assert.equal(created.statusCode, 201, created.body);
  return base + '/' + created.json<Chat>().id;
}

// Evaluate the message the employee can actually retrieve, including output filtering and visuals.
export async function ask(f: QualityFixture, chat: string, text: string, options: { attachmentIds?: string[]; fastkoreContext?: object } = {}) {
  const sent = await f.req('POST', chat + '/messages', f.token, { text, ...options });
  assert.equal(sent.statusCode, 202, sent.body);
  const { id } = sent.json<Run>();
  const deadline = Date.now() + 150_000;
  const run = f.workspace.getRun(id);
  while (run.status === 'running' || run.status === 'queued') {
    if (Date.now() >= deadline) {
      await f.workspace.cancel(id);
      assert.fail('Истекло время ожидания ответа модели');
    }
    await sleep(50);
  }
  assert.equal(run.status, 'complete', run.error ?? run.progress);
  const result = await f.req('GET', chat, f.token);
  assert.equal(result.statusCode, 200, result.body);
  const answer = result.json<Chat>().messages.find(m => m.role === 'assistant' && m.runId === id);
  assert.ok(answer, 'В чате нет ответа на отправленный запрос');
  assert.equal(answer.status, 'complete');
  const model = f.workspace.store.state.settings.model;
  if (model) assert.equal(answer.model, model, 'В чате ответила другая модель');
  return answer;
}

export function expectFields(answer: Message, expected: unknown) {
  assert.deepEqual(JSON.parse(answer.text), expected);
  assert.equal(answer.visuals, undefined);
  assert.equal(answer.nextQuestion, undefined);
}

export function expectVolumes(answer: Message) {
  const chart = answer.visuals?.find(block => block.type === 'chart');
  assert.ok(chart, 'В опубликованном ответе отсутствует график');
  const points = chart.points.map(p => [p.label.trim().toLowerCase(), p.value]).sort();
  assert.deepEqual(points, [['апрель', 8], ['март', 14]]);
  assert.match(chart.unit ?? '', /^шт\.?$/i);
  const text = answer.text.replace(/[*_]/g, '');
  assert.match(text, /(?:на\s+|[−–-]\s*)(?:6(?!\d|[.,]\d|\s*%)|шесть)|(?<![\d.,])6\s*(?:шт|единиц)/iu,
    'В пояснении должна быть разница в шесть штук');
  assert.match(text, /меньше|ниже|сниз|сократ|падени|упал|уменьш|снижен/iu, 'В пояснении должно быть указано снижение');
}
