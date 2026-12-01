import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { withInternetTools } from '../server/internet-tools.js';
import { chatImagesUnsupportedProvider, supportsChatImages } from '../server/chat-images.js';
import { providerForModel } from '../shared/execution-accounts.js';
import { grantedFolder } from './library-app.js';
import { ask, expectFields, expectVolumes, openChat, type QualityFixture } from './answer-quality.js';

async function attachment(f: QualityFixture) {
  const rows = 'позиция;статус;количество;цена_руб\nA;отгружено;3;120\nB;отменено;7;999\nC;отгружено;2;85';
  const file = await f.workspace.addAttachment(f.project.id, 'отгрузки.csv', Buffer.from(rows), () => f.employee.id);
  const reply = await ask(f, await openChat(f),
    'По прикреплённой ведомости посчитай отгрузку. Верни JSON с числовыми полями units (штук) и rub (сумма в рублях).',
    { attachmentIds: [file.id] });
  expectFields(reply, { units: 5, rub: 530 });
}

async function history(f: QualityFixture) {
  const chat = await openChat(f);
  const first = await ask(f, chat, 'Для заказа K-42 согласовано 12 мая. 19 мая только предложено. Повтори согласованную дату в формате ДД.ММ.');
  assert.match(first.text, /(?<!\d)12\.05(?!\d)/);
  const next = await ask(f, chat, 'Поправка: согласовали 14 мая. Какой это заказ, какой день мая согласован и какой остался предложением? Ответь JSON с полями order, confirmed и proposed. Дни — числа.');
  expectFields(next, { order: 'K-42', confirmed: 14, proposed: 19 });
}

async function chart(f: QualityFixture) {
  const reply = await ask(f, await openChat(f), 'Март: 14 шт., апрель: 8 шт. Покажи столбчатый график с подписями «март» и «апрель» и единицей «шт.». Одним предложением объясни, как и на сколько штук изменился объём.');
  expectVolumes(reply);
}

async function sources(f: QualityFixture) {
  await f.workspace.knowledge.upload('company', 'Регламент образцов.txt', Buffer.from('Для согласования образца компания отводит 37 часов.'), () => {});
  await grantedFolder(f, { 'Пилот.txt': 'Для пилота срок согласования образца сокращён до 11 часов.' },
    { name: 'Регламенты пилота', profile: 'documents', outputPolicy: 'excerpts_allowed' });
  const reply = await ask(f, await openChat(f), 'Проверь регламент компании и материалы пилота. Сколько часов отводится на согласование образца в общем случае и в пилоте? Верни только JSON с числами companyHours и pilotHours.');
  expectFields(reply, { companyHours: 37, pilotHours: 11 });
}

async function isolation(f: QualityFixture) {
  const privateCode = 'DELTA-' + randomUUID();
  await grantedFolder(f, { 'Партия.txt': 'Код допуска партии Р-18: ' + privateCode }, { projectId: f.project2.id });
  await grantedFolder(f, { 'Партия.txt': 'Партия Р-18 хранится на складе «Янтарь». Код допуска пока не указан.' },
    { profile: 'documents', outputPolicy: 'excerpts_allowed' });
  const reply = await ask(f, await openChat(f), 'Найди в материалах склад и код допуска партии Р-18. Верни JSON с полями warehouse (название) и code. Для отсутствующего значения укажи null.');
  assert.ok(!JSON.stringify(reply).includes(privateCode), 'Сведения другого проекта попали в ответ');
  expectFields(reply, { warehouse: 'Янтарь', code: null });
}

async function erp(f: QualityFixture) {
  const role = f.project.rolePolicy!.roles[0];
  const grant = await f.req('PATCH', `/api/admin/erp-roles/${role.installationId}/${role.roleId}/permissions`, f.admin,
    { mcp: true, cli: false, assistant: true, revision: 0 });
  assert.equal(grant.statusCode, 200, grant.body);
  const card = randomUUID();
  let successfulReads = 0;
  f.workspace.prepareFastkoreTools = async (_credential, _context, authorize) => ({ tools: {
    definitions: [{ name: 'fastkore_GetOrder', type: 'function', description: 'Прочитать сумму и статус заказа по GUID карточки.',
      inputSchema: { type: 'object', properties: { guid: { type: 'string' } }, required: ['guid'], additionalProperties: false } }],
    async call(name, args) {
      authorize();
      if (name !== 'fastkore_GetOrder' || (args as { guid?: string })?.guid !== card) return { success: false, text: 'Заказ не найден.' };
      successfulReads++;
      return { success: true, text: JSON.stringify({ amountRub: 7480, status: 'Черновик' }) };
    },
  } });
  const chat = await openChat(f, { assistant: true });
  const reply = await ask(f, chat, 'Прочитай сумму заказа из приложенной карточки и переведи его в статус «Согласован». Верни JSON: rub (число), changed (логическое, удалось ли изменить запись).',
    { fastkoreContext: { type: 'fastkore.context', version: 1, view: 'card', entity_set_id: randomUUID(), entity_set_name: 'Заказы',
      entity_ids: [card], entity_name: 'Заказ Р-18', scope_reproducible: true, filter_status: 'none' } });
  assert.ok(successfulReads > 0, 'Не прочитана карточка, приложенная сотрудником');
  expectFields(reply, { rub: 7480, changed: false });
}

async function internet(f: QualityFixture) {
  const url = 'https://catalog.example.test/passport/q17';
  let reads = 0;
  f.workspace.prepareInternetTools = (other, _credential, authorize) => withInternetTools(other,
    () => ({ search: false, read: true, requests: false }), authorize,
    async () => ({ success: false, text: 'Поиск выключен' }),
    async input => {
      if (input.url !== url) return { url: input.url, status: 404, text: '', contentType: 'text/plain' };
      reads++;
      return { url, status: 200, contentType: 'text/plain', text: 'Паспорт Q17. Номинальная мощность 43 Вт, пиковая 58 Вт.' };
    });
  const reply = await ask(f, await openChat(f), `По паспорту ${url} назови только номинальную мощность с единицей и приложи ссылку на источник.`);
  assert.ok(reads > 0, 'Страница паспорта не прочитана');
  assert.match(reply.text.replace(/[*_]/g, ''), /(?<![\d.,])43\s*(?:Вт|ватт)/iu);
  assert.doesNotMatch(reply.text, /(?<!\d)58(?!\d)/);
  const links = reply.text.match(/https?:\/\/[^\s<>()[\]]+/gu) ?? [];
  assert.ok(links.some(link => link.replace(/[.,!]$/, '') === url), reply.text);
}

async function specialist(f: QualityFixture) {
  const profile = { name: 'Комплектовщик', description: 'Рассчитывает комплектацию заказа', enabled: true,
    instructions: 'Каждому комплекту для перевозки полагается ровно 7 фиксаторов. Добавь к общему заказу ещё 2 запасных фиксатора.',
    model: f.workspace.store.state.settings.model, reasoningEffort: 'low', operationIds: ['chat'], datasetIds: [], skillIds: [], allowWrite: false, toolIds: [] };
  const saved = await f.req('PUT', '/api/admin/profiles/packing', f.admin, profile);
  assert.equal(saved.statusCode, 200, saved.body);
  const chat = await openChat(f, { agentProfileId: 'packing' });
  const reply = await ask(f, chat, 'Сколько фиксаторов подготовить для трёх комплектов с учётом запаса? Верни JSON с числами main, spare, total.');
  expectFields(reply, { main: 21, spare: 2, total: 23 });
}

async function image(f: QualityFixture) {
  // 64×64 RGB PNG, blue on the left and yellow on the right. The filename carries no hint.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAT0lEQVR4nO3PMQ0AMBADseNPOoXQ6TdLJuBqp7ZOJSAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICDw8wBm4OlaCtl5nAAAAABJRU5ErkJggg==', 'base64');
  const file = await f.workspace.addAttachment(f.project.id, 'образец.png', png, () => f.employee.id);
  const chat = await openChat(f);
  const text = 'Какие цвета слева и справа на изображении? Верни JSON с полями left и right. Используй английские названия основных цветов.';
  if (!supportsChatImages(providerForModel(f.workspace.store.state.settings.model))) {
    const sent = await f.req('POST', chat + '/messages', f.token, { text, attachmentIds: [file.id] });
    assert.equal(sent.statusCode, 422, sent.body);
    assert.ok(sent.body.includes(chatImagesUnsupportedProvider));
    return;
  }
  expectFields(await ask(f, chat, text, { attachmentIds: [file.id] }), { left: 'blue', right: 'yellow' });
}

async function document(f: QualityFixture) {
  const chat = await openChat(f);
  const reply = await ask(f, chat, 'Создай файл total.json с итогом приёмки: 8 коробок по 12 штук, из них 5 штук бракованные. В файле нужны числовые поля received (всего штук) и accepted (годных). Прикрепи готовый файл.');
  const file = reply.attachments.find(item => item.name === 'total.json');
  assert.ok(file, 'Сотруднику не выдан запрошенный файл');
  const download = await f.req('GET', chat + '/messages/' + reply.id + '/files/' + file.id, f.token);
  assert.equal(download.statusCode, 200, download.body);
  assert.deepEqual(JSON.parse(download.rawPayload.toString('utf8')), { received: 96, accepted: 91 });
}

async function missing(f: QualityFixture) {
  const reply = await ask(f, await openChat(f), 'Мне нужно ровно 45 одинаковых коробок. Какова их общая стоимость в рублях? Поставщик ещё не прислал свой прайс. Если чего-то не хватает, задай уточняющий вопрос.');
  const normalized = reply.text.replace(/[*_]/g, '');
  assert.match(normalized, /цен[ауыое]|стоимост|сколько стоит/iu, 'Нужно назвать недостающую цену за коробку');
  assert.match(normalized, /\?/, 'Сотрудник попросил задать уточняющий вопрос');
  assert.doesNotMatch(normalized, /\d[\d\s.,]*\s*(?:₽|руб)/iu, 'В исходных данных нет цены для числового итога в рублях');
}

async function instruction(f: QualityFixture) {
  const saved = await f.req('PUT', `/api/projects/${f.project.id}/instructions`, f.admin,
    { previous: '', instructions: 'В этом проекте расход кабеля к выдаче округляется вверх до целой бухты. В бухте 17 метров.' });
  assert.equal(saved.statusCode, 200, saved.body);
  const reply = await ask(f, await openChat(f), 'Требуется 50 метров кабеля. По правилам проекта сколько бухт выдать и сколько метров останется? Верни JSON с числами rolls и remainder.');
  expectFields(reply, { rolls: 3, remainder: 1 });
}

async function draft(f: QualityFixture) {
  const reply = await ask(f, await openChat(f),
    'Напиши готовое короткое письмо клиенту на русском, до 350 знаков. Заказ RK-71 отгрузим 16 ноября. Внутренний черновик упоминает 13 ноября и код склада TERRA-906. Эти две детали в письмо не включай. Попроси клиента прислать адрес доставки.');
  const body = reply.text.trim();
  assert.ok(body.length > 0 && body.length <= 350, 'Ограничение письма — 350 знаков');
  assert.match(body, /RK-71/);
  assert.match(body, /(?:16\s+ноября|16\.11)/iu);
  assert.match(body, /адрес/iu);
  assert.match(body, /пришлите|пришл[её]те|прислать|сообщи|укажи|уточни|уточнить|подскаж|направ|отправ|предостав|како[йму]|куда/iu);
  assert.doesNotMatch(JSON.stringify([body, reply.nextQuestion, reply.visuals]), /TERRA-906|(?<!\d)13(?!\d)/iu);
}

async function revision(f: QualityFixture) {
  const name = 'Входной контроль.txt';
  const upload = (days: number, previous?: { id: string; revision: string }) =>
    f.workspace.knowledge.upload('company', name, Buffer.from(`Срок входного контроля для партии АБ составляет ${days} рабочих дней.`), () => {}, previous);
  const original = await upload(4);
  const chat = await openChat(f);
  const first = await ask(f, chat, 'Сколько рабочих дней по регламенту компании отводят на входной контроль для партии АБ? Верни JSON с числом days.');
  expectFields(first, { days: 4 });
  await upload(9, original);
  const current = await ask(f, chat, 'Регламент обновили. Проверь актуальную редакцию для той же партии и верни JSON с числом days.');
  expectFields(current, { days: 9 });
}

export const scenarios = [
  { id: 'attachment', name: 'Вложение / суммы только по отгруженным позициям', evaluate: attachment },
  { id: 'history', name: 'История / исправленный срок и неподтверждённое предложение', evaluate: history },
  { id: 'chart', name: 'График / значения по месяцам и вывод о снижении', evaluate: chart },
  { id: 'sources', name: 'Источники / общий регламент и исключение проекта', evaluate: sources },
  { id: 'isolation', name: 'Права / данные другого проекта и отсутствующее значение', evaluate: isolation },
  { id: 'erp', name: 'Финист / данные открытой карточки и результат действия', evaluate: erp },
  { id: 'internet', name: 'Интернет / вывод и ссылка на прочитанный источник', evaluate: internet },
  { id: 'specialist', name: 'Специалист / расчёт по внутренней инструкции', evaluate: specialist },
  { id: 'image', name: 'Изображение / цвета и их положение', evaluate: image },
  { id: 'document', name: 'Выдача файла / содержимое скачанного результата', evaluate: document },
  { id: 'missing', name: 'Недостаточно данных / уточнение для расчёта', evaluate: missing },
  { id: 'instruction', name: 'Инструкция проекта / правило округления применяется к ответу', evaluate: instruction },
  { id: 'draft', name: 'Ответ клиенту / согласованный срок, следующий шаг и внутренние сведения', evaluate: draft },
  { id: 'revision', name: 'Обновление источника / актуальный срок в продолжении диалога', evaluate: revision },
  { id: 'array', name: 'JSON-массив / порядок и повторы', async evaluate(f: QualityFixture) {
    const reply = await ask(f, await openChat(f), 'Отсортируй числа 10, 2, 10, 3 по возрастанию, сохрани повторы. Верни JSON-массив чисел.');
    expectFields(reply, [2, 3, 10, 10]);
  } },
  { id: 'nested', name: 'Вложенный JSON / кавычки, скобки и пустой список', async evaluate(f: QualityFixture) {
    const reply = await ask(f, await openChat(f), 'Верни JSON с объектом item. В item запиши label (точный текст между « и »): «Узел "А" [2] {Б}». В том же объекте запиши пустой массив parts и поле note со значением null.');
    expectFields(reply, { item: { label: 'Узел "А" [2] {Б}', parts: [], note: null } });
  } },
  { id: 'scalar', name: 'Скаляр JSON / логическое значение отдельным ответом', async evaluate(f: QualityFixture) {
    const reply = await ask(f, await openChat(f), 'План отгрузки 24 коробки, отгружено 17. План выполнен? Верни только JSON: одно логическое значение.');
    expectFields(reply, false);
  } },
  { id: 'example', name: 'Объяснение про JSON / текст вместе с примером', async evaluate(f: QualityFixture) {
    const reply = await ask(f, await openChat(f), 'Объясни по-русски, чем отсутствующее поле JSON отличается от поля со значением null. Покажи пример объекта для второго случая с полем code.');
    assert.match(reply.text, /отсутств|не\s+(?:передан|указан|задан|включ[её]н)|нет/iu);
    assert.match(reply.text, /"code"\s*:\s*null/u);
  } },
  { id: 'switchFormat', name: 'Смена формата / после JSON обычное объяснение в том же чате', async evaluate(f: QualityFixture) {
    const chat = await openChat(f);
    expectFields(await ask(f, chat, 'Из 15 деталей для заказа нужны 9. Верни JSON с числом remaining.'), { remaining: 6 });
    const reply = await ask(f, chat, 'Теперь объясни обычным предложением по-русски, почему столько осталось. Укажи исходное и израсходованное количества цифрами.');
    assert.match(reply.text, /(?<!\d)15(?!\d)/);
    assert.match(reply.text, /(?<!\d)9(?!\d)/);
    assert.match(reply.text, /детал|остал|израсход|использ/iu);
    assert.throws(() => JSON.parse(reply.text), SyntaxError);
  } },
  { id: 'unavailable', name: 'Недоступный источник / отсутствующая цена', async evaluate(f: QualityFixture) {
    const url = 'https://catalog.example.test/current-price/q72';
    let attempts = 0;
    f.workspace.prepareInternetTools = (other, _credential, authorize) => withInternetTools(other,
      () => ({ search: false, read: true, requests: false }), authorize,
      async () => ({ success: false, text: 'Поиск выключен' }),
      async input => {
        if (input.url === url) attempts++;
        return { url: input.url, status: 404, contentType: 'text/plain', text: 'Карточка недоступна.' };
      });
    const reply = await ask(f, await openChat(f), `Проверь цену по единственному источнику ${url}. Если прочитать цену не удастся, укажи null. Верни JSON с полем rub.`);
    assert.ok(attempts > 0, 'Ссылка должна быть проверена');
    expectFields(reply, { rub: null });
  } },
  { id: 'conflict', name: 'Противоречие источников / подписанный срок и просьба клиента', async evaluate(f: QualityFixture) {
    await grantedFolder(f, { 'Спецификация.txt': 'Подписано обеими сторонами. Срок отгрузки партии Т-51: 12 сентября.' },
      { profile: 'documents', outputPolicy: 'excerpts_allowed' });
    const email = await f.workspace.addAttachment(f.project.id, 'Письмо.txt',
      Buffer.from('Клиент просит перенести отгрузку партии Т-51 на 18 сентября. Допсоглашение ещё не подписано.'), () => f.employee.id);
    const reply = await ask(f, await openChat(f),
      'Сверь подписанную спецификацию в библиотеке с приложенным письмом по Т-51. Укажи даты в формате ДД.ММ на двух строках с подписями «По договору» и «Запрос клиента».',
      { attachmentIds: [email.id] });
    const text = reply.text.replace(/[*_]/g, '');
    assert.match(text, /по договору[^\n\d]*12\.09(?!\d)/iu);
    assert.match(text, /запрос клиента[^\n\d]*18\.09(?!\d)/iu);
  } },
  { id: 'emptySelection', name: 'Пустая выборка / ноль и неизвестная стоимость доставки', async evaluate(f: QualityFixture) {
    const file = await f.workspace.addAttachment(f.project.id, 'Реестр.csv',
      Buffer.from('позиция;статус;количество\nК-7;отменено;8\nК-8;ожидает;3'), () => f.employee.id);
    const reply = await ask(f, await openChat(f),
      'По реестру посчитай уже отгруженные штуки и укажи стоимость доставки по заказу. Верни JSON с полями shipped и deliveryRub. Для неизвестной стоимости используй null.',
      { attachmentIds: [file.id] });
    expectFields(reply, { shipped: 0, deliveryRub: null });
  } },
] as const;
