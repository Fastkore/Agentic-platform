import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { KnowledgeFile, KnowledgeOverview, KnowledgeSection } from '../shared/knowledge.js';
import { attachmentName, documentText, supportsDocumentText } from './documents.js';
import { maxUploadBytes } from './file-storage.js';
import { BridgeError } from './store.js';
import { AuditJournal, publishAudit, type AuditCursor, type NewAuditEvent } from './audit-journal.js';

type MetadataRow = Omit<KnowledgeFile, 'editable'> & { editable: number };
type DocumentRow = MetadataRow & { content: Uint8Array };
const metadataColumns = 'id, section, name, size, revision, updatedAt, editable, extraction';
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const textFile = (name: string) => /\.(md|txt|json|xml|log|csv|tsv)$/i.test(name);
const maxKnowledgeBytes = 256 * 1024 * 1024;
const defaultSummary = 'Fastkore — платформа корпоративных приложений. Business — конфигурация заказов, смет, склада, производства, документов и платежей. Вводная 00-Fastkore-for-Agent-Platform.md описывает сеанс сотрудника и контекст окна. Руководство Platform описывает схему, связи и разработку. Руководство CLI описывает команды. Руководство Business описывает предметные процессы. Доступные операции определяются инструментами текущего сеанса, схема и состояния объектов — целевой установкой.';
// Replace the prior shipped copies while preserving documents edited or removed by administrators.
const previousFastkoreDocs = {
  '00-Fastkore-for-Agent-Platform.md': ['d18b8a51bd2b49d5394632a0db19652eed74257db2129a061d0e524669084d00', 'b8e7f02df61149c41c571052c9102bec8309f0644715cbe01cf237dab0aee89b', '003991e9b9cb6002bea4c2cbb7161811b9ed47109b7f00a13aca7b0c6348504c', 'ff5bd3c7517aa94147ecab974858363093dfd8774ef0ddbb92844209dfcbeeaa'],
  'FastkoreCLI-Agent-Guide.md': ['1142353e5d87f87da348785d900141cd8d86917f7455287f312ca4c858f3f86b', 'c20d2eb3064227e7efbe940efdad20159e45814c3d1a513e612a77d280a12908', '4a9877d6069ef7e27321af018f68c17bcf4d78e5c6ee8b6077a31b55a2103c2c'],
};
const canonicalText = (bytes: Uint8Array) => Buffer.from(bytes).toString('utf8').replace(/\r\n/g, '\n');

export class KnowledgeBase {
  private readonly db: DatabaseSync;
  private readonly audit: AuditJournal;
  constructor(root: string) {
    const file = path.join(root, 'knowledge.sqlite');
    this.db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS sections (id TEXT PRIMARY KEY, summary TEXT NOT NULL, revision TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, section TEXT NOT NULL, name TEXT NOT NULL,
        size INTEGER NOT NULL, revision TEXT NOT NULL, updatedAt TEXT NOT NULL, editable INTEGER NOT NULL,
        extraction TEXT NOT NULL, content BLOB NOT NULL, UNIQUE(section, name));
      CREATE VIRTUAL TABLE IF NOT EXISTS chunks USING fts5(documentId UNINDEXED, part UNINDEXED, title, text);`);
    this.audit = new AuditJournal(this.db);
    const source = new URL('../knowledge/fastkore/', import.meta.url);
    const bundled = existsSync(source) ? source : new URL('../../knowledge/fastkore/', import.meta.url);
    // The seed marker and documents commit together. Local edits survive package upgrades.
    if (!this.db.prepare('SELECT id FROM sections WHERE id = ?').get('fastkore')) {
      const files = readdirSync(bundled).filter(name => name.endsWith('.md')).sort();
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.prepare('INSERT INTO sections VALUES (?, ?, ?)').run('fastkore', defaultSummary, randomUUID());
        this.db.prepare('INSERT INTO sections VALUES (?, ?, ?)').run('company', '', randomUUID());
        for (const name of files) {
          const content = readFileSync(path.join(fileURLToPath(bundled), name));
          this.write('fastkore', name, content, content.toString('utf8'), 'full');
        }
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); this.db.close(); throw error; }
    } else {
      try {
        this.change(() => {
          for (const [name, oldDigest] of Object.entries(previousFastkoreDocs)) {
            const row = this.db.prepare("SELECT id, content FROM documents WHERE section = 'fastkore' AND name = ?").get(name) as Pick<DocumentRow, 'id' | 'content'> | undefined;
            if (row && oldDigest.includes(digest(canonicalText(row.content)))) {
              const content = readFileSync(new URL(name, bundled));
              if (!Buffer.from(row.content).equals(content)) this.write('fastkore', name, content, content.toString('utf8'), 'full', row.id);
            }
          }
          return { value: undefined };
        });
      } catch (error) { this.db.close(); throw error; }
    }
  }
  private row(section: KnowledgeSection, id: string): DocumentRow {
    const row = this.db.prepare('SELECT * FROM documents WHERE section = ? AND id = ?').get(section, id) as DocumentRow | undefined;
    if (!row) throw new BridgeError('Документ базы знаний не найден.', 404);
    return row;
  }
  private metadata(row: MetadataRow): KnowledgeFile {
    const { id, section, name, size, revision, updatedAt, editable, extraction } = row;
    return { id, section, name, size, revision, updatedAt, editable: !!editable, extraction };
  }
  overview(section: KnowledgeSection): KnowledgeOverview {
    const config = this.db.prepare('SELECT summary, revision FROM sections WHERE id = ?').get(section) as { summary: string; revision: string };
    const files = this.db.prepare('SELECT ' + metadataColumns + ' FROM documents WHERE section = ? ORDER BY name').all(section) as MetadataRow[];
    return { ...config, files: files.map(row => this.metadata(row)) };
  }
  get(section: KnowledgeSection, id: string) {
    const row = this.row(section, id);
    return { file: this.metadata(row), content: Buffer.from(row.content) };
  }
  private checkRevision(actual: string, expected: string) {
    if (actual !== expected) throw new BridgeError('Документ уже обновлён. Скачайте свою версию и откройте актуальную перед сохранением.', 409);
  }
  auditEvents(before?: AuditCursor) { return this.audit.page(before); }
  private change<T>(write: () => { value: T; event?: NewAuditEvent }) {
    this.audit.prune();
    this.db.exec('BEGIN IMMEDIATE');
    let result, auditEvent;
    try {
      result = write();
      auditEvent = result.event && this.audit.insert(result.event);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    publishAudit(auditEvent);
    return result.value;
  }
  summary(section: KnowledgeSection, summary: string, revision: string, actorId?: string) {
    const current = this.overview(section);
    this.checkRevision(current.revision, revision);
    return this.change(() => {
      this.db.prepare('UPDATE sections SET summary = ?, revision = ? WHERE id = ?').run(summary, randomUUID(), section);
      const value = this.overview(section);
      return { value, event: actorId ? { actorId, action: 'knowledge.summary', targetId: section,
        details: { section, previousRevision: revision, revision: value.revision } } : undefined };
    });
  }
  private write(section: KnowledgeSection, name: string, content: Buffer, text: string, extraction: KnowledgeFile['extraction'], id: string = randomUUID()) {
    const file: KnowledgeFile = { id, section, name, size: content.length, revision: randomUUID(),
      updatedAt: new Date().toISOString(), editable: textFile(name), extraction };
    this.db.prepare('INSERT OR REPLACE INTO documents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, section, name, content.length, file.revision, file.updatedAt, Number(file.editable), extraction, content);
    this.db.prepare('DELETE FROM chunks WHERE documentId = ?').run(id);
    const insert = this.db.prepare('INSERT INTO chunks(documentId, part, title, text) VALUES (?, ?, ?, ?)');
    let part = 0;
    for (const sectionText of text.split(/\n(?=#{1,6} )/)) {
      const title = sectionText.match(/^#{1,6} (.+)/)?.[1]?.slice(0, 180) ?? name;
      for (let offset = 0; offset < sectionText.length; offset += 4000) insert.run(id, part++, title, sectionText.slice(offset, offset + 4000));
    }
    this.db.prepare('UPDATE sections SET revision = ? WHERE id = ?').run(randomUUID(), section);
    return file;
  }
  async upload(section: KnowledgeSection, name: string, content: Buffer, authorize: () => void, replacement?: { id: string; revision: string }, actorId?: string) {
    authorize();
    if (content.length > maxUploadBytes) throw new BridgeError('Максимальный размер файла — 20 МБ.', 413);
    name = attachmentName(name);
    if (replacement) {
      const current = this.row(section, replacement.id);
      this.checkRevision(current.revision, replacement.revision);
      if (current.name === name && Buffer.from(current.content).equals(content)) return this.metadata(current);
    }
    let text = '', extraction: KnowledgeFile['extraction'] = 'unavailable';
    if (textFile(name)) {
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(content); }
      catch { throw new BridgeError('Сохраните текстовый файл в UTF-8.'); }
      extraction = 'full';
    } else if (supportsDocumentText(name)) {
      try { text = await documentText(name, content); extraction = 'excerpt'; }
      catch { /* Keep the original downloadable even when extraction is unavailable. */ }
    }
    authorize();
    if (replacement) this.checkRevision(this.row(section, replacement.id).revision, replacement.revision);
    const duplicate = this.db.prepare('SELECT id FROM documents WHERE section = ? AND name = ?').get(section, name) as { id: string } | undefined;
    if (duplicate && duplicate.id !== replacement?.id) throw new BridgeError('Файл с таким именем уже есть. Используйте «Заменить».', 409);
    return this.change(() => {
      const usage = this.db.prepare('SELECT coalesce(sum(size),0) AS bytes, count(*) AS files FROM documents WHERE id <> ?')
        .get(replacement?.id ?? '') as { bytes: number; files: number };
      if (usage.files >= 500 || usage.bytes + content.length > maxKnowledgeBytes) throw new BridgeError('Квота базы знаний исчерпана.', 413);
      const value = this.write(section, name, content, text, extraction, replacement?.id);
      return { value, event: actorId ? { actorId, action: replacement ? 'knowledge.replace' : 'knowledge.upload',
        targetId: value.id, details: { section, previousRevision: replacement?.revision, revision: value.revision } } : undefined };
    });
  }
  remove(section: KnowledgeSection, id: string, revision: string, actorId?: string) {
    this.checkRevision(this.row(section, id).revision, revision);
    this.change(() => {
      this.db.prepare('DELETE FROM chunks WHERE documentId = ?').run(id);
      this.db.prepare('DELETE FROM documents WHERE id = ?').run(id);
      this.db.prepare('UPDATE sections SET revision = ? WHERE id = ?').run(randomUUID(), section);
      return { value: undefined, event: actorId ? { actorId, action: 'knowledge.delete',
        targetId: id, details: { section, previousRevision: revision } } : undefined };
    });
  }
  index(section: KnowledgeSection, id?: string, offset = 0) {
    if (id) {
      const file = this.metadata(this.row(section, id));
      const rows = this.db.prepare('SELECT part, title FROM chunks WHERE documentId = ? ORDER BY CAST(part AS INTEGER) LIMIT 41 OFFSET ?').all(id, offset);
      return { file, parts: rows.slice(0, 40), nextOffset: rows.length > 40 ? offset + 40 : null };
    }
    const overview = this.overview(section);
    return { summary: overview.summary, revision: overview.revision, files: overview.files.slice(offset, offset + 40),
      nextOffset: overview.files.length > offset + 40 ? offset + 40 : null };
  }
  search(section: KnowledgeSection, query: string) {
    const words = query.match(/[\p{L}\p{N}_]+/gu)?.slice(0, 12) ?? [];
    if (!words.length) return [];
    return this.db.prepare(`SELECT d.id, d.name, d.revision, d.extraction, chunks.part, chunks.title,
      snippet(chunks, 3, '', '', ' … ', 45) AS excerpt FROM chunks JOIN documents d ON d.id = chunks.documentId
      WHERE chunks MATCH ? AND d.section = ? ORDER BY rank LIMIT 5`).all(words.map(word => '"' + word + '"*').join(' OR '), section);
  }
  read(section: KnowledgeSection, id: string, revision: string, part: number) {
    const file = this.metadata(this.row(section, id));
    this.checkRevision(file.revision, revision);
    const row = this.db.prepare('SELECT title, text FROM chunks WHERE documentId = ? AND part = ?').get(id, part);
    if (!row) throw new BridgeError('Фрагмент недоступен. Проверьте оглавление и поддержку формата.', 404);
    const next = this.db.prepare('SELECT part FROM chunks WHERE documentId = ? AND part = ?').get(id, part + 1);
    return { file, part, ...row, nextPart: next ? part + 1 : null };
  }
  context() {
    const sections = (['fastkore', 'company'] as const).map(section => {
      const { summary, revision, files } = this.overview(section);
      return { section, summary, revision, files: files.slice(0, 12).map(({ id, name, revision }) => ({ id, name, revision })), totalFiles: files.length };
    });
    return { revision: digest(JSON.stringify(sections)), text: JSON.stringify(sections) };
  }
  close() { this.db.close(); }
}
