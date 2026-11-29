import { useEffect, useId, useState } from 'react';
import { ArrowRight, Check, RefreshCw } from 'lucide-react';
import type { AccessPreview, PreviewChoice, PreviewSelection, PreviewSettings } from '../shared/access-preview';
import type { TeamUser } from '../shared/types';
import { Select } from './Select';
import { SettingsSpinner } from './SettingsSpinner';
import { WorkspaceDialog } from './WorkspaceDialog';
import type { Request } from './library-upload';

export interface MatrixTarget { profileId: string; folderId: string }
export type OpenAccessMatrix = (projectId: string, target: MatrixTarget) => void;

const settingsLabels: Record<PreviewSettings, string> = { roles: 'Роли', fastkore: 'Вход из Fastkore', server: 'Сервер и AI', library: 'Библиотеки', profiles: 'Агенты', projectAgents: 'Агенты проекта', projectRoles: 'Роли проекта' };
export type OpenPreviewSettings = (section: PreviewSettings, projectId?: string, profileId?: string) => void;

export function AccessPreviewDialog({ users, initialUser, request, close, openMatrix, openSettings }: {
  users: TeamUser[]; initialUser: string; request: Request; close: () => void; openMatrix: OpenAccessMatrix; openSettings: OpenPreviewSettings;
}) {
  const [userId, setUser] = useState(initialUser);
  const [selection, setSelection] = useState<PreviewSelection>({});
  const [revision, setRevision] = useState(0);
  const [reply, setReply] = useState<{ key: string; userId: string; data: AccessPreview }>();
  const [failure, setFailure] = useState<{ key: string; message: string }>();
  const id = useId();
  const route = '/api/admin/users/' + encodeURIComponent(userId) + '/access-preview?' + new URLSearchParams({ ...selection });
  const key = route + '#' + revision;
  useEffect(() => {
    const controller = new AbortController();
    void request<AccessPreview>(route, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setReply({ key, userId, data });
    }).catch(error => { if (!controller.signal.aborted) setFailure({ key, message: error.message }); });
    return () => controller.abort();
  }, [request, route, key, userId]);
  const data = reply?.key === key ? reply.data : undefined;
  const prior = reply?.userId === userId ? reply.data : undefined;
  const sameIdentity = prior && (!selection.identity || selection.identity === prior.identityId);
  const sameProject = sameIdentity && (!selection.project || selection.project === prior.projectId);
  const error = failure?.key === key ? failure.message : undefined;
  function field(label: string, options: PreviewChoice[], value: string, choose: (value: string) => void) {
    const fieldId = id + label;
    return <label htmlFor={fieldId}>{label}<Select id={fieldId} label={label} className="settings-select" value={value}
      options={options.map(o => ({ value: o.id, label: o.name, detail: o.reason }))} onChange={choose} /></label>;
  }
  return <WorkspaceDialog title="Проверить доступ" className="access-preview-dialog" close={close}>
    <div className="access-preview-body">
      <div className="access-preview-fields">
        {field('Сотрудник', users, userId, value => { setUser(value); setSelection({}); })}
        {prior && prior.identities.length > 1 && field('Вход', prior.identities, selection.identity ?? prior.identityId, identity => setSelection({ identity }))}
        {field('Проект', sameIdentity ? prior.projects : [], selection.project ?? prior?.projectId ?? '', project =>
          setSelection({ identity: prior!.identityId, project }))}
        {field('Кто отвечает', sameProject ? prior.agents : [], selection.agent ?? (sameProject ? prior.agentId : '') ?? '', agent =>
          setSelection({ identity: prior!.identityId, project: prior!.projectId!, agent }))}
      </div>
      <div className="access-preview-meta">
        {data && <p className="help">{data.identities.find(i => i.id === data.identityId)?.name}
          {data.identityId !== 'local' && <> · {data.roles.join(', ') || 'Роли не переданы'} · {data.live ? 'Действующий сеанс' : 'По последним данным о ролях'}
          {data.observedAt && ' · ' + new Date(data.observedAt).toLocaleString('ru-RU')}</>}</p>}
        <button type="button" className="secondary" onClick={() => setRevision(n => n + 1)}><RefreshCw size={15} />Обновить</button>
      </div>
      {error ? <p role="alert" className="inline-error">{error}</p> : !data ? <SettingsSpinner label="Проверка доступа…" /> : <>
        <p role="status">{!data.projectId ? 'Проектов пока нет.' : data.runReason ?? (data.identityId !== 'local' && !data.live ? 'Проект доступен по последним ролям. Для работы нужен вход из Fastkore.' : 'Проект доступен. По настройкам агент может отвечать.')}
          {data.projectId && ' Доступных библиотек: ' + data.folders.filter(f => !f.reasons.length).length + ' из ' + data.folders.length + '.'}</p>
        {data.projectReason && !users.find(u => u.id === userId)?.disabled && <button type="button" className="secondary" onClick={() => openSettings('projectRoles', data.projectId)}>Открыть роли проекта</button>}
        {data.projectId && <>
          <section className="setting-section"><h3>Библиотеки проекта</h3>
            {data.folders.length ? <ul className="access-preview-list">{data.folders.map(f => <li key={f.id}>
              <strong>{f.name}</strong>
              <span>{f.reasons.length ? f.reasons.join(' · ') : f.outputPolicy === 'excerpts_allowed' ? 'Короткие цитаты' : 'Только объяснение'}</span>
              <small>В индексе папки {f.indexed} из {f.files}{f.assignedFiles !== undefined && ' · Назначено файлов: ' + f.assignedFiles}
                {f.publicLinks !== undefined && ' · Публичные ссылки ' + (f.publicLinks ? 'доступны' : 'недоступны')}</small>
              <details><summary>Почему?</summary>{f.publicLinkReason && <p>{f.publicLinkReason}</p>}<p>{data.projectReason ?? 'Сотрудник имеет доступ к проекту.'} {data.agents.find(a => a.id === data.agentId)?.reason ??
                'Профиль доступен в проекте.'} {f.reasons.length ? f.reasons.filter(r => r !== data.projectReason).join(' · ') : 'Папка подключена, назначена и имеет готовые материалы.'}</p>
                <button type="button" className="secondary" onClick={() => openMatrix(data.projectId!, { profileId: data.agentId!, folderId: f.id })}>
                  <ArrowRight size={15} />Открыть доступ к материалам</button>
              </details>
            </li>)}</ul> : <p className="help">Библиотеки не подключены.</p>}
          </section>
          <section className="setting-section"><h3>Инструменты</h3><ul className="access-preview-list">{data.tools.map(t => <li key={t.name}>
            <strong>{t.name}</strong><span>{t.reason ?? <><Check size={14} aria-hidden="true" /> Разрешено настройками</>}</span>
            {(t.note || t.settings) && <small>{t.note}{t.settings && <button type="button" className="access-preview-link" onClick={() => openSettings(t.settings!, data.projectId, data.agentId)}>Настройки → {settingsLabels[t.settings]}</button>}</small>}
          </li>)}</ul></section>
        </>}
      </>}
    </div>
  </WorkspaceDialog>;
}
