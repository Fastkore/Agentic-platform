import type { ConversationHit } from '../shared/conversation-search';

export function ConversationMatches({ hits, open }: { hits: ConversationHit[]; open: (hit: ConversationHit) => void }) {
  return (
    <div className="conversation-matches">
      {hits.map((hit) => {
        const topic = hit.topic;
        return (
          <article className="conversation-match" key={hit.chatId + hit.messageId}>
            <a
              href={'#conversation/' + encodeURIComponent(hit.chatId) + '/' + encodeURIComponent(hit.messageId)}
              onClick={(e) => {
                if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
                  e.preventDefault();
                  open(hit);
                }
              }}
            >
              {hit.title} · {new Date(hit.occurredAt).toLocaleDateString('ru-RU')}
            </a>
            {topic && (
              <p>
                <strong>
                  {{ confirmed: 'Подтверждено', proposed: 'Предложено', open: 'Открытый вопрос' }[topic.status]}
                </strong>{' '}
                · {topic.summary || topic.title}
              </p>
            )}
            <blockquote>{hit.excerpt}</blockquote>
            {topic?.nextStep && <p>Следующий шаг — {topic.nextStep}</p>}
            {!!hit.context.length && (
              <details>
                <summary>Контекст реплики</summary>
                {hit.context.map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
              </details>
            )}
          </article>
        );
      })}
    </div>
  );
}
