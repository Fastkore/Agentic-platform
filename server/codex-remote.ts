import { request as httpRequest, type IncomingMessage } from 'node:http';
import { createInterface } from 'node:readline';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { CliInfo, CodexLimits, ModelCatalog } from '../shared/types.js';
import { ExecutionAccountStopped } from './codex.js';
import type { CodexEvent, CodexRequest, CodexResult, CodexRunner, RegisterSteering, SteerResult } from './codex.js';
import { randomUUID } from 'node:crypto';
import type { CodexToolDefinition, CodexToolResult } from './codex-tools.js';
import { recoveryWaitNotification } from './run-recovery.js';
import { BridgeError } from './store.js';
import type { ExecutionAccounts, ExecutionProvider, GigaChatScope } from '../shared/execution-accounts.js';

export type WorkerRun = Pick<CodexRequest, 'allowRunRecovery' | 'allowCodeExecution' | 'expectedAccountId' | 'prompt' | 'imageUrls' | 'imageQuestion' | 'developerInstructions' | 'sessionId' | 'sessionSlot' | 'ephemeral' | 'consultation' | 'consultationKey' | 'model' | 'reasoningEffort' | 'workDirectoryId' | 'executionConcurrency'> & { toolDefinitions?: CodexToolDefinition[]; steeringKey?: string };
export type WorkerSteer = { key: string; text: string };
export type WorkerToolResult = CodexToolResult & { id: string };
export type WorkerMessage = { accountStopped: true } | { event: CodexEvent } | { result: CodexResult } | { error: string; statusCode?: 503 }
  | { toolCall: { id: string; name: string; args: unknown } };

export class RemoteCodexRunner implements CodexRunner {
  readonly isolated = true;
  private readonly consultationContext = new AsyncLocalStorage<string>();
  constructor(private readonly socketPath: string) {}

  private request(path: string, body?: WorkerRun | WorkerToolResult | { id: string; waiting: boolean } | WorkerSteer | { name: string; provider?: ExecutionProvider } | { code: string } | { key: string; scope?: GigaChatScope } | { query: string } | { proxyUrl: string } | Record<string, never>, signal?: AbortSignal): Promise<IncomingMessage> {
    const timeout = AbortSignal.timeout(body ? 16 * 60_000 : 35_000);
    return new Promise((resolve, reject) => {
      const payload = body && JSON.stringify(body);
      const req = httpRequest({
        socketPath: this.socketPath, path, method: body ? 'POST' : 'GET',
        headers: payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : undefined,
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      }, res => {
        if (res.statusCode === 200) resolve(res);
        else if (path === '/proxy' || path.startsWith('/accounts/')) {
          let text = '';
          res.setEncoding('utf8').on('data', chunk => { text = (text + chunk).slice(0, 4000); });
          res.on('error', () => reject(new BridgeError('Не удалось связаться с исполнителем модели.', 503)));
          res.on('end', () => {
            let message = path === '/proxy' ? 'Не удалось сохранить прокси.' : 'Исполнитель отклонил изменение аккаунта.';
            try { const body = JSON.parse(text); if (typeof body.error === 'string') message = body.error; } catch { /* Use the default message. */ }
            reject(new BridgeError(message, res.statusCode ?? 502));
          });
        } else {
          res.resume();
          reject(new BridgeError('Исполнитель Codex отклонил запрос.', res.statusCode === 409 ? 409 : 502));
        }
      });
      req.on('error', () => reject(new BridgeError('Не удалось связаться с исполнителем Codex.', 503)));
      req.end(payload);
    });
  }
  private async read<T>(path: string, signal?: AbortSignal): Promise<T> {
    const res = await this.request(path, undefined, signal);
    let text = '';
    res.setEncoding('utf8');
    for await (const chunk of res) {
      text += chunk;
      if (text.length > 2_000_000) throw new BridgeError('Ответ исполнителя слишком большой.', 502);
    }
    return JSON.parse(text) as T;
  }
  inspect(_path: string, signal?: AbortSignal, model?: string) { return this.read<CliInfo>('/inspect' + (model ? '?model=' + encodeURIComponent(model) : ''), signal); }
  listModels() { return this.read<ModelCatalog>('/models'); }
  async readLimits(_path?: string, model?: string) { return (await this.read<{ limits: CodexLimits | null }>('/limits' + (model ? '?model=' + encodeURIComponent(model) : ''))).limits; }
  accounts() { return this.read<ExecutionAccounts>('/accounts'); }
  async setProxy(proxyUrl: string) {
    const response = await this.request('/proxy', { proxyUrl });
    for await (const _chunk of response) { /* Drain the worker acknowledgement. */ }
    return { ok: true };
  }
  async searchInternet(query: string, signal: AbortSignal): Promise<CodexToolResult> {
    const response = await this.request('/internet/search', { query }, signal);
    let body = '';
    for await (const chunk of response) { body += chunk; if (body.length > 1_000_000) throw new BridgeError('Ответ поиска слишком большой.', 502); }
    return JSON.parse(body);
  }
  async accountAction(action: 'create' | 'login' | 'activate' | 'deactivate' | 'code' | 'key' | 'remove', id?: string, name?: string, provider?: ExecutionProvider, scope?: GigaChatScope) {
    const response = await this.request(action === 'create' ? '/accounts' : '/accounts/' + encodeURIComponent(id!) + '/' + action,
      action === 'create' ? { name: name!, provider } : action === 'code' ? { code: name! } : action === 'key' ? { key: name!, scope } : {});
    let body = '';
    for await (const chunk of response) body += chunk;
    return JSON.parse(body);
  }
  async run(r: CodexRequest, onEvent: (event: CodexEvent) => Promise<void>, signal: AbortSignal, registerSteering?: RegisterSteering) {
    const { prompt, imageUrls, imageQuestion, developerInstructions, sessionId, sessionSlot, ephemeral, consultation, model, reasoningEffort, workDirectoryId, executionConcurrency, tools } = r;
    const steeringKey = registerSteering && !consultation ? randomUUID() : undefined;
    const res = await this.request('/run', { allowRunRecovery: r.allowRunRecovery, allowCodeExecution: r.allowCodeExecution, expectedAccountId: r.expectedAccountId, prompt, imageUrls, imageQuestion, developerInstructions, sessionId, sessionSlot, ephemeral, consultation, steeringKey,
      consultationKey: consultation ? this.consultationContext.getStore() : undefined, model, reasoningEffort, workDirectoryId, executionConcurrency, toolDefinitions: tools?.definitions }, signal);
    const disconnected = new AbortController();
    const toolSignal = AbortSignal.any([signal, disconnected.signal]);
    res.once('end', () => disconnected.abort());
    res.once('close', () => disconnected.abort());
    const stream = createInterface({ input: res, crlfDelay: Infinity });
    try {
      for await (const line of stream) {
        signal.throwIfAborted();
        if (line.length > 4_000_000) throw new BridgeError('Событие исполнителя слишком большое.', 502);
        const message = JSON.parse(line) as WorkerMessage;
        if ('accountStopped' in message) throw new ExecutionAccountStopped();
        if ('event' in message) {
          if (message.event.kind === 'steer-ready' && steeringKey) {
            registerSteering?.(async text => {
              try {
                const response = await this.request('/steer', { key: steeringKey, text }, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
                let body = '';
                for await (const chunk of response) body += chunk;
                const result: SteerResult = JSON.parse(body).result;
                return result === 'accepted' || result === 'rejected' ? result : 'unknown';
              } catch { return 'unknown'; }
            });
          } else if (message.event.kind === 'steer-closed') registerSteering?.(undefined);
          else await onEvent(message.event);
        }
        else if ('toolCall' in message) {
          const { id, name, args } = message.toolCall;
          let result = { success: false, text: 'Инструмент недоступен.' };
          if (tools) {
            const call = () => this.consultationContext.run(id, () => tools.call(name, args, toolSignal));
            const notify = async (waiting: boolean) => { (await this.request('/tool-wait', { id, waiting }, toolSignal)).resume(); };
            try { result = await (r.allowRunRecovery ? recoveryWaitNotification.run(notify, call) : call()); }
            catch { /* Reply without disclosing the backend exception. */ }
          }
          signal.throwIfAborted();
          if (disconnected.signal.aborted) continue;
          const reply = await this.request('/tool-result', { id, ...result }, signal);
          reply.resume();
        }
        else if ('result' in message) return message.result;
        else if ('error' in message) throw new BridgeError(message.error, message.statusCode === 503 ? 503 : 502);
      }
      throw new BridgeError('Связь с исполнителем Codex прервалась.', 502);
    } finally {
      registerSteering?.(undefined);
      stream.close();
      res.destroy();
    }
  }
}
