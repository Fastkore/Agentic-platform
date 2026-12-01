import { fastkoreCardUri } from '../shared/fastkore-url.js';
import type { CodexToolDefinition, CodexTools } from './codex-tools.js';

const cardLink: CodexToolDefinition = {
  type: 'function', name: 'fastkore_cli_card_link',
  description: 'Возвращает прямую ссылку на найденную карточку Fastkore. Передай GUID компонента и записи из одного результата чтения или снимка Fastkore.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['entitySetId', 'entityId'],
    properties: { entitySetId: { type: 'string', description: 'GUID компонента' }, entityId: { type: 'string', description: 'GUID записи' } } },
};

export function withFastkoreCardLinks(tools: CodexTools, readServerInfo: (signal: AbortSignal) => Promise<Parameters<typeof fastkoreCardUri>[0] | undefined>, authorize: () => void): CodexTools {
  return { definitions: [...tools.definitions, cardLink], async call(name, args, signal) {
    if (name !== cardLink.name) return tools.call(name, args, signal);
    authorize(); signal.throwIfAborted();
    const { entitySetId, entityId } = (args ?? {}) as Record<string, unknown>;
    if (typeof entitySetId !== 'string' || typeof entityId !== 'string' || entitySetId.length !== 36 || entityId.length !== 36) {
      return { success: false, text: 'Укажите GUID компонента и записи из Fastkore.' };
    }
    const destination = await readServerInfo(signal).catch(() => undefined);
    authorize(); signal.throwIfAborted();
    const url = destination && fastkoreCardUri(destination, entitySetId, entityId);
    return url ? { success: true, text: JSON.stringify({ url }) }
      : { success: false, text: 'Не удалось сформировать ссылку. Проверьте адрес установки и идентификаторы записи.' };
  } };
}
