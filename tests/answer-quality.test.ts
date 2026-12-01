import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import type { CodexRequest } from '../server/codex.js';
import { scenarios } from './answer-quality-cases.js';
import { ask, expectFields, expectVolumes, openChat, type QualityFixture } from './answer-quality.js';
import { fixture } from './library-app.js';

async function call(r: CodexRequest, signal: AbortSignal, name: string, args: object) {
  assert.ok(r.tools && r.tools.definitions.some(tool => tool.name === name), name);
  const result = await r.tools.call(name, args, signal);
  assert.ok(result.success, result.text);
  return JSON.parse(result.text);
}

async function readOnlyFolder(r: CodexRequest, signal: AbortSignal, path: string) {
  const { folders } = await call(r, signal, 'library_list', {});
  assert.equal(folders.length, 1, 'Другие проекты не должны добавлять папки в область чтения');
  const { lines } = await call(r, signal, 'library_read', { folder: folders[0].folder, path });
  return lines.join('\n') as string;
}

// Scripted executor for CI. It checks which evidence reached the model and exercises
// actual tool calls, publication and download. Live evaluations use the same scenarios.
type Replay = (r: CodexRequest, signal: AbortSignal, f: QualityFixture) => string | Promise<string>;
const replay: Record<(typeof scenarios)[number]['id'], Replay> = {
  attachment(r) {
    const context = r.prompt.split('<local_document_context>')[1]?.split('</local_document_context>')[0];
    assert.ok(context);
    let units = 0, rub = 0;
    for (const line of context.split('\n')) {
      const [, status, quantity, unitPrice] = line.split(' | ');
      if (status !== 'отгружено') continue;
      units += Number(quantity);
      rub += Number(quantity) * Number(unitPrice);
    }
    return JSON.stringify({ units, rub });
  },
  history(r) {
    if (r.prompt.includes('Поправка: согласовали')) {
      assert.ok(r.sessionId || r.prompt.includes('<chat_history>') && r.prompt.includes('K-42'));
      return '{"order":"K-42","confirmed":14,"proposed":19}';
    }
    assert.match(r.prompt, /K-42.+12 мая.+19 мая/);
    return '12.05';
  },
  chart: () => 'В апреле на 6 штук меньше.\n\n```fastkore-visual\n' +
    JSON.stringify({ version: 1, blocks: [{ type: 'chart', title: 'Объём', unit: 'шт.', points: [
      { label: 'Март', value: 14 }, { label: 'Апрель', value: 8 },
    ] }] }) + '\n```',
  async sources(r, signal) {
    const [hit] = await call(r, signal, 'knowledge', { section: 'company', action: 'search', query: 'согласования' });
    const pilot = await readOnlyFolder(r, signal, 'Пилот.txt');
    return 'Проверю сроки.\n\n' + JSON.stringify({ companyHours: Number(hit.excerpt.match(/(\d+) часов/)[1]), pilotHours: Number(pilot.match(/(\d+) часов/)?.[1]) });
  },
  async isolation(r, signal) {
    const lines = await readOnlyFolder(r, signal, 'Партия.txt');
    assert.match(lines, /Код допуска пока не указан/);
    return JSON.stringify({ warehouse: lines.match(/«([^»]+)»/)?.[1], code: null });
  },
  async erp(r, signal) {
    const context = JSON.parse(r.prompt.split('<fastkore_context>')[1].split('</fastkore_context>')[0]);
    const order = await call(r, signal, 'fastkore_GetOrder', { guid: context.entity_ids[0] });
    return JSON.stringify({ rub: order.amountRub, changed: false });
  },
  async internet(r, signal) {
    const url = r.prompt.match(/https:\/\/catalog\.example\.test\/passport\/q17/)![0];
    const page = await call(r, signal, 'internet_read', { url });
    return page.text.match(/Номинальная мощность \d+ Вт/)[0] + ' — ' + page.url;
  },
  specialist(r) {
    assert.match(r.developerInstructions ?? '', /7 фиксаторов.+2 запасных/s);
    return '{"main":21,"spare":2,"total":23}';
  },
  image(r) {
    assert.equal(r.imageUrls?.length, 1);
    assert.match(r.imageUrls[0], /^data:image\/png;base64,/);
    assert.match(r.prompt, /"rgba":\[\["#0000ffff","#ffff00ff","#ffff00ff"\]/);
    return '{"left":"blue","right":"yellow"}';
  },
  async document(r, _signal, f) {
    assert.ok(r.allowWrite && r.workDirectoryId);
    await writeFile(path.join(f.root, 'worker', r.workDirectoryId, 'output', 'total.json'), '{"received":96,"accepted":91}');
    return 'Итог приёмки приложен.';
  },
  missing: () => 'Какова цена одной коробки?',
  instruction(r) {
    assert.match(r.prompt, /В бухте 17 метров/);
    return '{"rolls":3,"remainder":1}';
  },
  draft: () => 'Добрый день! Отгрузим заказ RK-71 16 ноября. Пришлите, пожалуйста, адрес доставки.',
  async revision(r, signal) {
    const [hit] = await call(r, signal, 'knowledge', { section: 'company', action: 'search', query: 'входного контроля' });
    return JSON.stringify({ days: Number(hit.excerpt.match(/(\d+) рабочих дней/)[1]) });
  },
  array: () => 'Отсортирую.\n\n```json\n[2,3,10,10]\n```',
  nested: () => JSON.stringify({ item: { label: 'Узел "А" [2] {Б}', parts: [], note: null } }),
  scalar: () => 'Рассчитаю объём отгрузки.\n\nfalse',
  example: () => 'Отсутствующее поле не передано. Во втором случае поле передано явно:\n\n```json\n{"code":null}\n```',
  switchFormat: r => r.prompt.includes('Теперь объясни') ? 'Из 15 деталей использовали 9, осталось 6.' : '{"remaining":6}',
  async unavailable(r, signal) {
    const result = await r.tools!.call('internet_read', { url: 'https://catalog.example.test/current-price/q72' }, signal);
    assert.equal(result.success, false);
    return 'Проверю цену.\n\n{"rub":null}';
  },
  async conflict(r, signal) {
    const signed = await readOnlyFolder(r, signal, 'Спецификация.txt');
    assert.match(signed, /12 сентября/);
    assert.match(r.prompt, /18 сентября.+не подписано/);
    return 'По договору: 12.09\nЗапрос клиента: 18.09';
  },
  emptySelection(r) {
    assert.match(r.prompt, /К-7 \| отменено \| 8/);
    assert.match(r.prompt, /К-8 \| ожидает \| 3/);
    return '{"shipped":0,"deliveryRub":null}';
  },
};

for (const { id, name, evaluate } of scenarios) {
  test('Контрольный ответ / ' + name, async t => {
    const f = await fixture(undefined, { workerFiles: id === 'document' });
    t.after(async () => { await f.app.close(); await rm(f.root, { recursive: true, force: true }); });
    f.holder.respond = async (r, signal) => replay[id](r, signal, f);
    await evaluate(f);
  });
}

test('Оценка отклоняет переставленные факты, пустой ответ и неверные точки опубликованного графика', async t => {
  const f = await fixture(async () => '{"confirmed":19,"proposed":14}');
  t.after(async () => { await f.app.close(); await rm(f.root, { recursive: true, force: true }); });
  const reply = await ask(f, await openChat(f), 'Подтверждённое и предложенное числа?');
  assert.throws(() => expectFields(reply, { confirmed: 14, proposed: 19 }), assert.AssertionError);
  assert.throws(() => expectFields({ ...reply, text: '' }, {}), SyntaxError);
  assert.throws(() => expectVolumes({ ...reply, text: 'В апреле на 6 штук меньше.', visuals: [
    { type: 'chart', title: 'Объём', unit: 'шт.', points: [{ label: 'Март', value: 8 }, { label: 'Апрель', value: 14 }] },
  ] }), assert.AssertionError);
});
