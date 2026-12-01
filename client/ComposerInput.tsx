import { useEffect, useId, useLayoutEffect, useRef, useState, type ClipboardEventHandler, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { AtSign, Bot, Check, CornerDownLeft, X } from 'lucide-react';
import type { AgentSummary } from '../shared/types';
import { interfaceScale, visibleBottom } from './interface-scale';

interface Mention { start: number; end: number; query: string }

function resizeComposer(textarea: HTMLTextAreaElement) {
  const scrollTop = textarea.scrollTop;
  textarea.style.height = 'auto';
  const borderHeight = textarea.offsetHeight - textarea.clientHeight;
  textarea.style.height = `${textarea.scrollHeight + borderHeight}px`;
  textarea.scrollTop = scrollTop;
}

function mentionAt(text: string, caret: number): Mention | null {
  const match = /(?:^|\s)@([\p{L}\p{N}_-]*)$/u.exec(text.slice(0, caret));
  if (!match) return null;
  const query = match[1];
  const suffix = /^[\p{L}\p{N}_-]*/u.exec(text.slice(caret))![0];
  return { start: caret - query.length - 1, end: caret + suffix.length, query };
}

export function ComposerInput({ input, draft, placeholder, suggestion, editable, pickerEnabled, agents, specialistId,
  onDraft, onSpecialist, onSend, onPaste, controls, phone, dictating }: {
  input: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  placeholder: string;
  suggestion?: string;
  editable: boolean;
  phone: boolean;
  dictating?: boolean;
  pickerEnabled: boolean;
  agents: AgentSummary[];
  specialistId?: string;
  onDraft: (text: string) => void;
  onSpecialist: (id?: string) => void;
  onSend: () => void;
  onPaste: ClipboardEventHandler<HTMLTextAreaElement>;
  controls: (pickerButton: ReactNode) => ReactNode;
}) {
  const [dismissed, setDismissed] = useState<string>();
  useEffect(() => setDismissed(undefined), [suggestion]);
  const listId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const nextCaret = useRef<number | null>(null);
  const [mention, setMention] = useState<Mention | null>(null);
  const [active, setActive] = useState(0);
  const [placement, setPlacement] = useState<CSSProperties>();
  const expanded = pickerEnabled && !!mention;
  const hint = editable && !expanded && !draft && suggestion !== dismissed ? suggestion : undefined;
  const query = mention?.query.toLocaleLowerCase('ru').replaceAll('ё', 'е') ?? '';
  const matches = expanded ? agents.filter(agent => agent.name.toLocaleLowerCase('ru').replaceAll('ё', 'е').includes(query)) : [];
  const activeIndex = Math.min(active, matches.length - 1);
  const specialist = agents.find(agent => agent.id === specialistId);

  useLayoutEffect(() => {
    if (input.current) {
      resizeComposer(input.current);
      if (dictating) input.current.scrollTop = input.current.scrollHeight;
    }
  }, [draft, input, hint, dictating]);

  useLayoutEffect(() => {
    const textarea = input.current;
    if (!textarea) return;
    let width = textarea.offsetWidth;
    const observer = new ResizeObserver(() => {
      const nextWidth = textarea.offsetWidth;
      if (nextWidth === width) return;
      width = nextWidth;
      resizeComposer(textarea);
    });
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [input]);

  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    input.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  }, [draft, mention, input]);

  useLayoutEffect(() => {
    if (!expanded) return;
    function measure(event?: Event) {
      if (event?.target === menu.current) return;
      const field = input.current;
      if (!field) return;
      const rect = field.getBoundingClientRect();
      const scale = interfaceScale(field);
      const viewportWidth = innerWidth / scale, viewportHeight = innerHeight / scale;
      const width = Math.min(340, rect.width / scale, viewportWidth - 16);
      const above = rect.top / scale - 14, below = (visibleBottom(field) - rect.bottom) / scale - 14;
      const opensUp = above >= 220 || above >= below;
      setPlacement({
        width, left: Math.max(8, Math.min(rect.left / scale, viewportWidth - width - 8)),
        maxHeight: Math.max(0, Math.min(260, opensUp ? above : below)),
        ...(opensUp ? { bottom: viewportHeight - rect.top / scale + 6 } : { top: rect.bottom / scale + 6 }),
      });
    }
    measure();
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    document.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('resize', measure);
      document.removeEventListener('scroll', measure, true);
    };
  }, [draft, expanded, input]);

  useEffect(() => {
    if (expanded && activeIndex >= 0) menu.current?.children[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, expanded, placement]);

  function choose(agent: AgentSummary) {
    if (!mention) return;
    const before = draft.slice(0, mention.start);
    const after = draft.slice(mention.end);
    nextCaret.current = before.length;
    onDraft(before + (before.endsWith(' ') && after.startsWith(' ') ? after.slice(1) : after));
    onSpecialist(agent.id);
    setMention(null);
    input.current?.focus();
  }

  function togglePicker() {
    const area = input.current;
    if (!area) return;
    area.focus();
    if (expanded) { setMention(null); return; }
    const caret = area.selectionEnd;
    const existing = mentionAt(draft, caret);
    setActive(0);
    if (existing) { setMention(existing); return; }
    const before = draft.slice(0, caret);
    const after = draft.slice(caret);
    const prefix = before && !/\s$/.test(before) ? ' @' : '@';
    const suffix = after && !/^\s/.test(after) ? ' ' : '';
    const text = before + prefix + suffix + after;
    nextCaret.current = before.length + prefix.length;
    onDraft(text);
    setMention(mentionAt(text, nextCaret.current));
  }

  function acceptSuggestion(text: string) {
    nextCaret.current = text.length;
    onDraft(text);
    input.current?.focus();
  }

  function handleKeys(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (dictating || event.nativeEvent.isComposing) return;
    if (hint && event.key === 'Escape') { setDismissed(hint); return; }
    if (!phone && hint && event.key === 'Tab' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      acceptSuggestion(hint);
      return;
    }
    if (expanded) {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); setMention(null); return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (matches.length) {
          const step = event.key === 'ArrowDown' ? 1 : -1;
          setActive((activeIndex + step + matches.length) % matches.length);
        }
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (!event.repeat && matches[activeIndex]) choose(matches[activeIndex]);
        else if (!event.repeat) setMention(null);
        return;
      }
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab'].includes(event.key)) setMention(null);
    }
    if (event.key === 'Enter' && !event.shiftKey && (!phone || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!event.repeat) onSend();
    }
  }

  const shell = input.current?.closest('.workspace-shell');
  return <>
    {specialistId && <div className="composer-specialist">
      <span role="status" title="Агент получит этот вопрос для консультации">
        {specialist ? '@' + specialist.name.toLocaleLowerCase('ru') : 'Агент недоступен'}
      </span>
      <button type="button" className="workspace-icon" aria-label="Убрать агента" title="Убрать агента"
        disabled={!editable} onClick={() => { onSpecialist(); input.current?.focus(); }}><X size={14} /></button>
    </div>}
    {phone && hint && <button type="button" className="phone-suggestion" aria-label={'Вставить вопрос: ' + hint}
      onClick={() => acceptSuggestion(hint)}><CornerDownLeft size={16} aria-hidden="true" /><span>{hint}</span></button>}
    <textarea ref={input} rows={2} value={draft} enterKeyHint={phone ? 'enter' : undefined} placeholder={!phone && hint ? hint + '  ⇥ Tab' : placeholder} aria-description={!phone && hint ? 'Нажмите Tab, чтобы принять подсказку, или Escape, чтобы скрыть.' : undefined} readOnly={dictating} disabled={!editable} aria-label="Сообщение Codex"
      aria-autocomplete="list" aria-controls={expanded ? listId : undefined}
      aria-activedescendant={activeIndex >= 0 ? listId + '-' + activeIndex : undefined}
      onChange={event => {
        const { value, selectionStart } = event.currentTarget;
        onDraft(value);
        setMention(pickerEnabled ? mentionAt(value, selectionStart) : null);
        setActive(0);
      }}
      onClick={() => setMention(null)} onBlur={() => setMention(null)} onKeyDown={handleKeys} onPaste={dictating ? undefined : onPaste} />
    {controls(agents.length ? <button type="button" className="workspace-icon composer-mention-button"
      aria-label="Выбрать консультанта для вопроса" title="Выбрать консультанта для вопроса · @" aria-expanded={expanded}
      aria-controls={expanded ? listId : undefined} disabled={!pickerEnabled || !agents.length}
      onPointerDown={event => event.preventDefault()} onClick={togglePicker}><AtSign size={17} /></button> : null)}
    {expanded && shell && placement && createPortal(<div ref={menu} className="workspace-select-menu composer-mention-menu"
      id={listId} role="listbox" aria-label="Консультанты" style={placement} onPointerDown={event => event.preventDefault()}>
      {matches.map((agent, index) => <div key={agent.id} id={listId + '-' + index} role="option"
        aria-selected={agent.id === specialistId} data-active={index === activeIndex}
        onPointerMove={() => setActive(index)} onClick={() => choose(agent)}>
        <Bot size={16} aria-hidden="true" />
        <span><strong>{agent.name}</strong>{agent.description && <small>{agent.description}</small>}</span>
        {agent.id === specialistId && <Check size={15} aria-hidden="true" />}
      </div>)}
      {!matches.length && <div className="composer-mention-empty" role="status">{agents.length ? 'Агенты не найдены' : 'Нет доступных агентов'}</div>}
    </div>, shell)}
  </>;
}
