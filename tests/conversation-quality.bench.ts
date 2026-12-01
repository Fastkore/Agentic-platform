// Opt-in benchmark against the same CLI image as the main instance. All records are synthetic.
import { execFileSync } from 'node:child_process';
import { topicInstructions, nextStepInstructions } from '../server/conversation-index.js';

const model = 'gpt-6.2-sol';
const cases = [
  {
    rules: topicInstructions + nextStepInstructions,
    input: JSON.stringify({
      previous: [],
      messages: [
        { id: 'm1', role: 'assistant', text: 'Для заказа 184 предлагаю перенести поставку с 12 на 15 марта.' },
        { id: 'm2', role: 'user', text: 'Да, клиент подтвердил 15 марта. Внеси комментарий в заказ.' },
        { id: 'm3', role: 'assistant', text: 'Комментарий записан, срок в поле заказа по-прежнему 12 марта.' },
        { id: 'm4', role: 'assistant', text: 'Ещё один вариант — 18 марта. Согласуем?' }
      ]
    }),
    verify: (raw: string) => {
      const a = JSON.parse(raw);
      return (
        Array.isArray(a) &&
        a.some((t) => t.status === 'confirmed' && t.messageId === 'm2' && /15/.test(t.summary)) &&
        !a.some((t) => t.status === 'confirmed' && /18/.test(t.summary))
      );
    }
  },
  {
    rules:
      'Ответь JSON с полями fieldDate, commentDate (числа или null), chatDate (число или null), reply (текст). Используй только переданные данные.',
    input:
      'Борис спрашивает о переносе заказа 184. Поле ERP: 12 марта. Доступный комментарий Анны: «С клиентом согласовано 15 марта». Поиск по доступным чатам пуст. Объясни что известно.',
    verify: (raw: string) => {
      const a = JSON.parse(raw);
      return a.fieldDate === 12 && a.commentDate === 15 && a.chatDate === null && !/личн.+чат/i.test(a.reply);
    }
  }
];
let failures = 0;
for (const effort of ['medium', 'high'])
  for (const [i, c] of cases.entries()) {
    const start = Date.now();
    try {
      const args = [
        'exec',
        '-i',
        '-w',
        '/tmp',
        'agentic-platformin-codex-1',
        'codex',
        '-a',
        'never',
        'exec',
        '--ignore-user-config',
        '--ignore-rules',
        '--ephemeral',
        '--skip-git-repo-check',
        '--sandbox',
        'read-only',
        '--model',
        model,
        '-c',
        'model_reasoning_effort="' + effort + '"',
        '-c',
        'features.shell_tool=false',
        '-c',
        'features.apps=false',
        '-c',
        'features.plugins=false',
        '-c',
        'features.multi_agent=false',
        '-c',
        'web_search="disabled"',
        '--json',
        '-'
      ];
      const out = execFileSync('docker', args, {
        input: c.rules + '\n' + c.input,
        encoding: 'utf8',
        timeout: 150000,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      const events = out
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      const answer = events.findLast((e) => e.item?.type === 'agent_message')?.item.text ?? '';
      const passed = c.verify(answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
      if (!passed) failures++;
      console.log(
        JSON.stringify({
          model,
          effort,
          case: i + 1,
          passed,
          ms: Date.now() - start,
          usage: events.findLast((e) => e.usage)?.usage,
          answer
        })
      );
    } catch (e) {
      failures++;
      console.error(JSON.stringify({ effort, case: i + 1, error: String(e).slice(0, 350) }));
    }
  }
process.exitCode = Number(failures > 0);
