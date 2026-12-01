import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ConversationHit } from '../shared/conversation-search';
import type { ChatView } from '../shared/types';
import { WorkspaceDialog } from './WorkspaceDialog';
import { SettingsSpinner } from './SettingsSpinner';

type Props = {
  hits: ConversationHit[];
  load: (hit: Pick<ConversationHit,'chatId'|'messageId'|'projectId'>, signal: AbortSignal) => Promise<ChatView>;
  renderChat: (chat: ChatView, project: string, messageId: string) => ReactNode;
};

export function ConversationMatches({ hits, load, renderChat }: Props) {
  const [selected, setSelected] = useState<string>();
  const trigger = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (!selected && trigger.current) {
      trigger.current.focus();
      trigger.current = null;
    }
  }, [selected]);
  const hit = hits.find(item => item.messageId === selected);
  return <>
    <ul className="conversation-source-list">
      {hits.map(item => <li key={item.chatId + item.messageId}>
        <a href={'#conversation/' + encodeURIComponent(item.chatId) + '/' + encodeURIComponent(item.messageId)}
          aria-haspopup="dialog" onClick={event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            trigger.current = event.currentTarget;
            setSelected(item.messageId);
          }}>{item.title} · {new Date(item.occurredAt).toLocaleDateString('ru-RU')}</a>
        {item.topic?.title && item.topic.title !== item.title && <small>{item.topic.title}</small>}
      </li>)}
    </ul>
    {hit && <SourceDialog key={hit.chatId + hit.messageId} hit={hit} load={load} renderChat={renderChat} close={() => setSelected(undefined)} />}
  </>;
}

function SourceDialog({hit,load,renderChat,close}: Pick<Props,'load'|'renderChat'> & {hit:ConversationHit; close:()=>void}) {
  const [chat,setChat] = useState<ChatView>();
  const [error,setError] = useState('');
  const history = useRef<HTMLDivElement>(null);
  const {chatId,messageId,projectId} = hit;
  useEffect(() => {
    const controller = new AbortController();
    load({chatId,messageId,projectId}, controller.signal)
      .then(result => { if (!controller.signal.aborted) setChat(result); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  },[chatId,messageId,projectId,load]);
  useEffect(() => {
    if (!chat) return;
    const target = history.current?.querySelector<HTMLElement>('[data-source-target]');
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'center'});
  },[chat]);
  return <WorkspaceDialog className="review-chat-dialog" title={chat?.title ?? hit.title} close={close}>
    {error ? <p className="inline-error" role="alert">{error}</p> : chat
      ? <div ref={history} className="review-chat-history">{renderChat(chat,projectId,messageId)}</div>
      : <SettingsSpinner label="Открываем обсуждение…" />}
  </WorkspaceDialog>;
}
