import { Worker } from 'node:worker_threads';
import { BridgeError } from '../store.js';
import { toolLimits, type FridaDevice } from '../../shared/library.js';
import type { LibraryRegistry } from './registry.js';
import type { SearchHit, SearchTarget } from './reader.js';

const vectorBytes = 2048 * 4;
const eligible = "(x.state IN ('indexed','limited') OR x.state='ocr_required' AND x.media_type='application/pdf')";
type Source = { sha256: string; size: number; content: string; processed_at: number; media_type: string; object_key: string };
type Unit = { position: number; excerpt: string; vector: Buffer };

/** The embedding revision and representation are part of the cache format. */
export class SemanticLibrary {
  private queue: Source[] = [];
  private readonly stopSignal = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  constructor(private readonly registry: LibraryRegistry, private readonly endpoint: string, private readonly device: FridaDevice = 'auto') {
    const db = registry.db;
    db.exec(`CREATE TABLE IF NOT EXISTS frida_v2_documents(
      sha256 TEXT, size INTEGER, processed_at INTEGER NOT NULL, retry_at INTEGER NOT NULL,
      PRIMARY KEY(sha256,size), FOREIGN KEY(sha256,size) REFERENCES contents(sha256,size) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS frida_v2_vectors(
      sha256 TEXT, size INTEGER, position INTEGER, excerpt TEXT NOT NULL, vector BLOB NOT NULL CHECK(length(vector)=8192),
      PRIMARY KEY(sha256,size,position), FOREIGN KEY(sha256,size) REFERENCES frida_v2_documents(sha256,size) ON DELETE CASCADE);`);

  }
  start() {
    const schedule = (ms: number) => {
      if (!this.stopSignal.signal.aborted) this.timer = setTimeout(() => {
        this.running = this.indexOne().then(worked => schedule(worked ? 30 : 10000), () => schedule(10000));
      }, ms).unref();
    };
    schedule(100);
  }
  async stop() {
    this.stopSignal.abort();
    clearTimeout(this.timer);
    await this.running;
  }
  private async vectors(path: string, body: string | Uint8Array<ArrayBuffer>, signal: AbortSignal, expected?: number, stillNeeded?: () => boolean) {
    // Document responses can stream one vector per page. Bound inactivity, not total document duration.
    const stalled = new AbortController();
    const timer = setTimeout(() => stalled.abort(), 600000);
    try {
      const response = await fetch(new URL(path, this.endpoint), {method:'POST', body, redirect:'error',
        headers:{'Content-Type':path === '/pdf' ? 'application/pdf' : 'application/json', 'X-Frida-Device':this.device},
        signal:AbortSignal.any([signal,stalled.signal])});
      if (!response.ok) { await response.body?.cancel(); throw new BridgeError('FRIDA HTTP ' + response.status,response.status); }
      if (!response.body) throw new Error('Empty FRIDA response');
      const parts: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of response.body) {
        if (stillNeeded && !stillNeeded()) throw new Error('Состав индексируемых библиотек изменился.');
        timer.refresh();
        bytes += chunk.length;
        if (bytes > 3*1024*1024) throw new Error('Oversized FRIDA response');
        parts.push(Buffer.from(chunk));
      }
      const encoded: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
      if (!Array.isArray(encoded) || encoded.length > 256 || (expected !== undefined && encoded.length !== expected)) throw new Error('Unexpected FRIDA batch');
      return encoded.map(s => {
        if (typeof s !== 'string' || s.length !== Math.ceil(vectorBytes/3)*4) throw new Error('Unexpected FRIDA vector');
        const v = Buffer.from(s,'base64');
        if (v.length !== vectorBytes) throw new Error('Unexpected FRIDA dimensions');
        return v;
      });
    } finally { clearTimeout(timer); }
  }
  async indexOne(): Promise<boolean> {
    const db = this.registry.db, signal = this.stopSignal.signal;
    if (!this.queue.length) {
      this.queue = await this.runWorker<Source[]>({job:'pending',eligible}, signal);
    }
    const file = this.queue.shift();
    if (!file) return false;
    // A folder can be deleted or updated while a batch is waiting for the GPU.
    const sourceQuery = db.prepare(`SELECT 1 FROM state_files f JOIN folders d ON d.current_state=f.state_id
      JOIN contents x USING(sha256,size) JOIN blobs b ON b.id=f.blob_id
      WHERE f.sha256=? AND f.size=? AND x.processed_at=? AND b.object_key=? AND d.active=1 AND d.semantic_enabled=1 AND d.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM external_sources e WHERE e.folder_id=d.id AND e.error IS NOT NULL) LIMIT 1`);
    const current = () => Boolean(sourceQuery.get(file.sha256,file.size,file.processed_at,file.object_key));
    if (!current()) return true;
    const units: Unit[] = [];
    try {
      if (file.media_type === 'application/pdf') {
        if (file.size > 64*1024*1024) throw new BridgeError('PDF превышает 64 МиБ.',413);
        const stream = await this.registry.objectStore(file.object_key).stream(file.object_key,signal);
        const chunks: Buffer[] = [];
        for await (const bytes of stream) chunks.push(bytes as Buffer);
        const pages = await this.vectors('/pdf',new Uint8Array(Buffer.concat(chunks)),signal,undefined,current);
        pages.forEach((vector,i) => units.push({position:i+1,excerpt:'',vector}));
      } else {
        const chunks = db.prepare(`SELECT c.start_line,c.text FROM chunk_refs r JOIN chunks c ON c.rowid=r.chunk_rowid
          WHERE r.content=? ORDER BY c.start_line`).all(file.content) as {start_line:number;text:string}[];
        const passages: {position:number;text:string}[] = [];
        for (const chunk of chunks) {
          const lines = chunk.text.split('\n');
          for (let i=0;i<lines.length;i+=12) {
            const text = lines.slice(i,i+12).join('\n').trim();
            if (text) passages.push({position:chunk.start_line+i,text});
          }
        }
        for (let i=0;i<passages.length;i+=8) {
          if (!current()) return true;
          const batch = passages.slice(i,i+8);
          const vectors = await this.vectors('/text',JSON.stringify({texts:batch.map(p=>p.text)}),signal,batch.length);
          batch.forEach((p,j)=>units.push({position:p.position,excerpt:p.text.slice(0,300),vector:vectors[j]}));
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      if (!current()) return true;
      const unsupported = error instanceof BridgeError && error.statusCode === 413;
      db.prepare(`INSERT INTO frida_v2_documents SELECT sha256,size,processed_at,? FROM contents
        WHERE sha256=? AND size=? AND processed_at=? ON CONFLICT(sha256,size) DO UPDATE SET
        retry_at=excluded.retry_at, processed_at=excluded.processed_at WHERE retry_at<>0 OR processed_at<>excluded.processed_at`)
        .run(unsupported ? -1 : Date.now()+600000,file.sha256,file.size,file.processed_at);
      if (unsupported) return true;
      throw error;
    }
    signal.throwIfAborted();
    this.registry.tx(() => {
      if (!current()) return;
      const saved = db.prepare(`INSERT OR REPLACE INTO frida_v2_documents SELECT sha256,size,processed_at,0 FROM contents
        WHERE sha256=? AND size=? AND processed_at=?`).run(file.sha256,file.size,file.processed_at);
      if (saved.changes) {
        const insert = db.prepare('INSERT INTO frida_v2_vectors VALUES(?,?,?,?,?)');
        for (const p of units) insert.run(file.sha256,file.size,p.position,p.excerpt,p.vector);
      }
    });
    return true;
  }
  async search(targets: SearchTarget[], query: string, prefix: string, offset: number, signal: AbortSignal) {
    signal = AbortSignal.any([signal,this.stopSignal.signal]);
    signal.throwIfAborted();
    if (!query || query.length>300 || !Number.isSafeInteger(offset) || offset<0) throw new BridgeError('Некорректный запрос FRIDA.');
    let vector: Buffer;
    try { [vector] = await this.vectors('/text',JSON.stringify({texts:[query],query:true}),signal,1); }
    catch { signal.throwIfAborted(); throw new BridgeError('Сервис поиска FRIDA недоступен.',503); }
    const scoped = JSON.stringify(targets.map(t=>({state:t.stateId,folder:t.folderId,paths:t.allow ? [...t.allow] : null})));
    const workerSignal = AbortSignal.any([signal, this.stopSignal.signal]);
    return this.runWorker<{hits:SearchHit[]; next?:number; filesMatched?:number; limited:boolean; note?:string}>({
      job:'rank', scoped, path:prefix ? prefix.replace(/\/?$/, '/') : '', eligible, vector, limit:toolLimits.searchMatches, offset,
    }, workerSignal);
  }
  private runWorker<T>(job: Record<string,unknown>, workerSignal: AbortSignal): Promise<T> {
    workerSignal.throwIfAborted();
    const script = new URL(import.meta.url.endsWith('.ts') ? './semantic-worker.ts' : './semantic-worker.js', import.meta.url);
    const worker = new Worker(script, {workerData:{filename:this.registry.db.location(), ...job}});
    return new Promise<T>((resolve,reject) => {
      const abort = () => { void worker.terminate(); reject(workerSignal.reason); };
      workerSignal.addEventListener('abort', abort, {once:true});
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', code => {
        workerSignal.removeEventListener('abort',abort);
        if (code) reject(new Error('FRIDA search worker stopped'));
      });
    });
  }
}
