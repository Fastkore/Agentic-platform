import { readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('codex mock 1.0'); process.exit(0); }
if (args[0] === 'login') { console.error('Logged in using ChatGPT'); process.exit(0); }
if (args.includes('app-server')) {
  let steeringThread, htmlImageThread, localChat, instructions, dynamicTools;
  for await (const line of createInterface({ input: process.stdin })) {
    const request = JSON.parse(line);
    if (request.method === 'initialize') console.log(JSON.stringify({ id: request.id, result: { userAgent: 'fake' } }));
    if (request.method === 'account/rateLimits/read') console.log(JSON.stringify({ id: request.id, result: {
      rateLimitsByLimitId: { codex: { primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1794397200 }, secondary: null } },
      rateLimitResetCredits: { availableCount: 2 }
    } }));
    if (request.method === 'model/list') console.log(JSON.stringify({ id: request.id, result: request.params.cursor ? {
      data: [{ id: 'test-b', model: 'test-b', displayName: 'Test Model B' }], nextCursor: null
    } : {
      data: [{ id: 'test-a', model: 'test-a', displayName: 'Test Model A', isDefault: true }, { id: 'hidden', model: 'hidden', hidden: true }], nextCursor: 'next'
    } }));
    if (request.method === 'thread/start' || request.method === 'thread/resume') {
      instructions = request.params.developerInstructions;
      dynamicTools = request.params.dynamicTools;
      localChat = request.params.sandbox && request.params.developerInstructions?.includes('my_instructions');
      console.log(JSON.stringify({ id: request.id, result: { thread: { id: request.params.threadId ?? '87db344a-98f3-42c8-bba8-c7d9f3dcff11' } } }));
    }
    if (request.method === 'turn/start') {
      const threadId = request.params.threadId;
      console.log(JSON.stringify({ id: request.id, result: { turn: { id: 'turn-1' } } }));
      if (request.params.input[0].text === 'VERIFY_TURN_USAGE') {
        const emit = (method, params) => console.log(JSON.stringify({method, params: {threadId, ...params}}));
        const count = n => ({inputTokens: n * 100, cachedInputTokens: n * 80, outputTokens: n});
        for (const [turnId, n] of [['old', 6], ['turn-1', 7], ['turn-1', 7], ['turn-1', 8]]) {
          emit('thread/tokenUsage/updated', {turnId, tokenUsage: {total: count(n), last: count(1)}});
        }
        emit('item/completed', {item: {type: 'agentMessage', id: 'answer', text: JSON.stringify({args,instructions,dynamicTools})}});
        emit('turn/completed', {turn: {id: 'turn-1', status: 'completed'}});
        continue;
      }
      if (request.params.input[0].text === 'CAPACITY_BACKOFF') {
        process.stderr.write('WARN session_loop: codex_core::responses_retry: stream disconnected - retrying sampling request (1/5 in 345.978s)... ');
        setTimeout(() => process.stderr.write('sampling_error=Selected model is at capacity. Please try a different model.\n'), 20);
        continue;
      }
      if (request.params.input[0].text === 'CAPACITY_NOTIFICATION') {
        console.log(JSON.stringify({ method: 'error', params: { threadId, turnId: 'turn-1', willRetry: true,
          error: { codexErrorInfo: 'serverOverloaded', message: 'Unavailable' } } }));
        continue;
      }
      if (request.params.input[0].text.includes('VERIFY_HTML_IMAGE')) {
        htmlImageThread = threadId;
        console.log(JSON.stringify({ id: 92, method: 'item/tool/call', params: {
          threadId, turnId: 'turn-1', callId: 'html-image', tool: 'fastkore_cli_html_image', arguments: {},
        } }));
        continue;
      }
      if (request.params.input[0].text.includes('VERIFY_CHAT_IMAGE')) {
        const images = request.params.input.filter(input => input.type === 'image');
        console.log(JSON.stringify({ method: 'item/completed', params: {
          threadId, item: { id: 'input', type: 'userMessage', content: request.params.input },
        } }));
        const text = JSON.stringify({
          images: images.map(({ url }) => ({
            mime: url.split(';')[0],
            hash: createHash('sha256').update(Buffer.from(url.split(',')[1], 'base64')).digest('hex'),
          })),
          hasDocument: request.params.input[0].text.includes('Текстовый файл тоже прочитан'),
        });
        console.log(JSON.stringify({ method: 'item/completed', params: {
          threadId, item: { id: 'vision', type: 'agentMessage', text },
        } }));
        console.log(JSON.stringify({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } }));
        continue;
      }
      if (request.params.input[0].text.includes('WAIT_FOR_STEER')) {
        steeringThread = threadId;
        console.log(JSON.stringify({ id: 91, method: 'item/tool/call', params: { threadId, turnId: 'turn-1', callId: 'slow-tool', tool: 'knowledge', arguments: {} } }));
        continue;
      }
      if (localChat) {
        console.log(JSON.stringify({ method: 'item/completed', params: { threadId, item: { id: 'text-1', type: 'agentMessage', text: 'В таблице: Кофе — 42.\n\n**Готово.**' } } }));
        console.log(JSON.stringify({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } }));
        continue;
      }
      console.log(JSON.stringify({ method: 'item/reasoning/textDelta', params: { threadId, delta: 'PRIVATE_REASONING' } }));
      console.log(JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId, itemId: 'text-1', delta: 'Проверяю' } }));
      setTimeout(() => {
        console.log(JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId, itemId: 'text-1', delta: ' документы.' } }));
        console.log(JSON.stringify({ method: 'item/completed', params: { threadId, item: { id: 'text-1', type: 'agentMessage', text: 'Проверяю документы.' } } }));
        console.log(JSON.stringify({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } }));
      }, 300);
    }
    if (request.id === 92 && htmlImageThread) {
      const items = request.result?.contentItems ?? [];
      const image = items.find(item => item.type === 'inputImage');
      if (!image || items.some(item => item.text?.includes('base64,'))) process.exit(1);
      const text = createHash('sha256').update(Buffer.from(image.imageUrl.split(',')[1], 'base64')).digest('hex');
      console.log(JSON.stringify({ method: 'item/completed', params: { threadId: htmlImageThread, item: { id: 'vision', type: 'agentMessage', text } } }));
      console.log(JSON.stringify({ method: 'turn/completed', params: { threadId: htmlImageThread, turn: { status: 'completed' } } }));
    }
    if (request.method === 'turn/steer') {
      if (request.params.threadId !== steeringThread || request.params.expectedTurnId !== 'turn-1') {
        console.log(JSON.stringify({ id: request.id, error: { code: -32602, message: 'Unexpected turn' } }));
        continue;
      }
      console.log(JSON.stringify({ id: request.id, result: { turnId: 'turn-1' } }));
      console.log(JSON.stringify({ method: 'item/completed', params: { threadId: steeringThread, item: { id: 'steer-text', type: 'agentMessage', text: request.params.input[0].text } } }));
      console.log(JSON.stringify({ method: 'turn/completed', params: { threadId: steeringThread, turn: { status: 'completed' } } }));
    }
  }
  process.exit(0);
}
const prompt = readFileSync(0, 'utf8');
writeFileSync('fake-last-arguments.json', JSON.stringify(args));
const index = args.indexOf('resume');
const id = index >= 0 ? args[index + 1] : '87db344a-98f3-42c8-bba8-c7d9f3dcff11';
console.log(JSON.stringify({ type: 'thread.started', thread_id: prompt.includes('CHANGE_SESSION') ? '00000000-0000-4000-8000-000000000001' : id }));
if (prompt.includes('CANCEL_TEST')) {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { windowsHide: true, stdio: 'ignore' });
  writeFileSync('fake-child.pid', String(child.pid));
  setInterval(() => {}, 1000);
} else {
  await new Promise(resolve => setTimeout(resolve, 100));
  const item = { type: 'item.completed', item: { id: 'a', type: 'agent_message', text: 'В таблице: Кофе — 42.\n\n**Готово.**' } };
  console.log(JSON.stringify(item)); console.log(JSON.stringify(item));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 25, output_tokens: 15 } }));
}
