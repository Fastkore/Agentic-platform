import { BridgeError } from './store.js';

export const jsonReplyInstructions = 'Когда сотрудник просит вернуть ответ в чате в формате JSON, выдай одно корректное JSON-значение указанной формы. Весь ответ должен читаться JSON-парсером: без вводных сообщений, Markdown, ссылок вне значения, пояснений и блока fastkore-visual. Для вопросов о JSON и для заказа файла .json соблюдай запрошенный формат результата.';

// Match requests for the format of the reply, rather than a mention in a filename, quoted example or input.
const replyVerb = /^(?:(?:верни|ответь|выдай|выведи|представь|оформи|покажи|дай|пришли|передай)(?:те)?|return|reply|respond|output|answer)$/iu;
const formatWords = new Set('результат ответ данные его их только строго чистый валидный в виде формате как текстом as with in only raw valid a an the result format'.split(' '));
const formatLabel = /(?:^|[.!?;\n])\s*(?:(?:формат(?: ответа)?|response format)\s*[:=—-]\s*|(?:ответ|результат)\s+(?:(?:только|строго)\s+)?в\s+(?:формате\s+)?|(?:только|строго|only|raw)\s+)$/iu;
export function requestsJsonReply(question: string) {
  if (!/\bjson\b/i.test(question)) return false;
  const prose = question.replace(/```[\s\S]*?(?:```|$)|«[^»]*»|"[^"\n]*"/g, ' ').replace(/`json`/gi, 'JSON');
  if (/^\s*json(?: only)?[.!]?\s*$/iu.test(prose)) return true;
  for (const mention of prose.matchAll(/\bjson\b/gi)) {
    const before = prose.slice(Math.max(0, mention.index - 160), mention.index);
    const after = prose.slice(mention.index + 4, mention.index + 164);
    if (/^(?:[-\s]*(?:файл|file)|\.\w)/iu.test(after)) continue;
    if (/^[^.!?;\n]*?\s(?:и|затем|and|then)\s+(?:поясни|объясни|explain)/iu.test(after)) continue;
    if (formatLabel.test(before)) return true;
    const words = before.toLowerCase().trimEnd().split(/[\s,;:.!?]+/u);
    while (formatWords.has(words.at(-1) ?? '')) words.pop();
    const verb = words.pop() ?? '';
    if (replyVerb.test(verb) && !['не', 'not', 'never', "don't"].includes(words.at(-1) ?? '')) return true;
  }
  return false;
}

function isJson(text: string) {
  try { JSON.parse(text); return true; } catch { return false; }
}

// Workers can concatenate public progress messages with the final answer. Keep the
// original JSON spelling (including large integers), and never salvage individual fields.
export function jsonReplyText(reply: string): string {
  const text = reply.trim();
  if (isJson(text)) return text;
  const label = /^(?:(?:вот\s+)?(?:ответ|результат|json)|answer|result)\s*:\s*/iu;
  const lines = text.split('\n');
  const startsValue = (line: string) => /^(?:\{|\[|"|-?\d|true\b|false\b|null\b)/u.test(line.trimStart().replace(label, ''));
  const first = lines.findIndex(startsValue);
  const last = lines.findLastIndex(line => startsValue(line) || /[}\]]\s*$/u.test(line));
  if (first >= 0 && last >= first) {
    const value = lines.slice(first, last + 1).join('\n').trim().replace(label, '');
    if (isJson(value)) return value;
  }
  throw new BridgeError('Модель не вернула однозначный корректный JSON для ответа.', 502);
}
