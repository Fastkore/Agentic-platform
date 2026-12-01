// Run inside the release worker image with --network none and an empty /tmp.
// Real worker, Codex CLI, filesystem and Unix socket; deterministic model and ERP fixtures on loopback.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { CodexClient } from '../dist/server/codex.js';
import { createCodexWorker } from '../dist/server/codex-worker.js';
import { RemoteCodexRunner } from '../dist/server/codex-remote.js';

const root = await mkdtemp('/tmp/code-control-');
const home = root + '/home', jobs = root + '/jobs', id = randomUUID();
await mkdir(home); await mkdir(jobs + '/' + id + '/output', {recursive:true});
const events = [], inventories = [], results = [];
let step = 0, mcpReads = 0, positive = false;
const calls = [
  ['workspace_office', {program:'python', args:['-c','print(314159)']}],
  ['exec_command', {cmd:'printf shell-marker'}],
  ['workspace_files', {action:'write', path:'output/sample.py', text:'print(123)'}],
  ['workspace_files', {action:'read', path:'output/sample.py'}],
  ['fastkore_LookupSample', {key:'sample'}],
];
const upstream = createServer(async (req,res) => {
  let body=''; for await (const chunk of req) body+=chunk;
  if (req.url === '/mcp') {
    const rpc=JSON.parse(body);
    assert.equal(rpc.method,'tools/call'); assert.equal(rpc.params.name,'LookupSample'); assert.equal(rpc.params.arguments.key,'sample');
    mcpReads++; res.writeHead(200,{'content-type':'application/json'}); res.end(JSON.stringify({jsonrpc:'2.0',id:rpc.id,result:{content:[{type:'text',text:'sample-record-91'}]}})); return;
  }
  if (!req.url.endsWith('/responses')) {res.writeHead(404);res.end();return;}
  const request = JSON.parse(body);
  inventories.push(request.tools);
  results.push(...request.input.filter(x=>x.type==='function_call_output'));
  res.writeHead(200,{'content-type':'text/event-stream'});
  const send=(type,fields)=>res.write('data: '+JSON.stringify({type,...fields})+'\n\n');
  const rid='resp_'+step;
  send('response.created',{response:{id:rid,status:'in_progress',output:[]}});
  const catalog=request.tools.map(t=>t.name??t.type);
  const shell=catalog.includes('exec_command')?'exec_command':'shell_command';
  const sequence=positive ? [
    ['workspace_office',{program:'python',args:['-c','print(314159)']}],
    [shell, shell==='exec_command'?{cmd:'printf shell-marker'}:{command:'printf shell-marker'}]
  ] : calls;
  const call=sequence[step++];
  if (call) {
    const item={type:'function_call',name:call[0],arguments:JSON.stringify(call[1]),call_id:'call_'+step,id:'fc_'+step,status:'completed'};
    send('response.output_item.added',{output_index:0,item:{...item,arguments:'',status:'in_progress'}});
    send('response.output_item.done',{output_index:0,item});
  } else {
    const item={type:'message',id:'msg_done',role:'assistant',content:[{type:'output_text',text:'OK'}],status:'completed'};
    send('response.output_item.added',{output_index:0,item:{...item,content:[],status:'in_progress'}});
    send('response.output_item.done',{output_index:0,item});
  }
  send('response.completed',{response:{id:rid,status:'completed',output:[],usage:{input_tokens:10,output_tokens:1,total_tokens:11}}}); res.end();
});
upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
const origin='http://127.0.0.1:'+upstream.address().port;
await writeFile(home+'/config.toml','[model_providers.fixture]\nname="fixture"\nbase_url="'+origin+'/v1"\nwire_api="responses"\nsupports_websockets=false\n');
const client=new CodexClient([], 'worker',home,'fixture');
const runner={inspect:async()=>({path:'/usr/local/bin/codex',version:'release',authentication:'chatgpt',status:'fixture'}),run:client.run.bind(client)};
const app=createCodexWorker(runner,jobs);
const socket=root+'/worker.sock';await app.listen({path:socket});
try {
  const remote=new RemoteCodexRunner(socket);
  await remote.run({cliPath:'worker',workspace:root,allowWrite:true,workDirectoryId:id,allowCodeExecution:false,
    ephemeral:true, model:'gpt-5.4', prompt:'Exercise the configured tools using synthetic data.', tools:{
      definitions:[{type:'function',name:'fastkore_LookupSample',description:'Read sample',inputSchema:{type:'object',properties:{key:{type:'string'}},required:['key']}}],
      call:async(name,args)=>{assert.equal(name,'fastkore_LookupSample');const response=await fetch(origin+'/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:1,jsonrpc:'2.0',method:'tools/call',params:{name:'LookupSample',arguments:args}})});return {success:true,text:(await response.json()).result.content[0].text};}
    }},async event=>events.push(event),AbortSignal.timeout(60000));
  const names=inventories[0].map(t=>t.name??t.type);
  console.log('Tools advertised:',names);
  assert.ok(!names.some(n=>['exec_command','shell_command','shell','write_stdin','local_shell','code_mode'].includes(n)));
  const out=n=>JSON.stringify(results.find(r=>r.call_id==='call_'+n)?.output);
  assert.match(out(1),/выключено/i);assert.match(out(2),/unsupported|unknown|unavailable|not found|not available/i);
  assert.equal(await readFile(jobs+'/'+id+'/output/sample.py','utf8'),'print(123)');
  assert.match(out(4),/print\(123\)/);assert.equal(mcpReads,1);assert.match(out(5),/sample-record-91/);
  const types=events.map(e=>e.codeActivity?.action).filter(Boolean);
  assert.ok(types.includes('code.blocked'));assert.ok(types.includes('code.file'));assert.ok(!types.includes('code.executed'));
  positive=true; step=0; events.length=0; inventories.length=0; results.length=0;
  await remote.run({cliPath:'worker',workspace:root,allowWrite:true,workDirectoryId:id,ephemeral:true,model:'gpt-5.4',
    prompt:'Run the two harmless positive controls.'},async event=>events.push(event),AbortSignal.timeout(60000));
  assert.match(out(1),/314159/);assert.match(out(2),/shell-marker/);
  assert.ok(events.some(e=>e.codeActivity?.action==='code.executed' && e.codeActivity.source==='Python'));
  assert.ok(events.some(e=>e.codeActivity?.action==='code.executed' && e.codeActivity.source==='shell'));
  console.log('PASS: enabled control actually ran harmless Python and shell; both produced execution evidence.');
  console.log('PASS: Python denied before spawn; shell unavailable; file write/read and MCP tools/call succeeded; blocked and file audit markers received.');
} catch(e) {console.error('Observed steps:',step,'tools:',inventories[0]?.map(t=>t.name??t.type),'results:',results.slice(-5));throw e;}
finally {await app.close();upstream.closeAllConnections();upstream.close();}
