import type { Chat, FastkoreAuthentication } from '../shared/types';

export interface ChatResume {
  projectId: string;
  chatId: string;
  slot: string;
  text: string;
  otherDrafts?: Record<string, string>;
  contextKey?: string;
  linked: boolean;
  settings?: Partial<Pick<Chat, 'model' | 'reasoningEffort'>>;
}

const key = 'fastkore-chat-resume-v1';
const lifetime = 5 * 60_000;
const identity = (auth: FastkoreAuthentication, userId: string) =>
  JSON.stringify([auth.installationId, auth.externalUserId, userId]);

export function saveResume(storage: Storage, auth: FastkoreAuthentication, userId: string, chat: ChatResume) {
  storage.setItem(key, JSON.stringify({ owner: identity(auth, userId), at: Date.now(), chat }));
}

export function forgetResume(storage: Storage) { storage.removeItem(key); }

export function takeResume(storage: Storage, auth: FastkoreAuthentication, userId: string): ChatResume | undefined {
  const raw = storage.getItem(key);
  forgetResume(storage);
  if (!raw || auth.browserSettings) return;
  try {
    const { owner, at, chat } = JSON.parse(raw);
    const age = Date.now() - at;
    if (owner === identity(auth, userId) && age >= 0 && age < lifetime &&
        (chat.otherDrafts === undefined || (chat.otherDrafts && typeof chat.otherDrafts === 'object' &&
          !Array.isArray(chat.otherDrafts) && Object.values(chat.otherDrafts).every(value => typeof value === 'string'))) &&
        [chat.projectId, chat.chatId, chat.slot, chat.text].every(value => typeof value === 'string')) return chat;
  } catch { /* Discard incomplete or obsolete state. */ }
}
