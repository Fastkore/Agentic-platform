import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { AdminQuote, AdminSearchInput } from '../shared/admin-chat-search.js';
import { assistantName, assistantProjectId } from '../shared/types.js';
import { BridgeError } from './store.js';

export type AdminRow = AdminQuote & { seq: number; text: string };
const visible = "json_extract(NEW.payload,'$.status')='complete' AND length(trim(json_extract(NEW.payload,'$.text')))>0";
const corpus = `FROM messages m JOIN chats c ON c.id=m.parent LEFT JOIN projects p ON p.id=c.parent`;
const liveProject = "(c.parent=? OR (p.id IS NOT NULL AND json_extract(p.payload,'$.deletedAt') IS NULL))";
const chatInstallation = "coalesce(json_extract(c.payload,'$.assistantInstallationId'),json_extract(c.payload,'$.fastkoreBinding.installationId'),json_extract(c.payload,'$.fastkoreHistory.binding.installationId'))";
const columns = `m.rowid seq,m.id,m.parent chatId,json_extract(c.payload,'$.title') title,
  coalesce(json_extract(p.payload,'$.name'),?) project,json_extract(m.payload,'$.role') role,
  json_extract(m.payload,'$.createdAt') date,json_extract(m.payload,'$.text') text`;

export class AdminChatIndex {
  constructor(private db: DatabaseSync) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='admin_message_text'").get()) return;
    db.exec(`BEGIN IMMEDIATE;
      CREATE VIRTUAL TABLE admin_message_text USING fts5(body);
      INSERT INTO admin_message_text(rowid,body) SELECT rowid,json_extract(payload,'$.text') FROM messages
        WHERE json_extract(payload,'$.status')='complete' AND length(trim(json_extract(payload,'$.text')))>0;
      CREATE TRIGGER admin_text_add AFTER INSERT ON messages WHEN ${visible} BEGIN
        INSERT INTO admin_message_text(rowid,body) VALUES(NEW.rowid,json_extract(NEW.payload,'$.text'));
      END;
      CREATE TRIGGER admin_text_change AFTER UPDATE ON messages WHEN
        json_extract(OLD.payload,'$.text') IS NOT json_extract(NEW.payload,'$.text') OR
        json_extract(OLD.payload,'$.status') IS NOT json_extract(NEW.payload,'$.status') BEGIN
        DELETE FROM admin_message_text WHERE rowid=OLD.rowid;
        INSERT INTO admin_message_text(rowid,body) SELECT NEW.rowid,json_extract(NEW.payload,'$.text') WHERE ${visible};
      END;
      CREATE TRIGGER admin_text_remove AFTER DELETE ON messages BEGIN DELETE FROM admin_message_text WHERE rowid=OLD.rowid; END;
      COMMIT;`);
  }
  watermark() { return Number(this.db.prepare('SELECT max(rowid) AS top FROM messages').get()?.top ?? 0); }

  rows(input: AdminSearchInput, through: number, limit: number, installation?: string) {
    const predicates = [liveProject, 'm.rowid>?', 'm.rowid<=?'];
    const args: SQLInputValue[] = [assistantProjectId, input.after ?? 0, through];
    for (const [clause, value] of [
      ['c.parent=?', input.project], ["json_extract(m.payload,'$.role')=?", input.role],
      ["json_extract(m.payload,'$.createdAt')>=?", input.since], ["json_extract(m.payload,'$.createdAt')<?", input.until]
    ]) if (value) { predicates.push(clause); args.push(value); }
    if (installation !== undefined) { predicates.push(chatInstallation+'=?'); args.push(installation); }
    if (input.chatIds) {
      predicates.push('m.parent IN (SELECT value FROM json_each(?))');
      args.push(JSON.stringify(input.chatIds));
    }
    const literal = input.query.trim();
    const phrase = /^(?:"(.+)"|«(.+)»)$/su.exec(literal);
    const terms = (phrase?.[1] ?? phrase?.[2] ?? literal).match(/[\p{L}\p{N}]+/gu) ?? [];
    const matching = input.mode === 'text' && !!literal;
    if (matching) {
      if (!terms.length) throw new BridgeError('Введите слово или номер для поиска.');
      predicates.push('admin_message_text MATCH ?');
      args.push(phrase ? '"' + terms.join(' ') + '"' : terms.map(word => '"' + word + '"').join(' AND '));
    }
    const fragment = matching ? "snippet(admin_message_text,0,'','','…',36)" : "substr(json_extract(m.payload,'$.text'),1,360)";
    return this.db.prepare(`SELECT ${columns},${fragment} excerpt ${corpus}
      JOIN admin_message_text ON admin_message_text.rowid=m.rowid
      WHERE ${predicates.join(' AND ')} ORDER BY m.rowid LIMIT ?`).all(assistantName,...args,limit) as unknown as AdminRow[];
  }
  context(chatId: string, id: string, installation?: string) {
    const rows = this.db.prepare(`SELECT ${columns} ${corpus} JOIN admin_message_text ON admin_message_text.rowid=m.rowid
      WHERE ${liveProject} AND m.parent=? AND (? IS NULL OR ${chatInstallation}=?) ORDER BY m.position`).all(assistantName,assistantProjectId,chatId,installation ?? null,installation ?? null) as unknown as AdminRow[];
    if (!rows.some(row => row.id === id)) throw new BridgeError('Реплика больше недоступна.',404);
    return rows.map(({seq,text,...row}) => ({ ...row, excerpt: text }));
  }
}
