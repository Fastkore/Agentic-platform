import { useEffect, useMemo, useRef, useState } from 'react';
import { assistantName, assistantProjectId } from '../shared/types';
import type { AdminChatFilter, AdminQuote, AdminSearchInput, AdminSearchPage } from '../shared/admin-chat-search';
import { BarChart3, Search } from 'lucide-react';
import { Select, type SelectOption } from './Select';
import { WorkspaceDialog } from './WorkspaceDialog';
import './admin-chat-search.css';

type Request = <T>(url: string, init?: RequestInit) => Promise<T>;
const empty: AdminChatFilter = {query:'',mode:'text',project:'',role:'',since:'',until:''};
const endpoint = '/api/admin/chat-search';
const speaker = (role: string) => role === 'user' ? 'Сотрудник' : 'Ассистент';
function boundary(day: string, end: boolean) {
  if (!day) return '';
  const date = new Date(day+'T00:00:00');
  if (end) date.setDate(date.getDate()+1);
  return date.toISOString();
}
function highlight(value: string, query: string) {
  const terms = query.match(/[\p{L}\p{N}]+/gu);
  if (!terms?.length) return value;
  return value.split(new RegExp('('+terms.join('|')+')','giu')).map((s,i)=>i%2 ? <mark key={i}>{s}</mark> : s);
}
function groupChats(hits: AdminQuote[]) {
  const groups = new Map<string, AdminQuote[]>();
  for (const hit of hits) {
    const list = groups.get(hit.chatId);
    if (list) list.push(hit);
    else groups.set(hit.chatId,[hit]);
  }
  return groups;
}
export default function AdminChatSearch({userId,request,projects,models,defaultModel}: {userId:string; request:Request; projects:{id:string;name:string}[]; models:SelectOption[]; defaultModel:string}) {
  const modelKey = 'bridge-admin-chat-model:' + userId;
  const [preferredModel,setPreferredModel] = useState(() => {
    try { return localStorage.getItem(modelKey) ?? ''; }
    catch { return ''; }
  });
  const model = models.some(option => option.value === preferredModel && !option.disabled) ? preferredModel : '';
  function chooseModel(value: string) {
    setPreferredModel(value);
    try {
      if (value) localStorage.setItem(modelKey,value);
      else localStorage.removeItem(modelKey);
    } catch { /* The current selection still works when browser storage is unavailable. */ }
  }
  const [filter,setFilter] = useState(empty);
  const [question,setQuestion] = useState('');
  const [hits,setHits] = useState<AdminQuote[]>([]);
  const [themes,setThemes] = useState(new Map<string,Set<string>>());
  const [scannedChats,setScannedChats] = useState(0);
  const [scanned,setScanned] = useState(0);
  const [status,setStatus] = useState<'idle'|'working'|'done'|'partial'>('idle');
  const [analyzed,setAnalyzed] = useState('');
  const [error,setError] = useState('');
  const [source,setSource] = useState<{id:string; messages:AdminQuote[]}>();
  const [shown,setShown] = useState(30);
  const current = useRef<AbortController | null>(null);
  const sourceLoad = useRef<AbortController | null>(null);
  const anchor = useRef<HTMLParagraphElement>(null);
  const busy = status==='working';
  useEffect(()=>()=>{current.current?.abort(); sourceLoad.current?.abort();},[]);
  useEffect(()=>{anchor.current?.scrollIntoView({block:'center'}); anchor.current?.focus({preventScroll:true});},[source]);
  const chats = useMemo(()=>groupChats(hits),[hits]);
  const byId = useMemo(()=>new Map(hits.map(hit=>[hit.id,hit])),[hits]);
  function change<K extends keyof AdminChatFilter>(key:K,value:AdminChatFilter[K]) {
    setFilter({...filter,[key]:value});
    setHits([]); setThemes(new Map()); setStatus('idle'); setScanned(0); setError(''); setAnalyzed('');
  }
  async function run(analysis: boolean) {
    if (filter.since && filter.until && filter.since>filter.until) {setError('Проверьте порядок дат.');return;}
    const ids = analysis && status==='done' ? [...chats.keys()] : undefined;
    const controller = new AbortController();
    current.current?.abort();
    current.current = controller;
    setStatus('working'); setError(''); setShown(30); setAnalyzed(analysis ? question.trim() : '');
    const found = new Map<string,AdminQuote>();
    const topics = new Map<string,Set<string>>();
    setHits([]); setThemes(new Map()); setScanned(0);
    const reviewed = new Set<string>();
    setScannedChats(0);
    let offset = 0, after = 0, through: number | undefined, count = 0;
    try {
      while (!ids || offset<ids.length) {
        const input: AdminSearchInput = { ...filter, since:boundary(filter.since,false),until:boundary(filter.until,true),
          after,through,model:model || undefined,question:analysis ? question.trim() : undefined, labels:[...topics.keys()].slice(0,80) };
        if (ids) {
          input.chatIds = ids.slice(offset,offset+100);
          input.query = ''; input.mode = 'text';
        }
        const page = await request<AdminSearchPage>(endpoint,{method:'POST',body:JSON.stringify(input),signal:controller.signal});
        controller.signal.throwIfAborted();
        for (const hit of page.hits) found.set(hit.id,hit);
        for (const theme of page.themes) {
          const members = topics.get(theme.label) ?? new Set<string>();
          for (const id of theme.ids) members.add(id);
          topics.set(theme.label,members);
        }
        for (const id of page.scannedChats) reviewed.add(id);
        setScannedChats(reviewed.size);
        count += page.scanned;
        setHits([...found.values()]); setThemes(new Map(topics)); setScanned(count);
        through = page.through;
        if (page.next !== null) after = page.next;
        else if (ids) { offset += 100; after = 0; }
        else break;
      }
      setStatus('done');
    } catch (e) {
      if (current.current!==controller) return;
      setError(controller.signal.aborted ? 'Поиск остановлен.' : (e as Error).message);
      setStatus('partial');
    }
  }
  async function open(hit: AdminQuote) {
    sourceLoad.current?.abort();
    const controller = new AbortController();
    sourceLoad.current = controller;
    try {
      const messages = await request<AdminQuote[]>(endpoint+'/'+encodeURIComponent(hit.chatId)+'/'+encodeURIComponent(hit.id),{signal:controller.signal});
      if (!controller.signal.aborted) setSource({id:hit.id,messages});
    } catch (e) {if (!controller.signal.aborted) setError((e as Error).message);}
  }
  function citation(hit: AdminQuote) {
    return <button type="button" className="admin-chat-quote" key={hit.id} onClick={()=>void open(hit)}>
      <small>{hit.project} · {speaker(hit.role)} · {new Date(hit.date).toLocaleString('ru')}</small>
      <span>{highlight(hit.excerpt,filter.mode==='text' ? filter.query : '')}</span>
    </button>;
  }
  const ranked = [...themes].map(([label,ids])=>{
    const refs = [...ids].flatMap(id=>byId.get(id) ?? []);
    return {label,refs,count:groupChats(refs).size};
  }).sort((a,b)=>b.count-a.count);
  return <div className="admin-chat-search">
    <div className="admin-chat-model">
      <label htmlFor="chat-search-model">Модель</label>
      <Select id="chat-search-model" className="settings-select" label="Модель"
        disabled={busy} value={model} onChange={chooseModel}
        options={[{value:'',label:'По умолчанию' + (defaultModel ? ' · ' + (models.find(m=>m.value===defaultModel)?.label ?? defaultModel) : '')},...models.filter(m=>m.value)]}/>
    </div>
    <form onSubmit={e=>{e.preventDefault();void run(false);}}>
      <div className="admin-chat-action-row">
        <input aria-label="Фраза, номер или описание ситуации" value={filter.query} maxLength={400} disabled={busy}
          placeholder="Фраза, номер или описание ситуации" onChange={e=>change('query',e.target.value)}/>
        <button className="secondary" type="submit" disabled={busy}><Search size={16} aria-hidden="true" />Найти</button>
      </div>
      <div className="admin-chat-filters">
        <Select className="settings-select" label="Режим поиска" disabled={busy} value={filter.mode} onChange={v=>change('mode',v as AdminChatFilter['mode'])}
          options={[{value:'text',label:'По тексту'},{value:'meaning',label:'По смыслу'}]}/>
        <Select className="settings-select" label="Проект" disabled={busy} value={filter.project} onChange={v=>change('project',v)}
          options={[{value:'',label:'Все проекты'},{value:assistantProjectId,label:assistantName},...projects.map(p=>({value:p.id,label:p.name}))]}/>
        <Select className="settings-select" label="Автор реплики" disabled={busy} value={filter.role} onChange={v=>change('role',v as AdminChatFilter['role'])}
          options={[{value:'',label:'Все авторы'},{value:'user',label:'Сотрудники'},{value:'assistant',label:'Ассистенты'}]}/>
      </div>
      <div className="admin-chat-dates">
        <label>С<input type="date" disabled={busy} value={filter.since} onChange={e=>change('since',e.target.value)}/></label>
        <label>по<input type="date" disabled={busy} value={filter.until} onChange={e=>change('until',e.target.value)}/></label>
      </div>
    </form>
    <form onSubmit={e=>{e.preventDefault();void run(true);}}>
      <label htmlFor="admin-chat-question">Вопрос по {status==='done' ? 'найденным чатам' : 'выборке'}</label>
      <div className="admin-chat-action-row">
        <input id="admin-chat-question" disabled={busy} value={question} maxLength={1000} onChange={e=>setQuestion(e.target.value)}
          placeholder="Какие трудности возникали чаще всего?"/>
        <button className="secondary" type="submit" disabled={busy || !question.trim()}><BarChart3 size={16} aria-hidden="true" />Проанализировать</button>
      </div>
    </form>
    {busy && <button type="button" onClick={()=>current.current?.abort()}>Остановить</button>}
    {error && <p role="alert">{error}</p>}
    {status!=='idle' && <p role="status">{status==='working' ? 'Идёт обработка' : status==='partial' ? 'Частичная выборка' : 'Готово'} · Проверено чатов: {scannedChats}, реплик: {scanned} · Найдено чатов: {chats.size}</p>}
    {analyzed && <section><h3>{analyzed}</h3>
      {status==='done' && !ranked.length && <p>В выборке не найдено подтверждённого ответа.</p>}
      {ranked.map(t=><details key={t.label}><summary>{t.label} · чатов: {t.count}</summary>{t.refs.map(citation)}</details>)}</section>}
    {[...chats.values()].slice(0,shown).map(([first,...rest])=><article key={first.chatId}><h3>{first.title}</h3>{citation(first)}
      {!!rest.length && <details><summary>Ещё совпадений: {rest.length}</summary>{rest.map(citation)}</details>}</article>)}
    {shown<chats.size && <button onClick={()=>setShown(shown+30)}>Показать ещё</button>}
    {source && <WorkspaceDialog title={source.messages[0].title} className="admin-chat-dialog" close={()=>setSource(undefined)}>
      <section className="panel-body">{source.messages.map(m=><p key={m.id} ref={m.id===source.id ? anchor : undefined} tabIndex={m.id===source.id ? -1 : undefined}>
        <small>{speaker(m.role)} · {new Date(m.date).toLocaleString('ru')}</small><br/>{m.excerpt}</p>)}</section>
    </WorkspaceDialog>}
  </div>;
}
