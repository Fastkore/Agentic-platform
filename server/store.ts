import { readFile, writeFile } from 'node:fs/promises';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Attachment, AuditEvent, Chat, ProjectAgentPolicy, ProjectRolePolicy, Run, State } from '../shared/types.js';
import { assistantProjectId } from '../shared/types.js';
import { DEFAULT_AGENT_INSTRUCTIONS } from '../shared/agent-instructions.js';
import type { PersonalInstructions, WorkNote } from '../shared/personal-instructions.js';
import { migrateFastkoreChatBindings } from './fastkore-chat.js';
import { parseFastkoreContext } from '../shared/fastkore-context.js';
import { RequestReviewStore } from './request-review-store.js';
import { AdminChatIndex } from './admin-chat-index.js';
import { ConversationIndex } from './conversation-index.js';
import { AuditJournal, auditPageSize, compareAudit, publishAudit, type AuditCursor, type NewAuditEvent } from './audit-journal.js';
import { validExecutionConcurrency } from './execution-concurrency.js';

export class BridgeError extends Error { constructor(message: string, public statusCode = 400) { super(message); } }
export function redact(text: string) { return text.replace(/\bfkap1\.[a-f0-9-]{36}\.[A-Za-z0-9_-]+\b/gi, '[REDACTED]').replace(/\b(?:fku[ag]1|fkct1)\.[A-Za-z0-9._-]+/gi, '[REDACTED]').replace(/\b(?:sk-|ccb_[ks]_)[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]').replace(/(Bearer\s+)[^\s"']+/gi, '$1[REDACTED]').replace(/((?:access_token|refresh_token|api_key|authorization|password|delegation|grant|login_challenge|ticket|pairing_code|pairingCode|connectionKey|erp_key_verifier|erpKeyVerifier|__Host-bridge_sso_start|__Host-bridge_session)["'\s:=]+)[^\s,"';}&]+/gi, '$1[REDACTED]'); }
type AccessState = Pick<State, 'security' | 'externalIdentities' | 'sso'>;
export type AccessDraft = AccessState & { recoveryJob?: {runId: string; oldCredentialId: string; newCredentialId: string}; projectRolePolicies?: Map<string, ProjectRolePolicy>; projectAgentPolicies?: Map<string, ProjectAgentPolicy> };
const empty = (): State => ({ schemaVersion: 1, settings: { cliPath: '', allowWrite: false, includePreviews: true, model: '', agentInstructions: DEFAULT_AGENT_INSTRUCTIONS }, projects: [], assistant: { chats: [], attachments: [] }, runs: [], jobs: [] });
type Row = { id: string; parent: string; payload: string };
type ChatFileDeletion = { projectId: string; file: Attachment };
const tables = ['projects', 'chats', 'messages', 'attachments', 'runs', 'jobs'] as const;
type Table = typeof tables[number];
type Rows = Map<Table, Map<string, { parent: string; position: number; payload: string }>>;
const auditRetentionMs = 7 * 86_400_000;
const recentAudit = (events: AuditEvent[]) => {
  const cutoff = Date.now() - auditRetentionMs;
  return events.filter(event => Date.parse(event.createdAt) > cutoff);
};

/** Single-process durable repository. Related changes commit in one SQLite transaction. */
export class Store {
  state: State;
  warning?: string;
  readonly file: string;
  readonly legacyFile: string;
  private readonly db: DatabaseSync;
  private queue: Promise<void> = Promise.resolve();
  private auditExpiry?: ReturnType<typeof setTimeout>;
  private closed = false;
  private committed: Rows = new Map();
  private identities = new Map<string, NonNullable<State['externalIdentities']>[number]>();
  readonly requestReviews: RequestReviewStore;
  readonly adminChats: AdminChatIndex;
  readonly conversations: ConversationIndex;
  private readonly detailedAudit: AuditJournal;
  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.file = path.join(root, 'state.sqlite'); this.legacyFile = path.join(root, 'state.json');
    let legacy: State | undefined;
    const existed = existsSync(this.file);
    if (!existed && existsSync(this.legacyFile)) {
      try { legacy = this.readLegacy(this.legacyFile); }
      catch {
        try { legacy = this.readLegacy(this.legacyFile + '.bak'); this.warning = 'История перенесена из резервной копии JSON.'; }
        catch { throw new BridgeError('История JSON повреждена. Исходные файлы сохранены; автоматический перенос остановлен.', 500); }
      }
      copyFileSync(this.legacyFile, this.legacyFile + '.pre-sqlite-' + Date.now());
    }
    this.db = new DatabaseSync(this.file);
    try {
      chmodSync(this.file, 0o600);
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
      const version = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
      if (version.user_version > 2) throw new Error('Unsupported database version');
      this.db.exec('CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);');
      this.db.exec('CREATE TABLE IF NOT EXISTS external_identities (installation_id TEXT NOT NULL, external_user_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY(installation_id,external_user_id));');
      this.db.exec('CREATE TABLE IF NOT EXISTS launch_ticket_uses (hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);');
      this.db.exec('CREATE TABLE IF NOT EXISTS chat_file_deletions (project_id TEXT NOT NULL, file_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(project_id,file_id));');
      this.db.exec('CREATE TABLE IF NOT EXISTS personal_instructions (user_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)));');
      this.detailedAudit = new AuditJournal(this.db);
      for (const table of tables) this.db.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, parent TEXT NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload))); CREATE INDEX IF NOT EXISTS ${table}_parent ON ${table}(parent,position);`);
      this.requestReviews = new RequestReviewStore(this.db);
      this.adminChats = new AdminChatIndex(this.db);
      this.conversations = new ConversationIndex(this.db);
      this.db.exec('PRAGMA user_version=2;');
      for (const table of tables) {
        const rows = this.db.prepare(`SELECT id,parent,position,payload FROM ${table}`).all() as (Row & { position: number })[];
        this.committed.set(table, new Map(rows.map(({ id, ...row }) => [id, row])));
      }
      for (const { installation_id, external_user_id, user_id } of this.db.prepare('SELECT * FROM external_identities').all() as {
        installation_id: string; external_user_id: string; user_id: string;
      }[]) {
        this.identities.set(JSON.stringify([installation_id, external_user_id]), {
          installationId: installation_id, externalUserId: external_user_id, userId: user_id,
        });
      }
      const initialized = this.db.prepare("SELECT value FROM metadata WHERE key='settings'").get();
      if (!initialized && existed && existsSync(this.legacyFile)) {
        try { legacy = this.readLegacy(this.legacyFile); } catch { legacy = this.readLegacy(this.legacyFile + '.bak'); }
      }
      this.state = initialized ? this.load() : legacy ?? empty();
      const concurrency: unknown = this.state.settings.executionConcurrency;
      const total = concurrency && typeof concurrency === 'object' && 'total' in concurrency ? concurrency.total : concurrency;
      if (validExecutionConcurrency(total)) this.state.settings.executionConcurrency = total;
      else delete this.state.settings.executionConcurrency;
      this.state.settings.model ??= '';
      this.state.settings.reasoningEffort ??= 'high';
      this.state.settings.agentInstructions ??= DEFAULT_AGENT_INSTRUCTIONS;
      // Upgrade shipped defaults while preserving instructions edited by the administrator.
      const savedRulesHash = createHash('sha256').update(this.state.settings.agentInstructions).digest('hex');
      if (savedRulesHash === 'dc115a1083c129e67fae674739f05bffbb343be3b158b6d538366cf3e6993b86' ||
          savedRulesHash === 'e123671cb8ce4a4ccdb86df5c3aec1638623c7c09d60275a625af2bdfd5529de') {
        this.state.settings.agentInstructions = DEFAULT_AGENT_INSTRUCTIONS;
      }
      this.state.jobs ??= [];
      this.state.assistant ??= { chats: [], attachments: [] };
      for (const run of this.state.runs) if (run.status === 'running' || run.status === 'queued' && run.steeringTo) {
        run.status = 'interrupted'; run.progress = 'Выполнение прервано остановкой сервера'; run.completedAt = new Date().toISOString();
        run.canSteer = undefined; run.steeringTo = undefined;
        run.tool = undefined; run.toolContext = undefined;
        run.response = undefined;
      }
      for (const chat of [...this.state.projects.flatMap(project => project.chats), ...this.state.assistant.chats])
        for (const message of chat.messages) if (message.status === 'running') {
          message.status = 'interrupted';
          chat.sessionId = undefined;
          chat.historyReplayPending = true;
        }
      migrateFastkoreChatBindings(this.state);
      for (const job of this.state.jobs) if (job.fastkoreContext) job.fastkoreContext = parseFastkoreContext(job.fastkoreContext) ?? undefined;
      const queued = new Set(this.state.runs.filter(run => run.status === 'queued').map(run => run.id));
      this.state.jobs = this.state.jobs.filter(job => queued.has(job.runId));
      this.commit(this.state);
    } catch {
      this.db.close();
      throw new BridgeError('Не удалось открыть базу SQLite. Файлы сохранены. Проверьте резервную копию и версию приложения.', 500);
    }
  }
  private readLegacy(file: string): State {
    const state = JSON.parse(readFileSync(file, 'utf8')) as State;
    if (state.schemaVersion !== 1 || !state.settings || !Array.isArray(state.projects) || !Array.isArray(state.runs)
      || state.projects.some(p => !p.id || !p.directory || !Array.isArray(p.chats) || !Array.isArray(p.attachments)
        || p.chats.some(c => !c.id || !Array.isArray(c.messages)))) throw new Error('Invalid state');
    return state;
  }
  private load(): State {
    const meta = new Map((this.db.prepare('SELECT key,value FROM metadata').all() as { key: string; value: string }[]).map(r => [r.key, JSON.parse(r.value)]));
    const rows = (table: typeof tables[number]) => this.db.prepare(`SELECT id,parent,payload FROM ${table} ORDER BY position`).all() as Row[];
    const projects = rows('projects').map(r => ({ ...JSON.parse(r.payload), chats: [], attachments: [] })) as State['projects'];
    const assistant: NonNullable<State['assistant']> = { chats: [], attachments: [], settings: meta.get('assistant_settings') };
    const byProject = new Map(projects.map(p => [p.id, p]));
    const byChat = new Map<string, State['projects'][number]['chats'][number]>();
    for (const r of rows('chats')) {
      const chat = { ...JSON.parse(r.payload), messages: [] };
      if (r.parent === assistantProjectId) assistant.chats.push(chat);
      else byProject.get(r.parent)!.chats.push(chat);
      byChat.set(r.id, chat);
    }
    for (const r of rows('messages')) byChat.get(r.parent)!.messages.push(JSON.parse(r.payload));
    for (const r of rows('attachments')) {
      if (r.parent === assistantProjectId) assistant.attachments.push(JSON.parse(r.payload));
      else byProject.get(r.parent)!.attachments.push(JSON.parse(r.payload));
    }
    const externalIdentities = (this.db.prepare('SELECT installation_id,external_user_id,user_id FROM external_identities ORDER BY installation_id,external_user_id').all() as { installation_id: string; external_user_id: string; user_id: string }[]).map(r => ({ installationId: r.installation_id, externalUserId: r.external_user_id, userId: r.user_id }));
    return { schemaVersion: 1, settings: meta.get('settings'), security: meta.get('security'), corporate: meta.get('corporate'), sso: meta.get('sso'), externalIdentities, projects, assistant, runs: rows('runs').map(r => JSON.parse(r.payload)), jobs: rows('jobs').map(r => JSON.parse(r.payload)) };
  }
  private snapshotRows(snapshot: State): Rows {
    const rows: Rows = new Map(tables.map(table => [table, new Map()]));
    const put = (table: Table, id: string, parent: string, position: number, value: unknown) => {
      const target = rows.get(table)!;
      if (target.has(id)) throw new Error(`Duplicate ID in ${table}`);
      target.set(id, { parent, position, payload: JSON.stringify(value) });
    };
    snapshot.projects.forEach((project, pi) => {
      const { chats, attachments, ...record } = project;
      put('projects', project.id, '', pi, record);
      chats.forEach((chat, ci) => {
        const { messages, ...record } = chat;
        put('chats', chat.id, project.id, ci, record);
        messages.forEach((message, mi) => put('messages', message.id, chat.id, mi, message));
      });
      attachments.forEach((file, ai) => put('attachments', file.id, project.id, ai, file));
    });
    snapshot.assistant?.chats.forEach((chat, ci) => {
      const { messages, ...record } = chat;
      put('chats', chat.id, assistantProjectId, ci, record);
      messages.forEach((message, mi) => put('messages', message.id, chat.id, mi, message));
    });
    snapshot.assistant?.attachments.forEach((file, ai) => put('attachments', file.id, assistantProjectId, ai, file));
    snapshot.runs.forEach((run, i) => put('runs', run.id, run.chatId ?? '', i, run));
    snapshot.jobs?.forEach((job, i) => put('jobs', job.runId, '', i, job));
    return rows;
  }
  private commit(snapshot: State, fileDeletions: ChatFileDeletion[] = [], rows = this.snapshotRows(snapshot), partial = false, finishedJob?: string) {
    const security = snapshot.security;
    const audit = security && recentAudit(security.audit);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const putMeta = this.db.prepare('INSERT INTO metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value');
      if (!partial) putMeta.run('settings', JSON.stringify(snapshot.settings));
      if (security) putMeta.run('security', JSON.stringify({ ...security, audit }));
      if (!partial && snapshot.corporate) putMeta.run('corporate', JSON.stringify(snapshot.corporate));
      if (!partial && snapshot.assistant?.settings) putMeta.run('assistant_settings', JSON.stringify(snapshot.assistant.settings));
      if (snapshot.sso) putMeta.run('sso', JSON.stringify(snapshot.sso));
      const identities = new Map<string, NonNullable<State['externalIdentities']>[number]>();
      const identity = this.db.prepare('INSERT INTO external_identities(installation_id,external_user_id,user_id) VALUES(?,?,?) ON CONFLICT(installation_id,external_user_id) DO UPDATE SET user_id=excluded.user_id');
      const deleteIdentity = this.db.prepare('DELETE FROM external_identities WHERE installation_id=? AND external_user_id=?');
      for (const value of snapshot.externalIdentities ?? []) {
        const key = JSON.stringify([value.installationId, value.externalUserId]);
        if (identities.has(key)) throw new Error('Duplicate external identity');
        identities.set(key, { ...value });
        if (this.identities.get(key)?.userId !== value.userId) identity.run(value.installationId, value.externalUserId, value.userId);
      }
      for (const [key, value] of this.identities) if (!identities.has(key)) deleteIdentity.run(value.installationId, value.externalUserId);
      for (const [table, next] of rows) {
        const previous = this.committed.get(table)!;
        const put = this.db.prepare(`INSERT INTO ${table}(id,parent,position,payload) VALUES(?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET parent=excluded.parent,position=excluded.position,payload=excluded.payload`);
        const remove = this.db.prepare(`DELETE FROM ${table} WHERE id=?`);
        for (const [id, row] of next) {
          const old = previous.get(id);
          if (old?.parent !== row.parent || old.position !== row.position || old.payload !== row.payload) put.run(id, row.parent, row.position, row.payload);
        }
        if (!partial) for (const id of previous.keys()) if (!next.has(id)) remove.run(id);
      }
      if (finishedJob) this.db.prepare('DELETE FROM jobs WHERE id=?').run(finishedJob);
      if (fileDeletions.length) {
        const enqueue = this.db.prepare('INSERT OR IGNORE INTO chat_file_deletions(project_id,file_id,payload) VALUES(?,?,?)');
        for (const { projectId, file } of fileDeletions) enqueue.run(projectId, file.id, JSON.stringify(file));
      }
      this.db.exec('COMMIT');
      this.identities = identities;
      for (const [table, next] of rows) {
        if (!partial) this.committed.set(table, next);
        else for (const [id, row] of next) this.committed.get(table)!.set(id, row);
      }
      if (finishedJob) this.committed.get('jobs')!.delete(finishedJob);
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    if (security && audit) {
      security.audit = audit;
      this.scheduleAuditExpiry(audit);
    }
  }
  saveRun(run: Run, chat?: Chat, messageRunId = run.id) {
    if (this.closed) return Promise.reject(new BridgeError('Хранилище закрыто.', 503));
    const rows: Rows = new Map();
    const put = (table: Table, id: string, parent: string, position: number, value: unknown) => {
      if (!rows.has(table)) rows.set(table, new Map());
      rows.get(table)!.set(id, { parent, position, payload: JSON.stringify(value) });
    };
    const position = this.state.runs.indexOf(run);
    put('runs', run.id, run.chatId ?? '', position, run);
    const job = this.state.jobs?.find(item => item.runId === run.id);
    if (job) put('jobs', run.id, '', position, job);
    if (chat && run.projectId) {
      const { messages, ...record } = chat;
      const container = run.projectId === assistantProjectId ? this.state.assistant! : this.state.projects.find(item => item.id === run.projectId)!;
      put('chats', chat.id, run.projectId, container.chats.indexOf(chat), record);
      // New messages for this run are appended and remain at stable positions.
      for (let i = messages.length - 1; i >= 0 && messages[i].runId === messageRunId; i--) {
        put('messages', messages[i].id, chat.id, i, messages[i]);
      }
    }
    const save = this.queue.then(() => this.commit(this.state, [], rows, true, job ? undefined : run.id));
    this.queue = save.catch(() => {});
    return save;
  }
  recordAudit(input: NewAuditEvent) {
    this.detailedAudit.prune();
    publishAudit(this.detailedAudit.insert(input));
  }
  auditEvents(before?: AuditCursor, additional: AuditEvent[] = []) {
    const legacy = recentAudit(this.state.security?.audit ?? []).filter(event => !before || Date.parse(event.createdAt) < before.at ||
      Date.parse(event.createdAt) === before.at && event.id < before.id);
    return [...legacy, ...this.detailedAudit.page(before), ...additional].sort(compareAudit).slice(0, auditPageSize);
  }
  private scheduleAuditExpiry(events: AuditEvent[], retryDelay = 0) {
    clearTimeout(this.auditExpiry);
    if (!events.length) return;
    const oldest = events.reduce((min, event) => Math.min(min, Date.parse(event.createdAt)), Infinity);
    const delay = Math.min(auditRetentionMs, Math.max(1, retryDelay, oldest + auditRetentionMs - Date.now()));
    this.auditExpiry = setTimeout(() => {
      const expiry = this.queue.then(() => {
        const security = this.state.security;
        if (!security) return;
        const audit = recentAudit(security.audit);
        if (audit.length !== security.audit.length) {
          this.db.prepare("UPDATE metadata SET value = json_set(value, '$.audit', json(?)) WHERE key = 'security'").run(JSON.stringify(audit));
          security.audit = audit;
        }
        this.scheduleAuditExpiry(audit);
      });
      this.queue = expiry.catch(error => {
        void this.log('audit', (error as Error).message);
        this.scheduleAuditExpiry(this.state.security?.audit ?? [], 60_000);
      });
    }, delay).unref();
  }
  save({ audit, fileDeletions }: { audit?: AuditEvent; fileDeletions?: ChatFileDeletion[] } = {}): Promise<void> {
    if (this.closed) return Promise.reject(new BridgeError('Хранилище закрыто.', 503));
    let rows: Rows;
    try { rows = this.snapshotRows(this.state); } catch (error) { return Promise.reject(error); }
    const { settings, corporate, assistantSettings } = structuredClone({ settings: this.state.settings, corporate: this.state.corporate, assistantSettings: this.state.assistant?.settings });
    // Access transactions queued ahead of this write may have published new credentials.
    const save = this.queue.then(() => {
      for (const project of this.state.projects) {
        const row = rows.get('projects')!.get(project.id);
        if (!row) continue;
        const payload = JSON.parse(row.payload);
        payload.rolePolicy = project.rolePolicy;
        payload.agentPolicy = project.agentPolicy;
        row.payload = JSON.stringify(payload);
      }
      const access = this.accessState();
      const security = audit && access.security ? { ...access.security, audit: [audit, ...access.security.audit].slice(0, 1000) } : access.security;
      const assistant = this.state.assistant ? { ...this.state.assistant, settings: assistantSettings } : undefined;
      this.commit({ ...this.state, settings, corporate, assistant, ...access, security }, fileDeletions, rows);
      if (audit && access.security && security) access.security.audit = security.audit;
    });
    this.queue = save.catch(() => {}); return save;
  }
  pendingChatFileDeletions(): ChatFileDeletion[] {
    const rows = this.db.prepare('SELECT project_id,payload FROM chat_file_deletions').all() as { project_id: string; payload: string }[];
    return rows.map(row => ({ projectId: row.project_id, file: JSON.parse(row.payload) }));
  }
  personalInstructions(userId: string): PersonalInstructions {
    const row = this.db.prepare('SELECT revision,payload FROM personal_instructions WHERE user_id=?').get(userId) as
      { revision: number; payload: string } | undefined;
    return row ? { ...JSON.parse(row.payload), revision: row.revision } : { text: '', autoInstructions: true, notes: [], revision: 0 };
  }
  personalInstructionAuthors() {
    return (this.db.prepare('SELECT user_id FROM personal_instructions').all() as { user_id: string }[]).map(row => row.user_id);
  }
  sharedInstructionNotes(userId: string, roleId: string | undefined): { authorId: string; note: WorkNote }[] {
    if (!roleId) return [];
    const rows = this.db.prepare(`
      SELECT user_id, note.value AS payload
      FROM personal_instructions, json_each(personal_instructions.payload, '$.notes') AS note
      WHERE user_id <> ? AND (json_extract(note.value, '$.common') = 1 OR json_extract(note.value, '$.roleId') = ?)
      ORDER BY user_id, note.key
    `).all(userId, roleId) as { user_id: string; payload: string }[];
    return rows.map(row => ({ authorId: row.user_id, note: JSON.parse(row.payload) }));
  }
  savePersonalInstructions(userId: string, value: PersonalInstructions): PersonalInstructions {
    const { revision, ...document } = value;
    const payload = JSON.stringify(document);
    const saved = revision === 0
      ? this.db.prepare('INSERT OR IGNORE INTO personal_instructions(user_id,revision,payload) VALUES(?,1,?)').run(userId, payload)
      : this.db.prepare('UPDATE personal_instructions SET revision=revision+1,payload=? WHERE user_id=? AND revision=?').run(payload, userId, revision);
    if (!saved.changes) throw new BridgeError('Инструкции изменились. Откройте актуальную версию и повторите правку.', 409);
    return { ...document, revision: revision + 1 };
  }
  finishChatFileDeletion(projectId: string, fileId: string) {
    this.db.prepare('DELETE FROM chat_file_deletions WHERE project_id=? AND file_id=?').run(projectId, fileId);
  }
  private accessState(): AccessState {
    const { security, externalIdentities, sso } = this.state;
    return { security, externalIdentities, sso };
  }
  changeAccess<T>(change: (draft: AccessDraft) => T): Promise<T> {
    if (this.closed) return Promise.reject(new BridgeError('Хранилище закрыто.', 503));
    const save = this.queue.then(() => {
      const draft: AccessDraft = structuredClone(this.accessState());
      const result = change(draft);
      const { projectRolePolicies, projectAgentPolicies, recoveryJob, ...updatedAccess } = draft;
      const projects: Rows = new Map();
      if (projectRolePolicies?.size || projectAgentPolicies?.size) {
        const changed = new Map<string, { parent: string; position: number; payload: string }>();
        for (const project of this.state.projects) {
          if (!projectRolePolicies?.has(project.id) && !projectAgentPolicies?.has(project.id)) continue;
          const existing = this.committed.get('projects')!.get(project.id);
          if (!existing) throw new BridgeError('Проект ещё не сохранён.', 409);
          const record = JSON.parse(existing.payload);
          record.rolePolicy = projectRolePolicies?.get(project.id) ?? project.rolePolicy;
          record.agentPolicy = projectAgentPolicies?.get(project.id) ?? project.agentPolicy;
          changed.set(project.id, { ...existing, payload: JSON.stringify(record) });
        }
        projects.set('projects', changed);
      }
      const job = recoveryJob && this.state.jobs?.find(item => item.runId === recoveryJob.runId && item.credentialId === recoveryJob.oldCredentialId);
      if (recoveryJob && job) {
        const row = this.committed.get('jobs')?.get(job.runId);
        if (!row) throw new BridgeError('Задание уже завершено.', 409);
        projects.set('jobs', new Map([[job.runId, { ...row, payload: JSON.stringify({ ...job, credentialId: recoveryJob.newCredentialId }) }]]));
      }
      this.commit({ ...this.state, ...updatedAccess }, [], projects, true);
      if (job && recoveryJob) job.credentialId = recoveryJob.newCredentialId;
      for (const project of this.state.projects) {
        if (projectRolePolicies?.has(project.id)) project.rolePolicy = projectRolePolicies.get(project.id);
        if (projectAgentPolicies?.has(project.id)) project.agentPolicy = projectAgentPolicies.get(project.id);
      }
      if (this.state.security && draft.security) Object.assign(this.state.security, draft.security);
      else this.state.security = draft.security;
      this.state.externalIdentities = draft.externalIdentities;
      this.state.sso = draft.sso;
      return result;
    });
    this.queue = save.then(() => {}, () => {});
    return save;
  }
  /** Claim before the network call: an uncertain exchange requires a fresh ERP ticket. */
  claimLaunchTicket(hash: string) {
    const now = Date.now();
    this.db.prepare('DELETE FROM launch_ticket_uses WHERE expires_at <= ?').run(now);
    const count = this.db.prepare('SELECT count(*) AS count FROM launch_ticket_uses').get() as { count: number };
    if (count.count >= 10000) throw new BridgeError('Слишком много обменов. Повторите позже.', 429);
    return this.db.prepare('INSERT OR IGNORE INTO launch_ticket_uses(hash,expires_at) VALUES(?,?)').run(hash, now + 5 * 60_000).changes === 1;
  }
  async close() { if (this.closed) return; await this.queue; this.closed = true; clearTimeout(this.auditExpiry); this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); this.db.close(); }
  async log(category: string, message: string) {
    const file = path.join(this.root, 'diagnostics.log');
    try { const old = await readFile(file, 'utf8').catch(() => ''); await writeFile(file, (old + `${new Date().toISOString()} [${category}] ${redact(message)}\n`).slice(-64_000), { mode: 0o600 }); }
    catch { /* Diagnostics must not interrupt a conversation. */ }
  }
}
