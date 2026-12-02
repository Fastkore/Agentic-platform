import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, quotaSnapshot, QuotaJournal, type Measurement } from '../server/sol-quota.js';
import { report } from '../server/sol-quota-report.js';
const resetsAt = Math.ceil(Date.now()/1000)+3600;
const snap = (usedPercent:number, reset=resetsAt) => quotaSnapshot('secret-account',{primary:{usedPercent,windowDurationMins:10080,resetsAt:reset}});
const usage = {inputTokens:100,cachedInputTokens:70,outputTokens:20};
test('quota differences use the same window, distinguish absent samples and split discontinuous series',async()=>{
  const rows:Measurement[]=[];
  const journal=new QuotaJournal(row=>{if(row.status==='completed')rows.push(row)});
  for(const [a,b] of [[34,34],[34,35],[36,37]]){
    let before=true;
    const job=await journal.begin(async()=>{const s=snap(before?a:b);before=false;return s});
    job.usage(usage);await job.finish('completed');
  }
  assert(!JSON.stringify(rows).includes('secret-account'));
  const {series}=report(rows);
  assert.deepEqual(series.map(g=>[g.tasks,g.pp,g.cachePct]),[[2,1,70],[1,1,70]]);
  const row=rows[0];
  assert.equal(compare({...row,after:snap(0,resetsAt+10)}),'window_changed');
  assert.equal(compare({...row,after:null}),'missing_snapshot');
  assert.equal(compare({...row,after:snap(100)}),'exhausted');
});
test('overlap during post-read is excluded even for another model, failures are isolated',async()=>{
  const rows:Measurement[]=[];
  const journal=new QuotaJournal(r=>{if(r.status!=='running')rows.push(r)});
  const job=await journal.begin(async()=>snap(0));job.usage(usage);
  const pending=job.finish('completed');
  const other=await journal.begin();
  await pending;await other.finish('completed');
  assert.equal(compare(rows[0]),'parallel');
  const broken=await journal.begin(async()=>{throw Error()});broken.usage(usage);await broken.finish('completed');
  assert.equal(compare(rows[1]),'missing_snapshot');
});
