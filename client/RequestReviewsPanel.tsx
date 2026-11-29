import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ExternalLink, Play, RefreshCw, Save } from 'lucide-react';
import {
  reviewDecisions,
  type ReviewDecision,
  type ReviewDialogue,
  type ReviewEntry,
  type ReviewReport,
  type ReviewSettings
} from '../shared/request-review';
import { Select } from './Select';
import { WorkspaceDialog } from './WorkspaceDialog';
import { SettingsSpinner } from './SettingsSpinner';
import type { Request } from './library-upload';

export type ReviewHistory = (chat: ReviewDialogue['chat'], projectId: string, markedId: string) => ReactNode;

const base = '/api/admin/request-reviews';
const periods = [
  { value: '1', label: 'Последние сутки' },
  { value: '7', label: 'Последние 7 дней' },
  { value: '30', label: 'Последние 30 дней' }
];
const intervals = [
  { value: '0', label: 'Только вручную' },
  { value: '15', label: 'Каждые 15 минут' },
  { value: '60', label: 'Каждый час' },
  { value: '360', label: 'Каждые 6 часов' },
  { value: '1440', label: 'Каждые сутки' }
];
const decisions = Object.entries(reviewDecisions).map(([value, label]) => ({ value, label }));
const time = (value: string | number) => new Date(value).toLocaleString('ru-RU');
type Act = (work: () => Promise<unknown>) => Promise<void>;

function ReviewRules({ settings, busy, request, act }: { settings: ReviewSettings; busy: boolean; request: Request; act: Act }) {
  const [instruction, setInstruction] = useState(settings.instruction);
  const [interval, setInterval] = useState(settings.intervalMinutes);
  const id = useId();
  const dirty = instruction.trim() !== settings.instruction || interval !== settings.intervalMinutes;
  return (
    <details className="review-rules" open={settings.revision === 0 || undefined}>
      <summary>Инструкция и расписание</summary>
      <div className="setting-section">
        <label htmlFor={id}>Инструкция проверки</label>
        <textarea
          id={id}
          rows={5}
          maxLength={8000}
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder="Укажите, какие обращения отмечать, какие учитывать исключения и как объяснять причину."
        />
        <p className="help">
          Модель платформы анализирует сохранённые обращения по этим правилам. Проверка не меняет ответы сотрудникам. Личные открытые темы
          Финиста исключены.
        </p>
        <label htmlFor={id + '-interval'}>Периодичность проверки</label>
        <Select
          id={id + '-interval'}
          className="settings-select"
          label="Периодичность проверки"
          options={intervals}
          value={String(interval)}
          onChange={(v) => setInterval(Number(v))}
        />
        <p className="help">Расписание охватывает новые обращения. Для истории запустите проверку выбранного периода вручную.</p>
        <button
          className="primary"
          type="button"
          disabled={busy || !dirty || (!!interval && !instruction.trim())}
          onClick={() =>
            void act(() =>
              request(base + '/settings', {
                method: 'PUT',
                body: JSON.stringify({ instruction, intervalMinutes: interval, revision: settings.revision })
              })
            )
          }
        >
          <Save size={15} />
          Сохранить
        </button>
      </div>
    </details>
  );
}

function ReviewChat({
  id,
  request,
  close,
  renderHistory
}: {
  id: string;
  request: Request;
  close: () => void;
  renderHistory: ReviewHistory;
}) {
  const [data, setData] = useState<ReviewDialogue>();
  const [error, setError] = useState('');
  const current = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    request<ReviewDialogue>(base + '/' + encodeURIComponent(id) + '/dialogue', { signal: controller.signal })
      .then((v) => {
        if (!controller.signal.aborted) setData(v);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [id, request]);
  useEffect(() => {
    if (data) current.current?.querySelector<HTMLElement>('[data-review-target]')?.focus();
  }, [data]);
  return (
    <WorkspaceDialog className="review-chat-dialog" title={data?.chat.title ?? 'Диалог'} close={close}>
      {error ? (
        <p className="inline-error" role="alert">
          {error}
        </p>
      ) : !data ? (
        <SettingsSpinner label="Загрузка диалога…" />
      ) : (
        <>
          <p className="help">{data.project}</p>
          {data.instruction && (
            <details>
              <summary>Инструкция проверки № {data.ruleVersion}</summary>
              <p className="review-rule-text">{data.instruction}</p>
            </details>
          )}
          {data.outcome && (
            <p className="help">
              По отмеченному запросу · CLI {data.outcome.cliCalls ?? 'нет замера'} · MCP {data.outcome.mcpCalls ?? 'нет замера'} · файлов в ответе {data.outcome.files}
            </p>
          )}
          <div ref={current} className="review-chat-history">
            {renderHistory(data.chat, data.projectId, data.targetId)}
          </div>
        </>
      )}
    </WorkspaceDialog>
  );
}

export function RequestReviewsPanel({ request, renderHistory }: { request: Request; renderHistory: ReviewHistory }) {
  const [days, setDays] = useState('7'),
    [employee, setEmployee] = useState(''),
    [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [dialogue, setDialogue] = useState<string>();
  const [result, setResult] = useState<{ query: string; report: ReviewReport }>();
  const query = new URLSearchParams({ days, ...(employee ? { author: employee } : {}), offset: String(offset) }).toString();
  const data = result?.query === query ? result.report : undefined;
  useEffect(() => {
    const controller = new AbortController();
    request<ReviewReport>(base + '?' + query, { signal: controller.signal })
      .then((report) => {
        if (controller.signal.aborted) return;
        if (offset > 0 && offset >= report.total) setOffset(Math.max(0, Math.floor((report.total - 1) / 50) * 50));
        else setResult({ query, report });
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [query, request, refresh, offset]);
  const delay = data?.status.running ? 2000 : data?.settings.intervalMinutes ? 60000 : 0;
  useEffect(() => {
    if (!delay) return;
    const timer = window.setInterval(() => setRefresh((n) => n + 1), delay);
    return () => window.clearInterval(timer);
  }, [delay]);
  async function act(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setRefresh((n) => n + 1);
    }
  }
  function selectEmployee(id: string) {
    setEmployee(id);
    setOffset(0);
  }
  const groups = new Map<string, ReviewEntry[]>();
  for (const entry of data?.entries ?? []) {
    const key = JSON.stringify([entry.chatId, entry.authorId]);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return (
    <div className="audit-panel request-reviews">
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <ReviewRules key={result.report.settings.revision} settings={result.report.settings} busy={busy} request={request} act={act} />
      )}
      {!data ? (
        <>
          {!error && <SettingsSpinner label="Загрузка результатов…" />}
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setError('');
              setRefresh((n) => n + 1);
            }}
          >
            Обновить
          </button>
        </>
      ) : (
        <>
          <div className="review-toolbar">
            <Select
              className="settings-select"
              label="Период проверки и сводки"
              options={periods}
              value={days}
              onChange={(v) => {
                setDays(v);
                setOffset(0);
              }}
            />
            <button
              className="secondary"
              type="button"
              disabled={busy || data.status.running || !data.settings.instruction}
              onClick={() => void act(() => request(base + '/scan', { method: 'POST', body: JSON.stringify({ days: Number(days) }) }))}
            >
              <Play size={15} />
              Проверить период
            </button>
            <button
              className="workspace-icon"
              type="button"
              aria-label="Обновить результаты"
              title="Обновить"
              onClick={() => {
                setError('');
                setRefresh((n) => n + 1);
              }}
            >
              <RefreshCw size={16} />
            </button>
          </div>
          <p className="help" role="status">
            {data.status.running
              ? 'Идёт проверка · обработано ' + data.status.processed
              : data.status.lastAt
                ? 'Последняя проверка · ' + time(data.status.lastAt) + ' · обработано ' + data.status.processed
                : 'Проверок пока не было.'}
            {!data.status.running && data.status.nextAt && ' · Следующая проверка ' + time(data.status.nextAt)}
          </p>
          {data.status.error && (
            <p className="inline-error" role="alert">
              {data.status.error}
            </p>
          )}
          <h3>Сводка по сотрудникам</h3>
          {data.employees.length ? (
            <div className="audit-table-scroll">
              <table className="audit-table">
                <thead>
                  <tr>
                    {['Сотрудник', 'Проверено', 'Отмечено', 'На разборе', 'Штатные', 'Подтверждено'].map((h) => (
                      <th scope="col" key={h}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.employees.map((e) => (
                    <tr key={e.id}>
                      <th scope="row">
                        <button type="button" onClick={() => selectEmployee(e.id)}>
                          {e.name}
                        </button>
                      </th>
                      <td>{e.checked}</td>
                      <td>{e.flagged}</td>
                      <td>{e.pending}</td>
                      <td>{e.normal}</td>
                      <td>{e.confirmed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="help">За этот период нет проверенных обращений.</p>
          )}
          <div className="settings-section-heading">
            <h3>Отмеченные обращения</h3>
            <Select
              className="settings-select"
              label="Сотрудник в результатах"
              options={[
                { value: '', label: 'Все сотрудники' },
                ...data.employees.map((e) => ({ value: e.id, label: e.name })),
                ...(employee && !data.employees.some((e) => e.id === employee) ? [{ value: employee, label: 'Выбранный сотрудник' }] : [])
              ]}
              value={employee}
              onChange={selectEmployee}
            />
          </div>
          {Array.from(groups, ([key, entries]) => (
            <section className="setting-section review-case" key={key}>
              <h4>{entries[0].title}</h4>
              <small>
                {entries[0].author} · {entries[0].project}
              </small>
              {entries.map((e) => (
                <div key={e.id}>
                  <strong>{e.category}</strong>
                  <p>{e.reason}</p>
                  <small>
                    {time(e.createdAt)} · Правила № {e.ruleVersion}
                    {e.reviewer && ' · Решение: ' + e.reviewer}
                  </small>
                  <div className="review-toolbar">
                    <button type="button" className="secondary" onClick={() => setDialogue(e.id)}>
                      <ExternalLink size={15} />
                      Открыть диалог
                    </button>
                    <Select
                      label={'Решение по запросу ' + time(e.createdAt)}
                      className="settings-select"
                      options={decisions}
                      value={e.decision}
                      disabled={busy}
                      onChange={(decision) =>
                        void act(() =>
                          request(base + '/' + e.id, {
                            method: 'PATCH',
                            body: JSON.stringify({ decision: decision as ReviewDecision, previous: e.decision, ruleVersion: e.ruleVersion })
                          })
                        )
                      }
                    />
                  </div>
                </div>
              ))}
            </section>
          ))}
          {!data.total && <p className="help">Отмеченных запросов за выбранный период нет.</p>}
          {data.total > 50 && (
            <div className="review-toolbar">
              <button type="button" className="secondary" disabled={!offset} onClick={() => setOffset((n) => n - 50)}>
                <ArrowLeft size={15} />
                Назад
              </button>
              <span>
                {offset + 1}–{offset + data.entries.length} из {data.total}
              </span>
              <button type="button" className="secondary" disabled={offset + 50 >= data.total} onClick={() => setOffset((n) => n + 50)}>
                Далее
                <ArrowRight size={15} />
              </button>
            </div>
          )}
        </>
      )}
      {dialogue && (
        <ReviewChat key={dialogue} id={dialogue} request={request} renderHistory={renderHistory} close={() => setDialogue(undefined)} />
      )}
    </div>
  );
}
