import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import type { Credential } from '../shared/types.js';
import { BridgeError } from './store.js';

// Track dispatch per invocation, including concurrent MCP and CLI calls.
export const erpInvocation = new AsyncLocalStorage<{ runId: string; sent: boolean }>();
export const recoveryWaitNotification = new AsyncLocalStorage<(waiting: boolean) => Promise<void>>();
export const recoveryTtlMs = 5 * 60_000;

export function markErpDispatch() {
  const invocation = erpInvocation.getStore();
  if (invocation) invocation.sent = true;
}

type WaitingRun = {
  id: string; runId: string; credentialId: string; windowId: string; expires: number;
  challenge?: string; done: Promise<void>; release: () => void; timer: NodeJS.Timeout;
};

// Only live processes can resume. A restart never replays an interrupted tool call.
export class RunRecovery {
  private waiting = new Map<string, WaitingRun>();

  pause(runId: string, credentialId: string, windowId: string, stop: () => void) {
    if (this.waiting.has(runId)) return;
    let release!: () => void;
    const done = new Promise<void>(resolve => { release = resolve; });
    const ttl = recoveryTtlMs;
    const timer = setTimeout(() => { stop(); this.finish(runId); }, ttl);
    timer.unref();
    this.waiting.set(runId, { id: randomBytes(32).toString('base64url'), runId, credentialId, windowId,
      expires: Date.now() + ttl, done, release, timer });
  }

  isWaiting(runId: string) { return this.waiting.has(runId); }

  waitingFor(credentialId: string) {
    return [...this.waiting.values()].some(entry => entry.credentialId === credentialId);
  }

  offer(runId: string, credentialId: string, windowId?: string) {
    const entry = this.waiting.get(runId);
    if (entry && entry.credentialId === credentialId && entry.windowId === windowId && entry.expires > Date.now()) return entry.id;
  }

  bind(id: string, credential: Credential, challenge: string) {
    const entry = [...this.waiting.values()].find(e => e.id === id && e.credentialId === credential.id && e.expires > Date.now());
    if (!entry) throw new BridgeError('Попытка восстановления задания завершена.', 403);
    entry.challenge = challenge;
  }

  match(id: string, credentialId: string, challenge: string) {
    return [...this.waiting.values()].find(e => e.id === id && e.credentialId === credentialId &&
      e.challenge === challenge && e.expires > Date.now())?.runId;
  }

  async wait(runId: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const entry = this.waiting.get(runId);
    if (!entry) return;
    const notify = recoveryWaitNotification.getStore();
    if (notify) await notify(true);
    signal.throwIfAborted();
    let onAbort!: () => void;
    try {
      await Promise.race([entry.done, new Promise<void>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      })]);
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (notify && !signal.aborted) await notify(false);
    }
  }

  finish(runId: string) {
    const entry = this.waiting.get(runId);
    if (!entry) return;
    this.waiting.delete(runId);
    clearTimeout(entry.timer);
    entry.release();
  }
}
