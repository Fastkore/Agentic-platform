import { BridgeError } from '../store.js';
import type { FridaDevice, LibrarySemanticStatus } from '../../shared/library.js';
import type { CodexTools } from '../codex-tools.js';
import type { LibraryStorageConfig } from './blob-store.js';
import { LibraryIndexer } from './indexer.js';
import { LibraryPolicy, type PlatformDirectory, type RunLibraryScope } from './policy.js';
import { LibraryReader } from './reader.js';
import { SemanticLibrary } from './semantic.js';
import { LibraryRegistry, libraryLimitsFromEnv, type LibraryLimits } from './registry.js';
import { libraryInstructions, publicationProblems, RunReadLog, withLibrary } from './tools.js';

/** Facade of the project library, owned by the workspace. */
export class ProjectLibrary {
  readonly registry: LibraryRegistry;
  readonly policy: LibraryPolicy;
  readonly reader: LibraryReader;
  semantic?: SemanticLibrary;
  private readonly semanticEndpoint = process.env.BRIDGE_LIBRARY_FRIDA_URL;
  private semanticChange = Promise.resolve();
  private semanticDevice: FridaDevice = 'auto';
  readonly indexer: LibraryIndexer;
  private started = false;
  private syncTimer?: ReturnType<typeof setInterval>;
  private collector?: ReturnType<typeof setInterval>;
  constructor(root: string, storage: LibraryStorageConfig, directory: PlatformDirectory, limits: LibraryLimits = libraryLimitsFromEnv()) {
    this.registry = new LibraryRegistry(root, storage, limits);
    this.registry.projectName = id => directory.projectName(id);
    this.registry.canSeeProject = (actor, projectId) => directory.projectExists(projectId) && (actor.admin || directory.canAccessProject(actor.id, projectId, actor.credentialId));
    this.policy = new LibraryPolicy(this.registry, directory);
    this.reader = new LibraryReader(this.registry);
    if (this.semanticEndpoint) {
      const db = this.registry.db;
      this.registry.tx(() => {
        db.exec("CREATE TABLE IF NOT EXISTS frida_settings (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL, device TEXT NOT NULL DEFAULT 'auto')");
        if (!db.prepare('PRAGMA table_info(frida_settings)').all().some(column => column.name === 'device'))
          db.exec("ALTER TABLE frida_settings ADD COLUMN device TEXT NOT NULL DEFAULT 'auto'");
        db.prepare('INSERT OR IGNORE INTO frida_settings(id,enabled) VALUES (1,?)').run(Number(process.env.BRIDGE_LIBRARY_FRIDA_DEFAULT_ENABLED === '1'));
      });
      const saved = db.prepare('SELECT enabled,device FROM frida_settings WHERE id=1').get() as { enabled: number; device: FridaDevice };
      this.semanticDevice = saved.device;
      if (saved.enabled) this.semantic = new SemanticLibrary(this.registry, this.semanticEndpoint, saved.device);
    }
    this.indexer = new LibraryIndexer(this.registry);
  }
  private async fridaCudaAvailable() {
    if (!this.semanticEndpoint) return;
    try {
      const response = await fetch(new URL('/health', this.semanticEndpoint), { redirect: 'error', signal: AbortSignal.timeout(2000) });
      if (!response.ok) { await response.body?.cancel(); return; }
      const { cudaAvailable } = (await response.json()) as { cudaAvailable?: boolean };
      if (typeof cudaAvailable === 'boolean') return cudaAvailable;
    } catch { /* The encoder may be starting. */ }
  }
  async semanticStatus(): Promise<LibrarySemanticStatus> {
    const cudaAvailable = await this.fridaCudaAvailable();
    return { configured: !!this.semanticEndpoint, enabled: !!this.semantic, device: this.semanticDevice, cudaAvailable };
  }
  setSemanticEnabled(enabled: boolean, requested?: FridaDevice) {
    const change = this.semanticChange.then(async () => {
      if (!this.semanticEndpoint) throw new BridgeError('Сервис FRIDA не подключён.', 409);
      const device = requested ?? this.semanticDevice;
      if (enabled && this.semantic && device === this.semanticDevice) return;
      if (enabled && device === 'cuda' && !(await this.fridaCudaAvailable()))
        throw new BridgeError('GPU недоступна для FRIDA. Выберите CPU или «Автоматически».', 409);
      const previous = this.semantic;
      const next = enabled ? new SemanticLibrary(this.registry, this.semanticEndpoint, device) : undefined;
      this.registry.db.prepare('UPDATE frida_settings SET enabled=?,device=? WHERE id=1').run(Number(enabled), device);
      this.semanticDevice = device;
      this.semantic = undefined;
      await previous?.stop();
      this.semantic = next;
      if (this.started) next?.start();
      if (!enabled) {
        const reply = await fetch(new URL('/unload', this.semanticEndpoint), {method:'POST', redirect:'error', signal:AbortSignal.timeout(10000)})
          .catch(() => undefined);
        if (!reply?.ok) throw new BridgeError('Поиск выключен. Сервис FRIDA не подтвердил выгрузку модели.', 503);
        await reply.body?.cancel();
      }
    });
    this.semanticChange = change.catch(() => {});
    return change;
  }
  start() {
    if (this.started) return;
    this.started = true;
    this.indexer.start();
    if (this.semantic) this.semantic.start();
    else if (this.semanticEndpoint) void this.setSemanticEnabled(false).catch(() => {});
    void this.registry.external.poll().catch(() => {});
    this.syncTimer = setInterval(() => { void this.registry.external.poll().catch(() => {}); }, 5 * 60_000);
    this.syncTimer.unref();
    this.collector = setInterval(() => { void this.registry.collectGarbage().catch(() => {}); }, 10 * 60_000);
    this.collector.unref?.();
  }
  async stop() {
    await this.semanticChange;
    clearInterval(this.collector);
    clearInterval(this.syncTimer);
    await this.registry.external.stop();
    await this.indexer.stop();
    await this.semantic?.stop();
    this.registry.close();
  }
  /** Records the library scope at enqueue time; no-op for projects without connected folders. */
  admitRun(runId: string, userId: string | undefined, projectId: string, profileId: string, credentialId?: string) {
    if (!userId || !this.policy.hasConnections(projectId)) return undefined;
    return this.policy.admitRun(runId, userId, projectId, profileId, credentialId);
  }
  /**
   * Rechecks the queued rights before giving the executor library tools and fixes the current content of each folder for this answer.
   * Content updates after that are not checked; the next question uses the current content.
   */
  prepareRun(runId: string, userId: string | undefined, projectId: string, profileId: string, toolsSupported: boolean, closedProvider: boolean) {
    const stored = this.policy.storedRunScope(runId);
    if (!stored || !userId) return undefined;
    if (stored.actorId !== userId || stored.projectId !== projectId || stored.profileId !== profileId) throw new BridgeError('Область библиотеки задания не совпадает с заданием.', 409);
    if (!stored.entries.length) return { scope: stored, strict: false, closed: false, hashKey: '', toolsSupported };
    if (stored.entries.some(entry => !this.policy.stillAllowed(stored, entry))) throw new BridgeError('Права на библиотеку изменились после постановки вопроса в очередь. Повторите вопрос.', 409);
    const closed = stored.entries.some(e => e.classification === 'restricted');
    if (closed && (!toolsSupported || !closedProvider)) throw new BridgeError('Анализ закрытых материалов недоступен на этом исполнителе.', 409);
    const scope = this.policy.startRun(runId, stored);
    const strict = scope.entries.some(e => e.outputPolicy === 'explanation_only');
    return { scope, strict, closed, hashKey: ':library:' + scope.hash, toolsSupported };
  }
  private semanticFor(scope: RunLibraryScope) {
    return this.semantic && scope.entries.some(e => this.registry.folderRow(e.folderId)?.semantic_enabled) ? this.semantic : undefined;
  }
  tools(other: CodexTools | undefined, context: { runId: string; userId: string; scope: RunLibraryScope; authorize: () => void }) {
    const log = new RunReadLog(context.runId);
    return { tools: withLibrary(other, { ...context, registry: this.registry, policy: this.policy, reader: this.reader, semantic: this.semanticFor(context.scope) }, log), log };
  }
  instructions(scope: RunLibraryScope) { return libraryInstructions(scope, Boolean(this.semanticFor(scope))); }
  /**
   * Server-side check before a library-backed answer is published: current rights and verbatim reproduction. Content changes during the
   * answer are not checked (owner decision). Include any text shown by structured visual blocks in the check.
   */
  async publishChecked(answer: string, scope: RunLibraryScope, log: RunReadLog, visualText = '') {
    try {
      for (const e of scope.entries) if (log.consulted.has(e.folderId)) await this.registry.external.verify(e.folderId, e.stateId, log.sharedPaths.get(e.folderId));
    }
    catch { log.purge(); return { allowed: false, text: 'Ответ не опубликован. Проверьте подключение и актуальность внешней библиотеки.' }; }
    return this.publish(answer, scope, log, visualText);
  }
  private publish(answer: string, scope: RunLibraryScope, log: RunReadLog, visualText = '') {
    const userId = scope.actorId;
    try {
      if (scope.entries.some(entry => !this.policy.stillAllowed(scope, entry))) {
        this.registry.recordAudit({ actorId: userId, action: 'library.publish.blocked', targetId: log.runId, details: { runId: log.runId, objectIds: { reason: 'revoked' } } });
        return { allowed: false, text: 'Ответ не опубликован: доступ к библиотеке изменился во время выполнения. Повторите вопрос.' };
      }
      if (!log.calls) return { allowed: true, text: answer };
      const policy = scope.entries.some(e => e.outputPolicy === 'explanation_only') ? 'explanation_only' : 'excerpts_allowed';
      const problems = publicationProblems([answer, visualText].filter(Boolean).join('\n'), log.texts(), policy);
      if (problems.length) {
        this.registry.recordAudit({ actorId: userId, action: 'library.publish.blocked', targetId: log.runId, details: { runId: log.runId, objectIds: { reason: problems.join(',') } } });
        return { allowed: false, text: 'Ответ не опубликован: он содержал ' + problems.join(', ') + ', а режим выдачи библиотеки этого не разрешает. Попросите объяснение своими словами со ссылками на файлы.' };
      }
      this.registry.recordAudit({ actorId: userId, action: 'library.publish', targetId: log.runId,
        details: { runId: log.runId, objectIds: { profileId: scope.profileId, reads: String(log.calls) } } });
      return { allowed: true, text: answer };
    } finally { log.purge(); }
  }
  /** The answer ended: content states it read may be removed once replaced. */
  finishRun(runId: string) { try { this.policy.finishRun(runId); } catch { /* best effort */ } }
}
export type { PlatformDirectory } from './policy.js';
