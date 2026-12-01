import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import type { SearchHit } from './reader.js';

// A read-only snapshot keeps a large similarity scan off the application event loop.
const {filename, scoped, path, eligible, vector, limit, offset} = workerData;
const db = new DatabaseSync(filename, {readOnly:true});
try {
  if (workerData.job === 'pending') {
    const rows = db.prepare(`SELECT f.sha256,f.size,f.content,x.processed_at,x.media_type,b.object_key
      FROM folders d JOIN state_files f ON f.state_id=d.current_state JOIN contents x USING(sha256,size)
      JOIN blobs b ON b.id=f.blob_id LEFT JOIN frida_v2_documents j ON j.sha256=f.sha256 AND j.size=f.size
      WHERE d.deleted_at IS NULL AND d.active=1 AND d.semantic_enabled=1 AND ${eligible}
      AND NOT EXISTS (SELECT 1 FROM external_sources e WHERE e.folder_id=d.id AND e.error IS NOT NULL)
      AND (j.sha256 IS NULL OR j.processed_at<>x.processed_at OR j.retry_at BETWEEN 1 AND ?)
      ORDER BY (x.media_type='application/pdf') DESC,x.processed_at DESC LIMIT 128`).all(Date.now());
    const unique = new Map(rows.map(row => [row.content, row]));
    parentPort!.postMessage([...unique.values()]);
  } else {
    const query = new Float32Array(vector.buffer, vector.byteOffset, 2048);
    db.function('frida_cosine', {deterministic:true}, value => {
      const bytes = value as Uint8Array;
      const document = new Float32Array(bytes.buffer, bytes.byteOffset, 2048);
      let score = 0;
      for (let i = 0; i < document.length; i++) score += document[i] * query[i];
      return score;
    });
    db.exec('PRAGMA busy_timeout=5000; BEGIN');
    const base = `WITH allowed AS MATERIALIZED (SELECT f.*,t.value->>'folder' AS folderId,x.processed_at,x.media_type
      FROM json_each(?) t JOIN state_files f ON f.state_id=t.value->>'state' JOIN contents x USING(sha256,size)
      JOIN folders d ON d.id=t.value->>'folder' AND d.semantic_enabled=1 AND d.deleted_at IS NULL AND d.active=1
      WHERE ${eligible} AND instr(f.path,?)=1 AND (json_type(t.value,'$.paths')='null' OR
      f.path IN (SELECT value FROM json_each(t.value,'$.paths'))))`;

    const ready = 'j.sha256=f.sha256 AND j.size=f.size AND j.processed_at=f.processed_at AND j.retry_at=0';
    const pending = db.prepare(base+` SELECT count(*) AS n FROM allowed f LEFT JOIN frida_v2_documents j ON ${ready}
      WHERE j.sha256 IS NULL`).get(scoped,path) as {n:number};

    const rows = db.prepare(base+` SELECT f.folderId,f.file_id AS fileId,f.path,v.excerpt AS text,v.position,
      f.media_type AS media,frida_cosine(v.vector) AS score FROM allowed f JOIN frida_v2_documents j ON ${ready}
      JOIN frida_v2_vectors v ON v.sha256=j.sha256 AND v.size=j.size ORDER BY score DESC,f.folderId,f.path,v.position LIMIT ? OFFSET ?`)
      .all(scoped,path,limit+1,offset) as {folderId:string;fileId:string;path:string;text:string;position:number;media:string;score:number}[];
    const hits: SearchHit[] = rows.slice(0,limit).map(({position,media,...rest})=>media==='application/pdf'
      ? {...rest,page:position,section:'Страница '+position} : {...rest,line:position});
    parentPort!.postMessage({hits,next:rows.length>limit ? offset+limit : undefined,filesMatched:undefined,limited:false,
      note:pending.n ? `Файлов вне индекса FRIDA: ${pending.n}. Выдача неполная.` : undefined});
  }
} finally { db.close(); }
