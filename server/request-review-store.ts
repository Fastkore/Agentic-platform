import type { DatabaseSync } from 'node:sqlite';
import { assistantProjectId } from '../shared/types.js';
import type { ReviewSettings, ReviewDecision } from '../shared/request-review.js';

export interface ReviewRange {
  since: string;
  until: string;
  scheduled?: boolean;
}
export interface ReviewConfig extends ReviewSettings {
  autoSince?: string;
  nextAt?: number;
  lastAt?: number;
  error?: string;
  processed?: number;
  failed?: number;
  pending?: ReviewRange;
}
export interface ReviewRef {
  id: string;
  chatId: string;
  projectId: string;
  createdAt: string;
}
export interface ReviewedRef extends ReviewRef {
  category: string;
  reason: string;
  ruleVersion: number;
  decision: ReviewDecision;
  reviewer: string | null;
  authorId?: string;
  authorName?: string;
}

const source = `FROM messages m JOIN chats c ON c.id=m.parent
  LEFT JOIN request_reviews r ON r.id=m.id`;
const fields = "m.id, c.id chatId, c.parent projectId, json_extract(m.payload,'$.createdAt') createdAt";

export class RequestReviewStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS request_review_config (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS request_review_rules (version INTEGER PRIMARY KEY, instruction TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS request_reviews (id TEXT PRIMARY KEY, ruleVersion INTEGER NOT NULL, category TEXT NOT NULL,
        reason TEXT NOT NULL, decision TEXT NOT NULL, reviewer TEXT);
      CREATE TRIGGER IF NOT EXISTS forget_request_review AFTER DELETE ON messages BEGIN DELETE FROM request_reviews WHERE id=OLD.id; END;`);
  }
  config(): ReviewConfig {
    const row = this.db.prepare('SELECT data FROM request_review_config WHERE id=1').get();
    return row ? JSON.parse(String(row.data)) : { instruction: '', intervalMinutes: 0, revision: 0, ruleVersion: 0 };
  }
  save(value: ReviewConfig) {
    this.db
      .prepare('INSERT INTO request_review_config VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(JSON.stringify(value));
  }
  saveSettings(config: ReviewConfig) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (config.ruleVersion)
        this.db.prepare('INSERT OR IGNORE INTO request_review_rules VALUES(?,?)').run(config.ruleVersion, config.instruction);
      this.save(config);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  instruction(version: number) {
    const row = this.db.prepare('SELECT instruction FROM request_review_rules WHERE version=?').get(version);
    return row ? String(row.instruction) : undefined;
  }
  candidates(range: ReviewRange, version: number) {
    return this.db
      .prepare(
        `SELECT ${fields} ${source} LEFT JOIN runs j ON j.id=json_extract(m.payload,'$.runId')
      WHERE json_extract(m.payload,'$.role')='user' AND createdAt BETWEEN ? AND ?
      AND (c.parent<>? OR json_extract(c.payload,'$.archivedAt') IS NOT NULL)
      AND coalesce(json_extract(j.payload,'$.status'),'complete') NOT IN ('queued','running')
      AND (r.ruleVersion IS NULL OR r.ruleVersion<>?) ORDER BY createdAt,m.id`
      )
      .all(range.since, range.until, assistantProjectId, version) as unknown as ReviewRef[];
  }
  result(id: string, version: number, category: string, reason: string) {
    this.db
      .prepare(
        `INSERT INTO request_reviews
      SELECT id,?,?,?,'new',NULL FROM messages WHERE id=? ON CONFLICT(id) DO UPDATE SET
      ruleVersion=excluded.ruleVersion,category=excluded.category,reason=excluded.reason,decision='new',reviewer=NULL`
      )
      .run(version, category, reason, id);
  }
  rows(since: string) {
    return this.db
      .prepare(
        `SELECT ${fields},r.ruleVersion,r.category,r.reason,r.decision,r.reviewer,
      json_extract(m.payload,'$.authorId') authorId,json_extract(m.payload,'$.authorName') authorName ${source}
      WHERE r.id IS NOT NULL AND createdAt>=? ORDER BY createdAt DESC,m.id DESC`
      )
      .all(since) as unknown as ReviewedRef[];
  }
  flagged(id: string) {
    return this.db
      .prepare(
        `SELECT ${fields},r.ruleVersion,r.category,r.reason,r.decision,r.reviewer ${source}
      WHERE m.id=? AND r.reason<>''`
      )
      .get(id) as unknown as ReviewedRef | undefined;
  }
  decide(id: string, version: number, decision: ReviewDecision, reviewer: string, previous: ReviewDecision) {
    return this.db
      .prepare("UPDATE request_reviews SET decision=?,reviewer=? WHERE id=? AND ruleVersion=? AND decision=? AND reason<>''")
      .run(decision, reviewer, id, version, previous).changes;
  }
}
