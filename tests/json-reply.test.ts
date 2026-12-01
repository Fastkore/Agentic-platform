import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import test from 'node:test';
import { jsonReplyText, requestsJsonReply } from '../server/json-reply.js';
import { ask, openChat } from './answer-quality.js';
import { fixture } from './library-app.js';

test('JSON output is scoped to an explicit reply format', () => {
  for (const question of ['Ответь JSON с полем days.', 'Верните данные в формате JSON.', 'Return only valid JSON.',
    'Формат ответа: JSON', 'Посчитай итог. Только JSON.', 'Верни JSON-массив.']) {
    assert.ok(requestsJsonReply(question), question);
  }
  for (const question of ['Объясни, что такое JSON.', 'Создай файл total.json.', 'Верни JSON-файл.',
    'Что значит «Верни только JSON»?', 'Do not return JSON.', 'Верни JSON и объясни пример словами.',
    'Почему ответ в формате JSON читается иначе?', 'Что возвращает JSON.parse?', 'Верни JSON с полем a и объясни его словами.']) {
    assert.equal(requestsJsonReply(question), false, question);
  }
});

test('only one complete JSON value is returned, with its original number and string literals', () => {
  const object = String.raw`{"id":9007199254740993,"name":"узел \"А\" } [","missing":null}`;
  for (const value of [object, '[\n  false,\n  []\n]', '"{строка}"', 'null', 'false', '0']) {
    assert.equal(jsonReplyText('Проверю.\n\n```json\n' + value + '\n```\nГотово.'), value);
    assert.equal(jsonReplyText('Проверю.\n\n' + value), value);
    assert.equal(jsonReplyText('Ответ: ' + value), value);
  }
  for (const invalid of ['', 'Не знаю.', '{"incomplete":\n{"ok":1}', '{"days":4}\n\n{"days":9}', '{"days":4}\n{', '{"n": 2,}']) {
    assert.throws(() => jsonReplyText(invalid), /корректный JSON/);
  }
});

test('an unfinished JSON reply stays out of the chat and the stored final answer is directly parseable', async t => {
  let observed = false;
  const f = await fixture(async () => 'Проверю.\n\n```json\n{"days":9}\n```', {
    afterDelta: async () => {
      const partial = (await f.req('GET', chat, f.token)).json().messages.at(-1);
      assert.equal(partial.status, 'running');
      assert.equal(partial.text, '');
      observed = true;
    },
  });
  t.after(async () => { await f.app.close(); await rm(f.root, { recursive: true, force: true }); });
  const chat = await openChat(f);
  const answer = await ask(f, chat, 'Верни только JSON с полем days.');
  assert.ok(observed);
  assert.equal(answer.text, '{"days":9}');
  assert.equal(f.workspace.getRun(answer.runId!).response, answer.text);
});
