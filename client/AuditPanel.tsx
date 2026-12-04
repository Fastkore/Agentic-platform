import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CalendarDays, Layers, LockKeyhole, LogIn, RefreshCw, Search, Settings2, UserRound } from 'lucide-react';
import { WorkspaceDialog } from './WorkspaceDialog';
import { assistantProjectId, type ChatView } from '../shared/types';
import type { AuditEvent, ProjectSummary, User } from '../shared/types';
import { RequestReviewsPanel, type ReviewHistory } from './RequestReviewsPanel';
import { SettingsTabStrip } from './SettingsTabs';
import { Select } from './Select';
import { ProgressRing, SettingsSpinner } from './SettingsSpinner';
import { shortUserName, userInitials } from './user-name';

type Request = <T>(url: string, init?: RequestInit) => Promise<T>;
const labels: Record<string, string> = {
  'chat.search': 'Поиск по всем чатам', 'chat.analysis': 'Анализ переписки', 'chat.source.open': 'Просмотр источника из поиска',
  'review.settings.update': 'Изменены правила проверки', 'review.scan': 'Начата проверка обращений',
  'review.dialogue.open': 'Открыт диалог для разбора', 'review.decision': 'Сохранено решение по запросу',
  setup: 'Настройка руководителя', 'user.create': 'Создан пользователь', 'sso.user.create': 'Создан пользователь',
  'sso.login': 'Вход через Fastkore', 'sso.identity.link': 'Связана учётная запись Fastkore',
  'sso.browser.login': 'Вход в настройки из Fastkore',
  'erp.delegation.invalidated': 'Сеанс потерял доступ к ERP',
  'erp.delegation.session_ended': 'Завершён сеанс с доступом к ERP',
  'user.update': 'Изменён пользователь', 'user.delete': 'Удалена учётная запись', 'user.projects': 'Изменён доступ к проектам',
  'project.members': 'Изменены участники проекта', 'project.roles': 'Изменены роли проекта',
  'project.agents': 'Изменены агенты проекта', 'project.instructions': 'Изменена инструкция проекта', 'project.rename': 'Проект переименован', 'project.delete': 'Проект удалён',
  'role.update': 'Изменена рабочая роль', 'profile.update': 'Изменён агент', 'dataset.update': 'Изменён источник',
  'chat.private': 'Чат сделан личным', 'chat.project': 'Чат открыт проекту',
  'chat.archive': 'Чат перемещён в архив', 'chat.restore': 'Чат восстановлен из архива', 'chat.delete': 'Чат удалён',
  'chat.rename': 'Чат переименован',
  'key.create': 'Создан ключ API', 'key.revoke': 'Отозван ключ API', 'password.change': 'Изменён пароль',
  'sso.installation.create': 'Добавлена установка Fastkore', 'sso.installation.update': 'Изменено подключение Fastkore',
  'erp.role.delete': 'Удалена роль из списка',
  'code.file': 'Записан файл с кодом', 'code.snippet': 'Блок кода в ответе', 'code.executed': 'Исполнитель выполнил команду или скрипт',
  'code.attempted': 'Попытка без подтверждения выполнения', 'code.blocked': 'Запуск кода заблокирован',
  'erp.mcp.read': 'Чтение ERP через MCP', 'erp.cli.read': 'Чтение ERP через CLI',
  'erp.mcp.call': 'Вызов ERP через MCP', 'erp.cli.command': 'Команда Fastkore CLI',
  'knowledge.summary': 'Изменена памятка базы знаний', 'knowledge.upload': 'Добавлен файл базы знаний',
  'knowledge.replace': 'Заменён файл базы знаний', 'knowledge.delete': 'Удалён файл базы знаний', login: 'Локальный вход',
};
const groups = [
  { id: 'code', label: 'Код в диалогах', icon: Layers },
  { id: 'login', label: 'Входы', icon: LogIn },
  { id: 'action', label: 'Действия', icon: Layers },
  { id: 'settings', label: 'Изменения настроек', icon: Settings2 },
  { id: 'access', label: 'Доступ к проектам', icon: LockKeyhole },
];
function category(action: string) {
  if (action.startsWith('code.')) return 'code';
  if (action === 'sso.login' || action === 'sso.browser.login' || action === 'login') return 'login';
  if (['user.projects', 'project.members', 'project.roles', 'project.agents', 'chat.private', 'chat.project'].includes(action)) return 'access';
  if (action.endsWith('.update') || action.startsWith('sso.installation') || action === 'password.change' || action === 'setup') return 'settings';
  return 'action';
}

const auditTabs = [['events', 'События', Layers], ['reviews', 'Запросы на проверку', Search]] as const;
export function AuditPanel({ request, renderHistory }: { request: Request; renderHistory: ReviewHistory }) {
  const [tab, setTab] = useState<'events' | 'reviews'>('events');
  const id = useId();
  const panelId = (key: string) => id + key + '-panel';
  return <>
    <SettingsTabStrip sections={auditTabs} value={tab} select={setTab} id={id} label="Разделы журнала доступа" panelId={panelId}/>
    <div role="tabpanel" id={panelId(tab)} aria-labelledby={id+tab}>
      {tab === 'events' ? <AuditEvents request={request} renderHistory={renderHistory} /> : <RequestReviewsPanel request={request} renderHistory={renderHistory} />}
    </div>
  </>;
}

function CodeDialogue({ event, request, renderHistory, close }: { event: AuditEvent; request: Request; renderHistory: ReviewHistory; close: () => void }) {
  const [chat, setChat] = useState<ChatView>();
  const [error, setError] = useState('');
  const history = useRef<HTMLDivElement>(null);
  const project = event.details!.objectIds!.projectId, id = encodeURIComponent(event.details!.chatId!);
  useEffect(() => {
    const stop = new AbortController();
    const base = project === assistantProjectId ? '/api/assistant' : '/api/projects/' + encodeURIComponent(project);
    request<ChatView>(base + '/chats/' + id, {signal: stop.signal}).then(value => {
      if (!stop.signal.aborted) setChat(value);
    }).catch(e => { if (!stop.signal.aborted) setError(e.message); });
    return () => stop.abort();
  }, [project, id, request]);
  useEffect(() => { if (chat) history.current?.querySelector<HTMLElement>('[data-review-target]')?.focus(); }, [chat]);
  const turn = chat?.messages.find(m => m.runId === event.details?.runId && m.role === 'assistant');
  return <WorkspaceDialog title={chat?.title ?? 'Диалог'} className="review-chat-dialog" close={close}>
    {error ? <p role="alert">{error}</p> : chat ? <div ref={history} className="review-chat-history">{renderHistory(chat, project, turn?.id ?? '')}</div> : <SettingsSpinner label="Загрузка диалога…" />}
  </WorkspaceDialog>;
}

function AuditEvents({ request, renderHistory }: { request: Request; renderHistory: ReviewHistory }) {
  const [selectedCode, setSelectedCode] = useState<AuditEvent>();
  const [data, setData] = useState<{ events: AuditEvent[]; users: User[]; projects: ProjectSummary[] }>();
  const [error, setError] = useState('');
  const [period, setPeriod] = useState('7'), [actor, setActor] = useState('all'), [eventType, setEventType] = useState('all');
  const [search, setSearch] = useState(''), [ascending, setAscending] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false), [hasOlder, setHasOlder] = useState(false);
  const [pageError, setPageError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    Promise.all([request<AuditEvent[]>('/api/audit', options), request<User[]>('/api/users?includeDeleted=true', options), request<ProjectSummary[]>('/api/projects', options)])
      .then(([events, users, projects]) => {
        if (controller.signal.aborted) return;
        setData({ events, users, projects });
        setHasOlder(events.length === 1000);
      })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [request]);
  if (error) return <p className="inline-error" role="alert">{error}</p>;
  if (!data) return <SettingsSpinner label="Загрузка журнала доступа…" />;
  async function loadOlder() {
    const last = data?.events.at(-1);
    if (!last || loadingOlder) return;
    setLoadingOlder(true);
    setPageError('');
    try {
      const before = encodeURIComponent(last.createdAt + '/' + last.id);
      const older = await request<AuditEvent[]>('/api/audit?before=' + before);
      setData(current => current && { ...current, events: [...current.events, ...older] });
      setHasOlder(older.length === 1000);
    } catch (error) { setPageError((error as Error).message); }
    finally { setLoadingOlder(false); }
  }
  const users = new Map(data.users.map(user => [user.id, user]));
  const projects = new Map(data.projects.map(project => [project.id, project.name]));
  const details = (event: AuditEvent) => {
    if (event.action.startsWith('code.')) return [projects.get(event.details?.objectIds?.projectId ?? '') ?? 'Диалог', event.details?.objectIds?.source].filter(Boolean).join(' · ');
    if (event.details?.delegationReason) return {
      expired: 'Истёк срок делегирования', binding_changed: 'Изменилась привязка установки',
      grant_unreadable: 'Не удалось открыть сохранённое разрешение',
      webapi_token_denied: 'ERP вернула HTTP 403 при выдаче токена WebAPI',
      mcp_token_denied: 'ERP вернула HTTP 403 при выдаче токена MCP',
      cli_ticket_denied: 'ERP вернула HTTP 403 при выдаче билета CLI',
      session_removed: 'Сеанс удалён платформой', session_expired: 'Истёк срок сеанса',
      logout: 'Выход из платформы', login_rotation: 'Прежний сеанс закрыт при входе',
      identity_link: 'Изменена связь с учётной записью ERP', installation_change: 'Изменено подключение установки',
      account_change: 'Изменена учётная запись сотрудника',
    }[event.details.delegationReason];
    if (event.action === 'sso.login') return 'Вход по учётной записи Fastkore';
    if (users.has(event.targetId)) return 'Пользователь · ' + shortUserName(users.get(event.targetId)!.name);
    if (projects.has(event.targetId)) return 'Проект · ' + projects.get(event.targetId);
    return event.targetId;
  };
  const cutoff = Date.now() - Number(period) * 86400_000;
  const query = search.trim().toLocaleLowerCase('ru-RU');
  const rows = data.events.filter(event => Date.parse(event.createdAt) >= cutoff
    && (actor === 'all' || actor === event.actorId)
    && (eventType === 'all' || category(event.action) === eventType)
    && (!query || [users.get(event.actorId)?.name, labels[event.action], event.action, details(event)]
      .join(' ').toLocaleLowerCase('ru-RU').includes(query)))
    .sort((a, b) => (ascending ? 1 : -1) * (Date.parse(a.createdAt) - Date.parse(b.createdAt)));
  const week = data.events.filter(event => Date.parse(event.createdAt) >= Date.now() - 7 * 86400_000);
  return <div className="audit-panel">
    <p className="audit-intro">Входы, изменения доступа, обращения к ERP и изменения базы знаний.</p>
    <div className="audit-summary">{groups.map(({ id, label, icon: Icon }) => <div className="audit-metric" key={id}>
      <Icon size={21} aria-hidden="true" /><div><span>{label}</span><p><strong>{week.filter(event => category(event.action) === id).length}</strong><small>за 7 дней</small></p></div>
    </div>)}</div>
    <div className="audit-filters">
      <div><label><CalendarDays size={16} />Период</label><Select label="Период журнала" className="settings-select" value={period} onChange={setPeriod}
        options={[{ value: '1', label: 'Последние сутки' }, { value: '7', label: 'Последние 7 дней' }, { value: '30', label: 'Последние 30 дней' }]} /></div>
      <div><label><UserRound size={16} />Пользователь</label><Select label="Пользователь журнала" className="settings-select" value={actor} onChange={setActor}
        options={[{ value: 'all', label: 'Все пользователи' }, ...data.users.map(user => ({ value: user.id, label: shortUserName(user.name) }))]} /></div>
      <div><label><Layers size={16} />Событие</label><Select label="Тип события" className="settings-select" value={eventType} onChange={setEventType}
        options={[{ value: 'all', label: 'Все события' }, ...groups.map(group => ({ value: group.id, label: group.label }))]} /></div>
      <div className="audit-search"><Search size={18} aria-hidden="true" /><input aria-label="Поиск в журнале" placeholder="Поиск в журнале…" value={search} onChange={event => setSearch(event.target.value)} /></div>
    </div>
    <div className="audit-table-scroll"><table className="audit-table">
      <thead><tr><th scope="col" aria-sort={ascending ? 'ascending' : 'descending'}><button onClick={() => setAscending(!ascending)}>Дата и время {ascending ? <ArrowUp size={13} /> : <ArrowDown size={13} />}</button></th>
        <th scope="col">Пользователь</th><th scope="col">Событие</th><th scope="col">Детали</th></tr></thead>
      <tbody>{rows.map(event => {
        const user = users.get(event.actorId);
        const Icon = groups.find(group => group.id === category(event.action))!.icon;
        return <tr key={event.id}>
          <td><time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString('ru-RU')}</time></td>
          <td><div className="person-cell"><span className="person-avatar" aria-hidden="true">{user ? userInitials(user.name) : '—'}</span><div>
            <strong title={user?.name}>{user ? shortUserName(user.name) : 'Удалённый пользователь'}</strong>
            {user && <small>{user.role === 'admin' ? 'Руководитель' : 'Сотрудник'}</small>}</div></div></td>
          <td><span className="audit-event"><Icon size={18} aria-hidden="true" />{labels[event.action] ?? event.action}</span></td>
          <td><details className="audit-details"><summary>{details(event)}</summary><dl>
            <dt>Код события</dt><dd>{event.action}</dd><dt>Объект</dt><dd>{event.targetId}</dd><dt>ID события</dt><dd>{event.id}</dd>
            {event.details?.installationId && <><dt>Установка ERP</dt><dd>{event.details.installationId}</dd></>}
            {event.details?.sessionId && <><dt>Сеанс</dt><dd>{event.details.sessionId}</dd></>}
            {event.details?.revokeDelivery && <><dt>Запрос отзыва в ERP</dt><dd>{{
              not_sent: 'Не отправлен', no_response: 'Ответ не подтверждён', http_response: 'HTTP ' + event.details.status,
            }[event.details.revokeDelivery]}</dd></>}
            {event.details?.runId && <><dt>Задание</dt><dd>{event.details.runId}</dd></>}
            {event.details?.chatId && <><dt>Чат</dt><dd>{event.details.chatId}</dd></>}
            {event.details?.scope && <><dt>Область запроса</dt><dd>{event.details.scope}</dd></>}
            {Object.entries(event.details?.objectIds ?? {}).map(([field, id]) => <div key={field}><dt>{field}</dt><dd>{id}</dd></div>)}
            {event.details?.success !== undefined && <><dt>Результат</dt><dd>{event.details.success ? 'Успешно' : 'Ошибка'}{event.details.status ? ` · HTTP ${event.details.status}` : ''}</dd></>}
            {event.details?.elapsedMs !== undefined && <div><dt>Весь вызов</dt><dd>{event.details.elapsedMs.toLocaleString('ru-RU')} мс</dd></div>}
            {event.details?.trustMs !== undefined && <div><dt>Проверка исполнителя CLI</dt><dd>{event.details.trustMs.toLocaleString('ru-RU')} мс</dd></div>}
            {event.details?.ticketMs !== undefined && <div><dt>Билет ERP</dt><dd>{event.details.ticketMs.toLocaleString('ru-RU')} мс{event.details.ticketStatus ? ` · HTTP ${event.details.ticketStatus}` : ''}</dd></div>}
            {event.details?.cliRpcMs !== undefined && <div><dt>Запрос к исполнителю CLI</dt><dd>{event.details.cliRpcMs.toLocaleString('ru-RU')} мс</dd></div>}
            {event.details?.cliProcessMs !== undefined && <div><dt>Процесс CLI, включая gRPC</dt><dd>{event.details.cliProcessMs.toLocaleString('ru-RU')} мс</dd></div>}
            {event.details?.exitCode !== undefined && <div><dt>Код завершения CLI</dt><dd>{event.details.exitCode}</dd></div>}
            {event.details?.mcpTokenMs !== undefined && <div><dt>Получение токена MCP</dt><dd>{event.details.mcpTokenMs.toLocaleString('ru-RU')} мс</dd></div>}
            {event.details?.mcpHttpMs !== undefined && <div><dt>HTTP-запрос к MCP</dt><dd>{event.details.mcpHttpMs.toLocaleString('ru-RU')} мс</dd></div>}
            {event.details?.mcpFailure && <div><dt>Ошибка MCP</dt><dd>{{
              http: 'HTTP-ошибка', transport: 'Ответ не получен', invalid_response: 'Некорректный или неполный ответ',
              rpc: 'JSON-RPC', tool: 'Ошибка инструмента',
            }[event.details.mcpFailure]}{event.details.mcpErrorCode !== undefined && ` ${event.details.mcpErrorCode}`}</dd></div>}
            {event.details?.section && <><dt>Раздел</dt><dd>{event.details.section}</dd></>}
            {event.details?.previousRevision && <><dt>Предыдущая версия</dt><dd>{event.details.previousRevision}</dd></>}
            {event.details?.revision && <><dt>Новая версия</dt><dd>{event.details.revision}</dd></>}
          </dl>{event.action.startsWith('code.') && event.details?.objectIds?.projectId && event.details.chatId && <button type="button" className="secondary" onClick={() => setSelectedCode(event)}>Открыть диалог</button>}</details></td>
        </tr>;
      })}</tbody>
    </table>{!rows.length && <p className="audit-empty" role="status">{data.events.length ? 'По выбранным условиям событий нет.' : 'В журнале пока нет записей.'}</p>}</div>
    {selectedCode && <CodeDialogue key={selectedCode.id} event={selectedCode} request={request} renderHistory={renderHistory} close={() => setSelectedCode(undefined)} />}
    <p className="audit-count" role="status">Показано {rows.length} из {data.events.length}</p>
    {pageError && <p className="inline-error" role="alert">{pageError}</p>}
    {hasOlder && <button type="button" className="secondary" disabled={loadingOlder} onClick={() => void loadOlder()}>
      {loadingOlder ? <><ProgressRing size={15} />Загрузка…</> : <><RefreshCw size={15} aria-hidden="true" />Загрузить предыдущие события</>}
    </button>}
  </div>;
}
