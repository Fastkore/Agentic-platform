import type { AccessPreview, PreviewChoice, PreviewSelection, PreviewSettings, PreviewTool } from '../shared/access-preview.js';
import type { Credential } from '../shared/types.js';
import { providerForModel } from '../shared/execution-accounts.js';
import { supportsChatImages } from './chat-images.js';
import { projectChatGrantId } from './corporate.js';
import { canAccessProject, erpCredentialPermissions, erpFileWriteAllowed, roleAllowsCodeExecution, internetCredentialPermissions, isErpReadOnly, projectRoleOptions } from './erp-roles.js';
import { BridgeError } from './store.js';
import type { Workspace } from './workspace.js';

interface Connections {
  validSession: (credential: Credential) => boolean;
  erp: (credential: Credential) => { mcpProblem?: string; cliProblem?: string };
  cliConfigured: boolean;
  searchConfigured: boolean;
}

// Evaluate the last known role policy even after logout. Never issue a credential for the preview.
export function previewUserAccess(workspace: Workspace, userId: string, query: PreviewSelection, connections: Connections): AccessPreview {
  const state = workspace.store.state;
  const user = state.security?.users.find(u => u.id === userId && !u.deletedAt);
  if (!user) throw new BridgeError('Сотрудник не найден.', 404);
  const identities = (state.externalIdentities ?? []).filter(i => i.userId === userId).map(identity => {
    const installation = state.sso?.installations?.find(i => i.id === identity.installationId);
    const snapshot = state.sso?.roleSnapshots?.find(s => s.installationId === identity.installationId && s.externalUserId === identity.externalUserId);
    return { id: identity.installationId + '/' + identity.externalUserId, name: installation?.name ?? identity.installationId, installation, identity, snapshot };
  }).sort((a, b) => (b.snapshot?.updatedAt ?? '').localeCompare(a.snapshot?.updatedAt ?? ''));
  const choices: PreviewChoice[] = identities.map(({ id, name, identity }) => ({ id,
    name: identities.some(other => other.id !== id && other.name === name) ? name + ' · ' + identity.externalUserId : name }));
  if (!choices.length || user.role === 'admin' && !user.username.startsWith('sso-')) choices.push({ id: 'local', name: 'Локальный вход' });
  const identityId = query.identity ?? choices[0].id;
  if (!choices.some(i => i.id === identityId)) throw new BridgeError('Связь сотрудника с установкой не найдена.', 404);
  const selected = identities.find(i => i.id === identityId);
  const live = selected && !user.disabled ? state.security?.credentials.filter(c => c.userId === userId && c.source === 'fastkore' && c.kind === 'session' &&
    !c.browserParentId && c.installationId === selected.identity.installationId && c.externalUserId === selected.identity.externalUserId &&
    !!c.expiresAt && Date.parse(c.expiresAt) > Date.now() && connections.validSession(c)).sort((a,b) => b.createdAt.localeCompare(a.createdAt))[0] : undefined;
  const roleContext = live ?? { source: selected ? 'fastkore' as const : 'local' as const, userId,
    installationId: selected?.identity.installationId, externalRoles: selected?.snapshot?.roles };
  const roleNames = projectRoleOptions(state);
  const projects = state.projects.filter(p => !p.deletedAt).map(p => {
    const names = roleNames.filter(r => p.rolePolicy?.roles.some(v => v.installationId === r.installationId && v.roleId === r.roleId)).map(r => r.name);
    const reason = user.disabled ? 'Учётная запись отключена.' : canAccessProject(user, p, roleContext) ? undefined :
      !p.rolePolicy?.roles.length ? 'Проект доступен только администраторам.' :
      names.length ? 'Нужна одна из ролей проекта: ' + names.join(', ') + '.' : 'Нужна назначенная проекту роль Fastkore.';
    return { id: p.id, name: p.name, reason };
  });
  const projectId = query.project ?? (projects.find(p => !p.reason) ?? projects[0])?.id;
  const project = state.projects.find(p => p.id === projectId && !p.deletedAt);
  if (query.project && !project) throw new BridgeError('Проект не найден.', 404);
  const result: AccessPreview = { identities: choices, identityId, roles: roleContext.externalRoles?.map(r => r.name) ?? [],
    observedAt: live?.createdAt ?? selected?.snapshot?.updatedAt, live: !!live, projects, projectId,
    projectReason: projects.find(p => p.id === projectId)?.reason, agents: [], tools: [], folders: [] };
  if (!project) return result;
  const corporate = workspace.corporate;
  const chat = corporate.projectChat(project);
  const profiles = corporate.data.profiles.filter(p => corporate.connection(p, project) || !project.agentPolicy && p.enabled);
  result.agents = [{ id: projectChatGrantId, name: 'Чат проекта', reason: chat.unavailableReason },
    ...profiles.map(p => ({ id: p.id, name: p.name, reason: !p.enabled ? 'Агент выключен.' : corporate.unavailable(p, project) }))];
  const agentId = query.agent ?? projectChatGrantId;
  const agent = result.agents.find(a => a.id === agentId);
  if (!agent) throw new BridgeError('Агент не подключён к проекту.', 404);
  result.agentId = agentId;
  const profile = profiles.find(p => p.id === agentId);
  const capabilities = profile ? corporate.summary(profile, project) : chat;
  const model = capabilities.model || chat.model || state.settings.model;
  result.model = model || undefined;
  const provider = providerForModel(model);
  const folders = workspace.library.policy.previewFolders(project.id, agentId);
  const closed = folders.some(f => !f.reasons.length && f.restricted);
  const isolated = workspace.isolatedCodex;
  const blocked = result.projectReason ?? agent.reason ?? (workspace.executionDisabled ? 'Исполнение отключено на сервере.' :
    selected && !selected.installation?.enabled ? 'Вход из этой установки Fastkore отключён.' :
    closed && provider && provider !== 'codex' ? 'Для закрытых материалов требуется исполнитель Codex.' : undefined);
  result.runReason = blocked;
  const isolatedReason = !isolated ? 'Требуется изолированный исполнитель.' : undefined;
  result.folders = folders.map(({ restricted, ...f }) => ({ ...f, publicLinks: f.publicLinks === undefined ? undefined : !blocked && isolated && !closed && f.publicLinks,
    publicLinkReason: f.publicLinks === undefined ? undefined : blocked ?? isolatedReason ?? (closed ? 'Запрос использует закрытые материалы.' : f.reasons[0] ?? f.publicLinkReason),
    reasons: [...(blocked ? [blocked] : []), ...(isolatedReason ? [isolatedReason] : []), ...f.reasons] }));
  const tools: PreviewTool[] = [];
  function tool(name: string, reason?: string, note?: string, settings?: PreviewSettings) {
    tools.push({ name, reason: blocked ?? reason, note, settings: !blocked && reason ? settings : undefined });
  }
  const profileFilesOff = profile?.toolIds !== undefined && !profile.toolIds.includes('chat-files');
  const files = capabilities.toolIds.includes('chat-files') ? undefined : profileFilesOff
    ? 'Вложения выключены в профиле агента.' : 'Работа с вложениями выключена в настройках этого проекта.';
  const fileSettings = profileFilesOff ? 'profiles' : 'projectAgents';
  tool('Чтение вложений', files, undefined, fileSettings);
  tool('Просмотр изображений', files ?? (!supportsChatImages(provider) ? 'Модель по умолчанию не поддерживает изображения.' : undefined),
    model ? 'Для модели ' + model : 'Поддержка изображений зависит от выбранной модели.');
  const closedReason = closed ? 'Ограничено режимом закрытой библиотеки.' : undefined;
  const write = isolated && selected ? erpFileWriteAllowed(state, roleContext) : state.settings.allowWrite && capabilities.allowWrite;
  tool(isolated ? 'Создание файлов ответа' : 'Запись в папку проекта', files ?? closedReason ?? (!write ? (isolated && selected ? 'Запись файлов отключена разрешениями роли.' : !state.settings.allowWrite ? 'Запись файлов выключена на сервере.' : 'Профилю запрещена запись файлов.') :
    isolated && !workspace.workerFilesAvailable ? 'Каталог файлов исполнителя не подключён.' : undefined), undefined, files ? fileSettings : !write && isolated && selected ? 'roles' : !write && state.settings.allowWrite && profile ? 'profiles' : 'server');
  const codeOff = state.settings.allowCodeExecution === false && !roleAllowsCodeExecution(state, roleContext);
  tool('Исполнение кода', codeOff ? 'Общее исполнение выключено, у роли нет исключения.' : isolated ?
    files ?? closedReason ?? (!write || !workspace.workerFilesAvailable ? 'Для скриптов требуется рабочая папка задания с записью.' : undefined) : undefined,
    'Оболочка и скрипты агента. Доступ к Fastkore проверяется отдельно.', 'server');
  const roles = erpCredentialPermissions(state, roleContext);
  const erp = live && !blocked ? connections.erp(live) : undefined;
  const installation = selected?.installation;
  for (const kind of ['mcp', 'cli'] as const) {
    const label = kind.toUpperCase();
    const configured = installation?.enabled && (kind === 'mcp'
      ? !!installation.mcpUrl && installation.mcpEnabled !== false : installation.cliEnabled !== false && connections.cliConfigured);
    let reason = closedReason ?? isolatedReason;
    if (!reason) {
      if (!capabilities.toolIds.includes('fastkore')) reason = 'ERP отключена у чата.';
      else if (!selected) reason = 'Для доступа к ERP нужен вход из Fastkore.';
      else if (!roles[kind]) reason = label + ' отключён разрешениями роли.';
      else if (!configured) reason = 'Подключение ' + label + ' выключено или не настроено.';
      else if (!live) reason = 'Требуется вход сотрудника из Fastkore.';
      else reason = erp?.[kind === 'mcp' ? 'mcpProblem' : 'cliProblem'];
    }
    const note = selected ? ['Установка ' + (configured ? 'подключена' : 'отключена'), 'Роль ' + (roles[kind] ? 'разрешает' : 'запрещает'),
      isErpReadOnly(state, roleContext) ? 'Только чтение ERP' : 'Доступ к записи проверяет ERP'].join(' · ') : undefined;
    tool('Fastkore ' + label, reason, note, selected && !roles[kind] ? 'roles' : 'fastkore');
  }
  const web = internetCredentialPermissions(state, roleContext);
  for (const [name, enabled] of [['Поиск в интернете', web.search], ['Чтение веб-страниц', web.read], ['Внешние HTTP-запросы', web.requests]] as const) {
    tool(name, closedReason ?? isolatedReason ?? (!enabled ? 'Разрешение выключено у ролей сотрудника.' :
      name === 'Поиск в интернете' && !connections.searchConfigured ? 'Исполнитель поиска не подключён.' : undefined), undefined, enabled ? 'server' : 'roles');
  }
  tool('Публичные ссылки', closedReason ?? isolatedReason ?? (result.folders.some(f => f.publicLinks) ? undefined :
    'Нужна назначенная внешняя папка с разрешённой публикацией и режимом «Короткие цитаты».'), undefined, 'library');
  result.tools = tools;
  return result;
}
