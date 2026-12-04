import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';
import { BridgeError, redact } from './store.js';
import type { CliInfo, CodexLimits, LimitWindow, ModelCatalog, ModelOption, RunToolContext, Usage } from '../shared/types.js';
import type { CodexTools, CodexToolResult } from './codex-tools.js';
import { describeToolContext } from './tool-context.js';
import { TurnUsage } from './turn-usage.js';
import { quotaSnapshot } from './sol-quota.js';
import { personalInstructionsTool } from '../shared/personal-instructions.js';
import { chatImagesUnsupportedProvider } from './chat-images.js';

import { nativeActivity, toolActivity, type CodeActivity } from './code-activity.js';

export interface CodexEvent { codeActivity?: CodeActivity; kind: 'code' | 'session' | 'message' | 'message-delta' | 'message-replace' | 'tool' | 'tool-end' | 'progress' | 'usage' | 'steer-ready' | 'steer-closed'; text?: string; toolCallId?: string; toolContext?: RunToolContext; usage?: Usage }
export type SteerResult = 'accepted' | 'rejected' | 'unknown';
export type SteerTurn = (text: string) => Promise<SteerResult>;
export type RegisterSteering = (steer: SteerTurn | undefined) => void;
export class ExecutionAccountStopped extends Error {
  constructor() { super('Задание остановлено администратором при отключении аккаунта исполнителя.'); }
}
const capacityError = () => new BridgeError('Выбранная модель сейчас перегружена. Повторите запрос позже или выберите другую модель.', 503);
function reportsCapacity(error: { codexErrorInfo?: unknown; message?: string } | undefined) {
  return error?.codexErrorInfo === 'serverOverloaded' || /selected model is at capacity/i.test(error?.message ?? '');
}

// Some CLI versions only emit the retry warning on stderr before sleeping for the
// provider's full retry-after. The API notification can arrive after this backoff.
function watchCapacityRetry(child: ChildProcess) {
  let overloaded = false, partial = '';
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    if (overloaded) return;
    const lines = (partial + chunk).split('\n');
    partial = lines.pop()!.slice(-8192);
    for (const line of lines) {
      const clean = stripVTControlCharacters(line);
      if (!/\bWARN\b/.test(clean) || !/\bcodex_core::responses_retry:/.test(clean) ||
          !/stream disconnected - retrying sampling request.*sampling_error=Selected model is at capacity\b/i.test(clean)) continue;
      overloaded = true;
      void killTree(child);
      break;
    }
  });
  return () => overloaded;
}
export interface CodexRequest { allowRunRecovery?: boolean; allowCodeExecution?: boolean; textOnly?: boolean; expectedAccountId?: string; executionConcurrency?: number; cliPath: string; workspace: string; prompt: string; imageUrls?: string[]; imageQuestion?: string; developerInstructions?: string; tools?: CodexTools; sessionId?: string; sessionSlot?: string; allowWrite: boolean; workDirectoryId?: string; ephemeral?: boolean; consultation?: boolean; consultationKey?: string; model?: string; reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' }
export interface CodexResult { sessionId?: string; response: string; usage?: Usage }
export interface CodexRunner { readonly isolated?: boolean; inspect(cliPath: string, signal?: AbortSignal, model?: string): Promise<CliInfo>; listModels?(cliPath: string): Promise<ModelCatalog>; readLimits?(cliPath: string, model?: string): Promise<CodexLimits | null>; run(request: CodexRequest, onEvent: (event: CodexEvent) => Promise<void>, signal: AbortSignal, registerSteering?: RegisterSteering): Promise<CodexResult> }
type RateWindow = { usedPercent?: number; windowDurationMins?: number | null; resetsAt?: number | null };
type RateBucket = { limitId?: string | null; limitName?: string | null; primary?: RateWindow | null; secondary?: RateWindow | null };
type RateResponse = {
  accountId?: string | null;
  rateLimits?: RateBucket;
  rateLimitsByLimitId?: Record<string, RateBucket> | null;
  rateLimitResetCredits?: { availableCount?: number } | null;
};

function rateWindow(window?: RateWindow | null): LimitWindow[] {
  if (typeof window?.usedPercent !== 'number' || !Number.isFinite(window.usedPercent)) return [];
  return [{
    usedPercent: Math.max(0, Math.min(100, window.usedPercent)),
    windowDurationMins: window.windowDurationMins ?? null,
    resetsAt: window.resetsAt ?? null,
  }];
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function workerJobConfig(workspace: string) {
  return ['-c', 'default_permissions="bridge-job"', '-c',
    `permissions.bridge-job.filesystem={":root"="deny", ${JSON.stringify(workspace)}="write", "/opt/bridge-office"="read", "/etc/fonts"="read", "/etc/libreoffice"="read", "/var/cache/fontconfig"="read"}`];
}

// Disable native execution both when launching the CLI and when starting or resuming an App Server thread.
const disabledCodeFeatures = { shell_tool: false, unified_exec: false, code_mode: false, code_mode_only: false, code_mode_host: false, hooks: false };
const disabledCodeConfig = Object.keys(disabledCodeFeatures).flatMap(name => ['-c', 'features.' + name + '=false']);
const directToolNamespace = 'platform';

function workerWriteConfig(workspace: string, allowCodeExecution = true) {
  return [...workerJobConfig(workspace), '-c', 'features.shell_tool=' + allowCodeExecution, '-c',
    `shell_environment_policy.set={TMPDIR=${JSON.stringify(workspace)}, XDG_CACHE_HOME=${JSON.stringify(path.join(workspace, '.cache'))}, MPLBACKEND="Agg"}`];
}

export function buildArguments(r: CodexRequest, mode: 'local' | 'worker' = 'local', provider = 'openai') {
  // Non-OpenAI providers read their credentials from the platform-written config.toml in
  // CODEX_HOME, so user config skipping stays limited to the default OpenAI provider.
  const sandbox = mode === 'worker'
    ? [...(provider === 'openai' ? ['--ignore-user-config'] : []), '--ignore-rules', ...(r.allowWrite ? workerWriteConfig(r.workspace, r.allowCodeExecution) : [])]
    : ['--sandbox', r.allowWrite ? 'workspace-write' : 'read-only'];
  const args = ['-a', 'never', '-c', `model_provider="${provider}"`, 'exec', ...sandbox, '--cd', path.resolve(r.workspace), '--skip-git-repo-check', '--json', '--color', 'never'];
  if (mode === 'local' && (r.textOnly || r.allowCodeExecution === false)) args.push('--ignore-user-config', '--ignore-rules',
    '-c', 'features.shell_tool=false', '-c', 'features.apps=false', '-c', 'features.plugins=false',
    '-c', 'features.multi_agent=false', '-c', 'web_search="disabled"');
  if (r.allowCodeExecution === false) args.push(...disabledCodeConfig);
  if (r.developerInstructions) {
    const instructions = r.developerInstructions.replace(/[\ud800-\udfff]/gu, '\ufffd');
    const setting = 'developer_instructions=' + JSON.stringify(instructions).replace(/\x7f/g, '\\u007f');
    const tooLong = process.platform === 'win32'
      ? setting.length + (setting.match(/[\\"]/g)?.length ?? 0) > 30_000
      : Buffer.byteLength(setting) > 120_000;
    if (tooLong) throw new BridgeError('Общие инструкции и правила роли вместе слишком длинные для запуска Codex.');
    args.push('-c', setting);
  }
  if (r.model) { if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(r.model)) throw new BridgeError('Некорректный идентификатор модели.'); args.push('--model', r.model); }
  if (r.reasoningEffort) { if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(r.reasoningEffort)) throw new BridgeError('Некорректный уровень рассуждения.'); args.push('-c', `model_reasoning_effort="${r.reasoningEffort}"`); }
  if (r.ephemeral) args.push('--ephemeral');
  if (r.sessionId) { if (!uuid.test(r.sessionId)) throw new BridgeError('Некорректный ID сессии Codex.'); args.push('resume', r.sessionId); }
  return [...args, '-'];
}
export function authentication(text: string, code: number | null): CliInfo['authentication'] {
  if (code !== 0) return /not (logged|signed)/i.test(text) ? 'signed-out' : 'unknown';
  if (/API[ _-]?key/i.test(text)) return 'api-key';
  return /ChatGPT/i.test(text) ? 'chatgpt' : 'unknown';
}
export async function discoverCli(): Promise<string> {
  const executable = process.platform === 'win32' ? 'codex.exe' : 'codex';
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) { if (!dir.trim()) continue; const exe = path.join(dir.replaceAll('"', ''), executable); if (existsSync(exe)) return exe; }
  if (process.platform !== 'win32') return '';
  const roots = [path.join(process.env.LOCALAPPDATA ?? '', 'OpenAI', 'Codex', 'bin'), path.join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@openai')];
  const found: { file: string; date: number }[] = [];
  async function walk(root: string, depth: number) {
    if (depth > 8) return;
    for (const item of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (item.isSymbolicLink()) continue;
      const file = path.join(root, item.name);
      if (item.isDirectory()) await walk(file, depth + 1);
      else if (item.name.toLowerCase() === 'codex.exe') found.push({ file, date: (await stat(file)).mtimeMs });
    }
  }
  for (const root of roots) await walk(root, 0);
  return found.sort((a, b) => b.date - a.date)[0]?.file ?? '';
}
export async function killTree(child: ChildProcess) {
  if (!child.pid) return;
  if (process.platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    return;
  }
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') await new Promise<void>(resolve => {
    const killer = spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
    killer.once('error', () => { child.kill(); resolve(); }); killer.once('close', () => resolve());
  });
}
export class CodexClient implements CodexRunner {
  private static readonly versionCache = new Map<string, string>();
  // Prefix is injected by process integration tests only. No HTTP route can change it.
  constructor(private readonly testPrefix: string[] = [], private readonly mode: 'local' | 'worker' = 'local', private readonly codexHome?: string,
    private readonly provider = 'openai', private readonly acceptsImages = provider === 'openai') {}
  private start(exe: string, args: string[], cwd?: string) {
    if (!existsSync(exe) || (process.platform === 'win32' && path.extname(exe).toLowerCase() !== '.exe')) throw new BridgeError('Укажите существующий исполняемый файл Codex CLI.');
    const env = this.mode === 'worker' ? {
      PATH: process.env.PATH, HOME: process.env.HOME, CODEX_HOME: this.codexHome ?? process.env.CODEX_HOME, LANG: process.env.LANG,
      HTTPS_PROXY: process.env.HTTPS_PROXY, RUST_LOG: 'warn,codex_core::responses_retry=warn',
    } : process.env;
    return spawn(exe, [...this.testPrefix, ...args], { cwd, env, detached: process.platform !== 'win32', windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
  }
  private async capture(exe: string, args: string[], signal?: AbortSignal) {
    signal?.throwIfAborted();
    const child = this.start(exe, args); let text = '';
    const result = new Promise<{ code: number | null; text: string }>((resolve, reject) => {
      child.on('error', reject); child.on('close', code => resolve({ code, text: redact(text) }));
    });
    const timer = setTimeout(() => { void killTree(child); }, 20_000);
    const abort = () => { void killTree(child); }; signal?.addEventListener('abort', abort, { once: true });
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { text = (text + chunk.toString('utf8')).slice(-16_000); });
    child.stderr.on('data', chunk => { text = (text + chunk.toString('utf8')).slice(-16_000); }); child.stdin.end();
    try { const captured = await result; signal?.throwIfAborted(); return captured; } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
  }
  async inspect(cliPath: string, signal?: AbortSignal): Promise<CliInfo> {
    let versionText: string | undefined;
    let versionKey: string | undefined;
    if (!this.testPrefix.length && existsSync(cliPath)) {
      const info = await stat(cliPath).catch(() => undefined);
      if (info?.isFile()) {
        versionKey = `${cliPath}:${info.size}:${info.mtimeMs}`;
        versionText = CodexClient.versionCache.get(versionKey);
      }
    }
    if (versionText === undefined) {
      const version = await this.capture(cliPath, ['--version'], signal);
      if (version.code !== 0) throw new BridgeError('Не удалось проверить версию Codex CLI.');
      versionText = version.text.trim();
      if (versionKey) {
        if (CodexClient.versionCache.size >= 32) CodexClient.versionCache.clear();
        CodexClient.versionCache.set(versionKey, versionText);
      }
    }
    const status = await this.capture(cliPath, ['login', 'status'], signal);
    return { path: cliPath, version: versionText, authentication: authentication(status.text, status.code), status: status.text.trim() };
  }
  private appServer(cliPath: string, experimental = false, timeout = 25_000, config: string[] = []) {
    const child = this.start(cliPath, ['-c', `model_provider="${this.provider}"`, ...config, 'app-server', '--listen', 'stdio://']);
    let timedOut = false;
    const closed = new Promise<void>((resolve, reject) => { child.once('error', reject); child.once('close', () => resolve()); });
    void closed.catch(() => {});
    const atCapacity = experimental ? watchCapacityRetry(child) : () => false;
    if (!experimental) child.stderr.resume();
    child.stdin.on('error', () => {});
    const send = (message: unknown) => child.stdin.write(JSON.stringify(message) + '\n');
    const timer = setTimeout(() => { timedOut = true; void killTree(child); }, timeout);
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'codex_chat_bridge', version: '0.5.0' }, capabilities: { experimentalApi: experimental } } });
    return {
      lines: createInterface({ input: child.stdout, crlfDelay: Infinity }),
      send,
      closed,
      timedOut: () => timedOut,
      atCapacity,
      close: async () => { clearTimeout(timer); child.stdin.end(); await killTree(child); },
    };
  }
  async listModels(cliPath: string): Promise<ModelCatalog> {
    // Metadata only. Inference still uses codex exec; no OAuth tokens or API keys are read.
    const server = this.appServer(cliPath);
    const models = new Map<string, ModelOption>();
    let page = 0, finished = false;
    const { send } = server;
    const requestPage = (cursor?: string) => { page++; send({ id: 100 + page, method: 'model/list', params: { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) } }); };
    try {
      for await (const line of server.lines) {
        if (line.length > 4_000_000) throw new BridgeError('Слишком большой каталог моделей Codex.', 502);
        let message: any; try { message = JSON.parse(line); } catch { continue; }
        if (message.id !== 1 && message.id !== 100 + page) continue;
        if (message.error) throw new BridgeError('Codex не вернул каталог моделей: ' + redact(String(message.error.message ?? 'ошибка протокола')), 502);
        if (message.id === 1) { send({ method: 'initialized' }); requestPage(); continue; }
        if (!Array.isArray(message.result?.data)) throw new BridgeError('Неизвестный формат каталога Codex.', 502);
        for (const model of message.result.data) {
          const id = model.model ?? model.id;
          if (model.hidden || typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(id)) continue;
          models.set(id, { id, name: String(model.displayName || id), description: String(model.description ?? ''), isDefault: model.isDefault === true });
        }
        if (message.result.nextCursor) {
          if (page >= 10) throw new BridgeError('Каталог моделей превышает ограничение.', 502);
          requestPage(message.result.nextCursor);
        } else { finished = true; break; }
      }
      if (!finished || !models.size) { await server.closed; throw new BridgeError(server.timedOut() ? 'Codex не ответил на запрос списка моделей за 25 секунд.' : 'Каталог моделей Codex недоступен. Проверьте подключение.', 502); }
      return { models: [...models.values()], fetchedAt: new Date().toISOString(), source: 'codex' };
    } finally { await server.close(); }
  }
  private async readLimitResponse(cliPath: string, timeout?: number): Promise<RateResponse | null> {
    const server = this.appServer(cliPath, false, timeout);
    try {
      for await (const line of server.lines) {
        if (line.length > 4_000_000) return null;
        let message: { id?: number; error?: unknown; result?: RateResponse };
        try { message = JSON.parse(line); } catch { continue; }
        if (message.id !== 1 && message.id !== 2) continue;
        if (message.error) return null;
        if (message.id === 1) {
          server.send({ method: 'initialized' });
          server.send({ id: 2, method: 'account/rateLimits/read' });
          continue;
        }
        return message.result ?? null;
      }
      await server.closed;
      return null;
    } finally { await server.close(); }
  }
  async readQuota(cliPath: string) {
    const result = await this.readLimitResponse(cliPath, 4_000);
    return quotaSnapshot(result?.accountId, result?.rateLimitsByLimitId?.codex ?? result?.rateLimits);
  }
  async readLimits(cliPath: string): Promise<CodexLimits | null> {
    const result = await this.readLimitResponse(cliPath);
    if (!result) return null;
    const sources = Object.entries(result.rateLimitsByLimitId ?? {});
    if (!sources.length && result.rateLimits) sources.push(['codex', result.rateLimits]);
    const buckets = sources.flatMap(([id, bucket]) => {
      const windows = [...rateWindow(bucket?.primary), ...rateWindow(bucket?.secondary)];
      return windows.length ? [{ name: bucket?.limitName || (id === 'codex' ? 'Codex' : id), windows }] : [];
    });
    const resetsAvailable = result.rateLimitResetCredits?.availableCount ?? null;
    return buckets.length || resetsAvailable !== null ? { buckets, resetsAvailable } : null;
  }
  async run(request: CodexRequest, onEvent: (event: CodexEvent) => Promise<void>, signal: AbortSignal, registerSteering?: RegisterSteering) {
    signal.throwIfAborted();
    if (request.imageUrls?.length && !this.acceptsImages) throw new BridgeError(chatImagesUnsupportedProvider, 422);
    if (request.imageUrls?.length || request.tools || request.consultation || registerSteering && this.mode === 'worker') {
      if (this.mode !== 'worker' && request.tools?.definitions.some(tool => !['consult_specialist', personalInstructionsTool, 'fastkore_history_search'].includes(tool.name))) throw new BridgeError('Эти инструменты доступны только в изолированном исполнителе.', 403);
      return this.runWithTools(request, request.tools, onEvent, signal, registerSteering);
    }
    const child = this.start(request.cliPath, buildArguments(request, this.mode, this.provider), request.workspace);
    const atCapacity = watchCapacityRetry(child);
    let stderr = '', response = '', sessionId = request.sessionId, usage: Usage | undefined, completed = false, failed = false, error = '';
    const seen = new Set<string>();
    const closed = new Promise<number | null>((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    // Attach a rejection handler before processing stdout to avoid unhandled spawn errors.
    void closed.catch(() => {});
    child.stderr.setEncoding('utf8'); child.stderr.on('data', chunk => { stderr = (stderr + redact(chunk)).slice(-6000); });
    const abort = () => { void killTree(child); }; signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 15 * 60_000);
    child.stdin.on('error', () => {}); child.stdin.end(request.prompt, 'utf8');
    try {
      for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
        signal.throwIfAborted();
        if (line.length > 2_000_000) throw new BridgeError('Слишком большое событие Codex.');
        let ev: any; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === 'thread.started' && typeof ev.thread_id === 'string' && uuid.test(ev.thread_id)) {
          if (sessionId && sessionId !== ev.thread_id) throw new BridgeError('Codex вернул другую сессию. Исходный ID сохранён.');
          sessionId = ev.thread_id; await onEvent({ kind: 'session', text: sessionId });
        } else if (ev.type === 'item.completed' && ev.item?.type === 'agent_message' && typeof ev.item.text === 'string') {
          if (ev.item.id && seen.has(ev.item.id)) continue;
          if (ev.item.id) seen.add(ev.item.id);
          response += (response ? '\n\n' : '') + ev.item.text; await onEvent({ kind: 'message', text: ev.item.text });
        } else if (ev.type === 'item.completed') {
          const codeActivity = nativeActivity(ev.item);
          if (codeActivity) await onEvent({kind:'code', codeActivity});
        } else if (ev.type === 'turn.completed') {
          completed = true;
          if (ev.usage) { usage = { inputTokens: Number(ev.usage.input_tokens) || 0, cachedInputTokens: Number(ev.usage.cached_input_tokens) || 0, outputTokens: Number(ev.usage.output_tokens) || 0 }; await onEvent({ kind: 'usage', usage }); }
        } else if (ev.type === 'turn.failed' || ev.type === 'error') {
          if (reportsCapacity(ev.error ?? ev)) throw capacityError();
          if (ev.type === 'turn.failed') failed = true;
          error = redact(ev.error?.message ?? ev.message ?? 'Ошибка Codex');
        } else if (['turn.started', 'item.started', 'item.updated'].includes(ev.type)) {
          await onEvent({ kind: 'progress', text: ev.item?.type === 'command_execution' ? 'Codex работает с файлами…' : 'Codex выполняет задание…' });
        }
      }
      const code = await closed; signal.throwIfAborted();
      if (atCapacity()) throw capacityError();
      if (code !== 0 || failed || !completed) throw new BridgeError(error || stderr || 'Codex завершился без готового ответа.', 502);
      if (!sessionId && !request.ephemeral) throw new BridgeError('Codex не вернул ID сессии.', 502);
      return { sessionId, response, usage };
    } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); await killTree(child); }
  }

  private async runWithTools(request: CodexRequest, tools: CodexTools | undefined, onEvent: (event: CodexEvent) => Promise<void>, signal: AbortSignal, registerSteering?: RegisterSteering) {
    const writableWorker = this.mode === 'worker' && request.allowWrite;
    const config = writableWorker ? workerWriteConfig(request.workspace, request.allowCodeExecution) : [];
    const longWait = this.provider === 'openai' && request.model === 'gpt-6.2-sol' && request.allowCodeExecution !== false;
    if (longWait) config.push('-c', 'features.code_mode.default_exec_yield_time_ms=60000');
    const developerInstructions = longWait ? [request.developerInstructions,
      'Для обычных вызовов exec и wait задавай yield_time_ms 60000. Жди результата в исполнителе, избегай секундных опросов. Короткое ожидание допустимо для интерактивных задач или если требуется промежуточный результат.',
      tools?.definitions.some(tool => tool.name === 'fastkore_cli_execute') &&
        'Для итогов предпочитай data aggregate, если он поддерживает нужные условия и область выборки. Когда нужны итоги по страницам Fastkore и готовый агрегат недоступен, считай в exec. Разбирай ответ tools.fastkore_cli_execute как typeof r==="string"?JSON.parse(r):r. Сверь свойства по typeGuid и guid в propertyDefinitions. Сохрани первую страницу, при необходимости покажи только определения и структуру одной строки. Обходи курсоры в цикле с прежними условиями. Храни промежуточный итог и курсор в store. Останавливайся при ошибке, повторе курсора или лимите. Пропуск поля учитывай отдельно от false и нуля. Выводи только итоги, число уникальных строк и страниц, readScope, признаки полноты и ошибки. При неполном чтении явно оговори границы вывода. Если запрошена детализация, сохрани и выдай также нужные строки.'
    ].filter(Boolean).join('\n') : request.developerInstructions;
    if (request.allowCodeExecution === false) config.push(...disabledCodeConfig);
    // A model can select code-mode-only even when the code host is disabled.
    const directTools = this.provider === 'openai' && request.allowCodeExecution === false && !!tools?.definitions.length;
    if (directTools) config.push('-c', 'features.code_mode.direct_only_tool_namespaces=["' + directToolNamespace + '"]');
    const codeFeatures = request.allowCodeExecution === false ? {
      ...disabledCodeFeatures,
      code_mode: directTools ? { enabled: false, direct_only_tool_namespaces: [directToolNamespace] } : false,
    } : {};
    const dynamicTools = directTools
      ? [{ type: 'namespace', name: directToolNamespace, description: 'Штатные инструменты Agentic Platform', tools: tools!.definitions }]
      : tools?.definitions;
    const server = this.appServer(request.cliPath, true, 15 * 60_000, config);
    const abort = () => { void server.close(); };
    signal.addEventListener('abort', abort, { once: true });
    let sessionId = request.sessionId, turnId: string | undefined, response = '', usage: Usage | undefined;
    let toolCalls = 0;
    const turnUsage = new TurnUsage(!!request.sessionId);
    const seenCalls = new Set<string>(), seenMessages = new Set<string>();
    const publicMessages = new Map<string, { text: string; streamed: boolean }>();
    let steerId = 100;
    let pendingSteer: { id: number; finish: (result: SteerResult) => void } | undefined;
    const eventLimit = 4_000_000;
    // App Server can echo multimodal inputs in user-message and turn notifications.
    let echoedInputLimit = eventLimit + (request.imageUrls ?? []).reduce((length, url) => length + url.length, 0);
    // A tool call can block the event iterator while the app server acknowledges steering.
    server.lines.on('line', line => {
      if (!pendingSteer || line.length > eventLimit) return;
      try {
        const message = JSON.parse(line);
        if (message.id === pendingSteer.id) pendingSteer.finish(message.error ? 'rejected' : message.result?.turnId === turnId ? 'accepted' : 'unknown');
      } catch { /* The event iterator handles the normal stream. */ }
    });
    const steer: SteerTurn = async text => {
      if (!sessionId || !turnId || signal.aborted || pendingSteer) return 'rejected';
      const id = ++steerId;
      return new Promise(resolve => {
        const finish = (result: SteerResult) => { clearTimeout(timeout); pendingSteer = undefined; resolve(result); };
        const timeout = setTimeout(() => finish('unknown'), 12_000).unref();
        pendingSteer = { id, finish };
        server.send({ id, method: 'turn/steer', params: { threadId: sessionId, expectedTurnId: turnId,
          input: [{ type: 'text', text, text_elements: [] }] } });
      });
    };
    try {
      for await (const line of server.lines) {
        signal.throwIfAborted();
        if (line.length > echoedInputLimit) throw new BridgeError('Слишком большое событие Codex.', 502);
        let message: any; try { message = JSON.parse(line); } catch { continue; }
        if (line.length > eventLimit && ['userMessage', 'dynamicToolCall'].includes(message.params?.item?.type)) continue;
        if (line.length > eventLimit && message.id !== 3 && message.method !== 'turn/started' && message.method !== 'turn/completed') {
          throw new BridgeError('Слишком большое событие Codex.', 502);
        }
        if (message.method && message.id !== undefined) {
          if (message.method !== 'item/tool/call') {
            server.send({ id: message.id, error: { code: -32601, message: 'Запрос исполнителя не разрешён.' } });
            continue;
          }
          const { threadId, turnId: toolTurn, callId, tool, arguments: args } = message.params ?? {};
          let result: CodexToolResult = { success: false, text: 'Вызов инструмента недоступен.' };
          if (sessionId && threadId === sessionId && (!turnId || toolTurn === turnId) && typeof callId === 'string'
            && !seenCalls.has(callId) && typeof tool === 'string' && ++toolCalls <= 64) {
            seenCalls.add(callId);
            await onEvent({ kind: 'tool', text: tool, toolCallId: callId, toolContext: describeToolContext(tool, args) });
            await onEvent({ kind: 'progress', text: tool === 'consult_specialist' ? 'Codex обращается к агенту…' : tool === 'knowledge' ? 'Codex читает базу знаний…' : tool.startsWith('library_') ? 'Codex ищет в библиотеке проекта…' :
              tool.startsWith('freecad_') ? 'FreeCAD строит сборку…' : tool === 'workspace_office' ? 'Исполнитель работает с документами…' : tool === personalInstructionsTool ? 'Codex работает с личными инструкциями…' : 'Codex обращается к Fastkore…' });
            try { if (tools) result = await tools.call(tool, args, signal); } catch { /* Never forward an upstream exception to the model. */ }
            await onEvent({ kind: 'tool-end', toolCallId: callId, codeActivity: toolActivity(tool,args,result.success,request.allowCodeExecution) });
          }
          signal.throwIfAborted();
          if (result.imageUrl) echoedInputLimit += result.imageUrl.length;
          server.send({ id: message.id, result: { success: result.success, contentItems: [
            { type: 'inputText', text: result.text },
            ...(result.imageUrl ? [{ type: 'inputImage', imageUrl: result.imageUrl }] : []),
          ] } });
          continue;
        }
        if (typeof message.id === 'number' && message.id > 100) continue;
        if (message.id === 2 && request.sessionId && /no rollout found for thread id|thread (?:with id .* )?not found/i.test(String(message.error?.message))) {
          // thread/resume failed before turn/start. No user request or ERP operation has run.
          throw new BridgeError(missingNativeSession,503);
        }
        if (message.id !== undefined && message.error) throw new BridgeError('Codex отклонил запуск через App Server.', 502);
        if (message.id === 1) {
          server.send({ method: 'initialized' });
          const local = this.mode === 'local';
          const params = { cwd: request.workspace, model: request.model, developerInstructions, approvalPolicy: 'never',
            sandbox: local ? (request.allowWrite ? 'workspace-write' : 'read-only') : undefined,
            config: { features: { shell_tool: writableWorker || (local && !request.consultation), shell_snapshot: false, apps: false, plugins: false, multi_agent: false, goals: false, ...codeFeatures }, mcp_servers: {}, web_search: 'disabled' } };
          server.send(request.sessionId
            ? { id: 2, method: 'thread/resume', params: { ...params, threadId: request.sessionId, excludeTurns: true } }
            : { id: 2, method: 'thread/start', params: { ...params, ephemeral: request.ephemeral, dynamicTools } });
        } else if (message.id === 2) {
          const id = message.result?.thread?.id;
          if (typeof id !== 'string' || !uuid.test(id) || sessionId && id !== sessionId) throw new BridgeError('Codex вернул неподходящую сессию.', 502);
          sessionId = id;
          await onEvent({ kind: 'session', text: id });
          const input = [{ type: 'text', text: request.prompt, text_elements: [] },
            ...(request.imageUrls ?? []).map(url => ({ type: 'image', url }))];
          server.send({ id: 3, method: 'turn/start', params: { threadId: id, input, effort: request.reasoningEffort } });
        } else if (message.id === 3 || message.method === 'turn/started') {
          const id = (message.result ?? message.params)?.turn?.id;
          if (typeof id === 'string' && !turnId) { turnId = id; registerSteering?.(steer); }
        } else if (message.method === 'item/agentMessage/delta' && message.params?.threadId === sessionId && typeof message.params?.itemId === 'string' && typeof message.params?.delta === 'string') {
          const { itemId, delta } = message.params;
          if (seenMessages.has(itemId)) continue;
          const item = publicMessages.get(itemId) ?? { text: '', streamed: true };
          const separator = !publicMessages.has(itemId) && publicMessages.size ? '\n\n' : '';
          item.text += delta; publicMessages.set(itemId, item);
          response = [...publicMessages.values()].map(item => item.text).join('\n\n');
          await onEvent({ kind: 'message-delta', text: separator + delta });
        } else if (message.method === 'item/completed' && message.params?.threadId === sessionId) {
          const item = message.params.item;
          const codeActivity = nativeActivity(item);
          if (codeActivity) await onEvent({kind:'code', codeActivity});
          if (item?.type === 'agentMessage' && typeof item.text === 'string' && !seenMessages.has(item.id)) {
            seenMessages.add(item.id);
            const streamed = publicMessages.get(item.id)?.streamed ?? false;
            publicMessages.set(item.id, { text: item.text, streamed });
            response = [...publicMessages.values()].map(item => item.text).join('\n\n');
            await onEvent({ kind: streamed ? 'message-replace' : 'message', text: streamed ? response : item.text });
          }
        } else if (message.method === 'thread/tokenUsage/updated' && message.params?.threadId === sessionId &&
          turnId && (!message.params.turnId || message.params.turnId === turnId)) {
          const current = turnUsage.update(message.params.tokenUsage ?? {});
          if (current) {
            usage = current;
            await onEvent({ kind: 'usage', usage });
          }
        } else if (message.method === 'error' && message.params?.threadId === sessionId &&
          (!turnId || message.params.turnId === turnId) && reportsCapacity(message.params.error)) {
          throw capacityError();
        } else if (message.method === 'turn/completed' && message.params?.threadId === sessionId) {
          registerSteering?.(undefined);
          if (reportsCapacity(message.params.turn?.error)) throw capacityError();
          if (message.params.turn?.status !== 'completed') throw new BridgeError('Codex не завершил запрос через App Server.', 502);
          return { sessionId, response, usage };
        }
      }
      signal.throwIfAborted();
      if (server.atCapacity()) throw capacityError();
      throw new BridgeError('Исполнитель Codex завершился без готового ответа.', 502);
    } finally {
      registerSteering?.(undefined);
      pendingSteer?.finish('unknown');
      signal.removeEventListener('abort', abort);
      await server.close();
    }
  }
}
export const missingNativeSession = 'Сохранённая сессия Codex отсутствует.';
