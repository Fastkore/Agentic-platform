import { assistantProjectId, type Chat, type Message } from '../shared/types.js';
import type { ConversationHit, ConversationReference, ConversationTopic } from '../shared/conversation-search.js';
import type { Access, Principal } from './access.js';
import { fastkoreChatSessionMatches } from './fastkore-chat.js';
import { searchTerms } from './conversation-index.js';
import type { FastkoreContext } from '../shared/fastkore-context.js';
import { BridgeError } from './store.js';
import { createHash } from 'node:crypto';
import { requestedHistoryTopic } from './history-request.js';

type Entry = { projectId: string; chat: Chat };
const normalized = (s: string) => s.toLowerCase().replaceAll('ё', 'е');
const published = (m: Message) => m.status === 'complete' && !!m.text.trim();
export function evidenceFingerprint(hits: ConversationHit[]) {
  return createHash('sha256')
    .update(
      JSON.stringify(hits.map((h) => [h.chatId, h.messageId, h.title, h.occurredAt, h.excerpt, h.context, h.topic]))
    )
    .digest('hex');
}
function clip(text: string, terms: string[], limit = 520) {
  const at =
    terms
      .map((t) => normalized(text).indexOf(t))
      .filter((n) => n >= 0)
      .sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, at - 100);
  return (start ? '…' : '') + text.slice(start, start + limit) + (text.length > start + limit ? '…' : '');
}
export class ConversationSearch {
  constructor(private readonly access: Access) {}
  private get index() {
    return this.access.workspace.store.conversations;
  }
  private accessible(p: Principal, destination?: Entry) {
    const { user, credential } = p,
      { state } = this.access.workspace.store;
    const entries = new Map<string, Entry>();
    for (const project of state.projects) {
      if (destination?.chat.visibility === 'project' && destination.projectId !== project.id) continue;
      for (const chat of project.chats) {
        if (chat.ownerId !== user.id && chat.visibility !== 'project') continue;
        if (destination?.chat.visibility === 'project' && chat.visibility !== 'project') continue;
        if (this.access.canAccessChat(user, project, chat, credential) && fastkoreChatSessionMatches(chat, credential))
          entries.set(chat.id, { projectId: project.id, chat });
      }
    }
    if (destination?.chat.visibility !== 'project')
      for (const chat of state.assistant?.chats ?? []) {
        if (this.access.canAccessAssistantChat(user, chat, credential))
          entries.set(chat.id, { projectId: assistantProjectId, chat });
      }
    return entries;
  }
  private hit(
    entry: Entry,
    message: Message,
    terms: string[],
    topic?: ConversationTopic,
    fixedContext?: string[]
  ): ConversationHit {
    const msgs = entry.chat.messages,
      at = msgs.indexOf(message);
    const neighbors = fixedContext
      ? msgs.filter((m) => fixedContext.includes(m.id))
      : msgs.slice(Math.max(0, at - 2), at + 2);
    if (topic && !fixedContext)
      for (const id of topic.contextIds) {
        const m = msgs.find((x) => x.id === id);
        if (m && !neighbors.includes(m)) neighbors.push(m);
      }
    const context = neighbors
      .filter((m) => m !== message && published(m))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return {
      projectId: entry.projectId,
      chatId: entry.chat.id,
      messageId: message.id,
      title: entry.chat.title,
      occurredAt: message.createdAt,
      role: message.role,
      contextIds: context.map((m) => m.id),
      excerpt: clip(message.text, terms),
      topic,
      context: context.map(
        (m) => (m.role === 'user' ? 'Сотрудник' : 'Агент') + ' · ' + m.createdAt + ' · ' + clip(m.text, terms, 400)
      )
    };
  }
  search(p: Principal, query: string, context?: FastkoreContext, destination?: Entry, excludeRun?: string) {
    const entries = this.accessible(p, destination),
      terms = searchTerms(query);
    if (destination && !terms.length) return [];
    const currentObject = destination && /^(?:эт(?:от|ого|ой|у)|текущ(?:ий|его|ей|ую)|открыт(?:ый|ого|ой|ую))\s+(?:объект|карточк|заказ|сч[её]т|обращени)[а-яё]*[.!?]?$/iu.test(query.trim());
    if (currentObject && context?.view !== 'card') return [];
    const indexed = this.index.candidates(query, [...entries.keys()]);
    const objectMessages =
      context?.view === 'card' && context.entity_ids[0] && p.credential.installationId
        ? this.index.objectMessages(p.credential.installationId, context.entity_set_id, context.entity_ids[0], [
            ...entries.keys()
          ])
        : [];
    const count = (s: string) => terms.reduce((score, t) => score + Number(normalized(s).includes(t)), 0);
    const hits: { score: number; hit: ConversationHit }[] = [];
    for (const entry of entries.values()) {
      if (destination?.chat.id === entry.chat.id) continue;
      const { chat } = entry,
        b = chat.fastkoreBinding ?? chat.fastkoreHistory?.binding;
      const sameObject =
        !!b &&
        b.installationId === p.credential.installationId &&
        context?.view === 'card' &&
        b.entitySetId === context.entity_set_id &&
        b.entityId === context.entity_ids[0];
      const label = [chat.title, b?.contextName, b?.entityName, b?.entityId, b?.tileName].filter(Boolean).join(' ');
      const idsInQuery = terms.filter((t) => /^\d+$/.test(t));
      const matchesNumber = (s: string) =>
        idsInQuery.every((n) =>
          normalized(s)
            .match(/[\p{L}\p{N}]+/gu)
            ?.includes(n)
        );
      const base = count(label) * 4 + Number(sameObject) * 18;
      const topics = this.index.topics(chat.id),
        indexedIds = indexed.get(chat.id);
      const candidates = new Map<string, ConversationTopic | undefined>();
      const recordIds = new Set(objectMessages.filter((m) => m.chatId === chat.id).map((m) => m.id));
      for (const id of recordIds)
        candidates.set(
          id,
          topics.find((t) => t.messageId === id)
        );
      for (const topic of topics)
        if (base || indexedIds?.has(topic.messageId) || !terms.length) candidates.set(topic.messageId, topic);
      for (const m of chat.messages.slice(-32))
        if (published(m) && !candidates.has(m.id)) candidates.set(m.id, undefined);
      let best: { score: number; hit: ConversationHit } | undefined;
      for (const [id, topic] of candidates) {
        const m = chat.messages.findLast((v) => v.id === id);
        if (!m || !published(m) || (excludeRun && m.runId === excludeRun)) continue;
        const subject = topic ? topic.title + ' ' + topic.summary + ' ' + topic.nextStep : '';
        if (idsInQuery.length && !matchesNumber(label + ' ' + m.text + ' ' + subject)) continue;
        // A shared word such as «УПД» cannot establish a match for a multi-term history request.
        if (currentObject ? !sameObject && !recordIds.has(id) :
          destination && count(label + ' ' + m.text + ' ' + subject) < Math.min(terms.length, 2)) continue;
        const score =
          base + count(subject) * 4 + count(m.text) * 2 + (indexedIds?.has(id) ? 3 : 0) + (recordIds.has(id) ? 18 : 0);
        if (terms.length && !score) continue;
        const ranked = score + (topic?.status === 'confirmed' ? 2 : 0);
        if (!best || ranked > best.score || (ranked === best.score && m.createdAt > best.hit.occurredAt))
          best = { score: ranked, hit: this.hit(entry, m, terms, topic) };
      }
      if (best) {
        if (best.hit.topic) {
          const anchor = chat.messages.find((m) => m.id === best.hit.messageId)!;
          const fresh = new Set(this.index.freshIds(chat.id));
          const newer = chat.messages
            .slice(-32)
            .filter(
              (m) =>
                fresh.has(m.id) &&
                m.createdAt >= anchor.createdAt &&
                m.id !== anchor.id &&
                (!excludeRun || m.runId !== excludeRun) &&
                published(m)
            );
          const relevant = destination ? newer.filter(m =>
            recordIds.has(m.id) || terms.length && count(m.text) && matchesNumber(m.text)
          ).slice(-2) : newer;
          if (relevant.length)
            best.hit = this.hit(entry, anchor, terms, best.hit.topic, [
              ...new Set([...best.hit.contextIds, ...relevant.map((m) => m.id)])
            ]);
        }
        hits.push(best);
      }
    }
    return hits
      .sort((a, b) => b.score - a.score || b.hit.occurredAt.localeCompare(a.hit.occurredAt))
      .slice(0, 12)
      .map((x) => x.hit);
  }
  resolve(p: Principal, ref: ConversationReference) {
    const entry = this.accessible(p).get(ref.chatId);
    const m = entry?.chat.messages.find((x) => x.id === ref.messageId && published(x));
    if (!entry || !m) throw new BridgeError('Сообщение не найдено.', 404);
    return this.hit(
      entry,
      m,
      [],
      this.index.topics(entry.chat.id).find((t) => t.messageId === m.id)
    );
  }
  view(chat: Chat, p: Principal) {
    const view = this.access.viewChat(chat, p.credential);
    const refs = this.index.references(chat.id);
    if (!refs.size) return view;
    const dest = this.accessible(p).get(chat.id);
    const entries = dest && this.accessible(p, dest);
    const requestedRuns = new Set(chat.messages.filter(m =>
      m.role === 'user' && m.runId && requestedHistoryTopic(m.text)
    ).map(m => m.runId));
    return {
      ...view,
      messages: view.messages.map((m) => {
        const list = refs.get(m.id);
        if (!list || m.status !== 'complete' || !m.runId || !requestedRuns.has(m.runId)) return m;
        const historyHits: ConversationHit[] = [];
        for (const ref of list.refs) {
          const e = entries?.get(ref.chatId),
            source = e?.chat.messages.find((x) => x.id === ref.messageId && published(x));
          if (e && source)
            historyHits.push(
              this.hit(
                e,
                source,
                searchTerms(ref.query ?? ''),
                this.index.topics(e.chat.id).find((t) => t.messageId === source.id),
                ref.contextIds
              )
            );
        }
        const historyAnswer =
          list.fingerprint && evidenceFingerprint(historyHits) === list.fingerprint ? list.answer : undefined;
        return { ...m, historyHits, historyAnswer };
      })
    };
  }
}
