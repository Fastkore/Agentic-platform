// Feed this script to node in the deployed Codex worker. Only synthetic history is used.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
function connection() {
  const proc = spawn('codex', ['-c', 'features.shell_tool=false', 'app-server', '--listen', 'stdio://'], {
    stdio: ['pipe', 'pipe', 'ignore']
  });
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const send = (message) => proc.stdin.write(JSON.stringify(message) + '\n');
  const until = async (predicate) => {
    for (;;) {
      const row = await lines.next();
      if (row.done) throw Error('CLI closed');
      const m = JSON.parse(row.value);
      if (predicate(m)) return m;
    }
  };
  const request = async (method, params) => {
    const ticket = ++id;
    send({ id: ticket, method, params });
    const m = await until((x) => x.id === ticket);
    if (m.error) throw Error(m.error.message);
    return m.result;
  };
  const start = async () => {
    await request('initialize', {
      clientInfo: { name: 'history-acceptance', version: '1' },
      capabilities: { experimentalApi: true }
    });
    send({ method: 'initialized' });
  };
  const turn = async (threadId, text) => {
    await request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }], effort: 'medium' });
    let reply = '';
    await until((m) => {
      if (m.method === 'item/completed' && m.params?.item?.type === 'agentMessage') reply = m.params.item.text;
      if (m.method === 'turn/completed' && m.params?.turn?.status !== 'completed') throw Error('Turn failed');
      return m.method === 'turn/completed';
    });
    return reply;
  };
  return { start, request, until, turn, stop: () => proc.kill() };
}
const timer = setTimeout(() => {
  console.error('timeout');
  process.exit(1);
}, 180000);
const params = {
  cwd: '/tmp',
  model: 'gpt-6.2-sol',
  approvalPolicy: 'never',
  sandbox: 'read-only',
  config: { features: { shell_tool: false, apps: false, plugins: false, multi_agent: false }, web_search: 'disabled' }
};
let client = connection();
try {
  await client.start();
  try {
    await client.request('thread/resume', { ...params, threadId: randomUUID() });
    throw Error('Unexpected successful resume');
  } catch (e) {
    console.log('missing-session diagnostic', String(e).slice(0, 200));
  }
  const { thread } = await client.request('thread/start', params);
  await client.turn(
    thread.id,
    'Учебный заказ 184. Клиент подтвердил 15 марта. 18 марта только предложено, ответа нет. Следующий шаг — сверить складской резерв. Кратко зафиксируй.'
  );
  await client.request('thread/compact/start', { threadId: thread.id });
  await client.until((m) => m.method === 'turn/completed');
  client.stop();
  client = connection();
  await client.start();
  await client.request('thread/resume', { ...params, threadId: thread.id, excludeTurns: true });
  const answer = await client.turn(
    thread.id,
    'Назови подтверждённое число марта, открытое предложение и следующий шаг. Ответ только JSON с полями confirmed (число), proposed (число), next (текст).'
  );
  const parsed = JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  if (parsed.confirmed !== 15 || parsed.proposed !== 18 || !/резерв/i.test(parsed.next))
    throw Error('Incorrect recovery ' + answer);
  console.log(JSON.stringify({ model: params.model, compacted: true, resumed: true, answer: parsed }));
} finally {
  client.stop();
  clearTimeout(timer);
}
