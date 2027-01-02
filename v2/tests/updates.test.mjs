import test from 'node:test';
import assert from 'node:assert/strict';
import { createUpdates, current, newer, targetOf, verifySource } from '../release/dist/updates.js';

const repo = 'https://github.com/Roballz/liminal-axis-mnemosyne-next';
const name = 'third-party/liminal-axis-mnemosyne-next';
const url = 'https://host/scripts/extensions/' + name + '/dist/updates.js?ver=' + current;
const item = { name, type:'local' };
const release = (version='0.10.0') => ({
  version, js:'dist/index.js?ver=' + version, display_name:'Mnemosyne Next', homePage:repo, release_notes:'变更说明'
});
const info = { currentBranchName:'main', remoteUrl:repo + '.git', currentCommitHash:'abcdef0123' };
const receipt = {isUpToDate:false,shortCommitHash:'1234567'};
function fixture(t, patch={}) {
  const doc = new EventTarget();
  doc.hidden = false;
  const log = [], timers = new Map();
  let clock = 123;
  const status = { reloads:0, busy:'', guard:'', latest:release(), source:info, local:release(), list:[item], receipt };
  const send = async (address, init) => {
    log.push({address,init});
    let data;
    if (address.startsWith('https://raw.')) data = status.latest;
    else if (address.endsWith('discover')) data = status.list;
    else if (address.endsWith('version')) data = status.source;
    else if (address.endsWith('update')) data = status.receipt;
    else if (address.startsWith('https://host/')) data = status.local;
    else assert.fail(address);
    if (typeof data === 'function') data = await data(init);
    return {ok: !!data,status: data?200:503,json: async()=>data};
  };
  const api = createUpdates({url, doc, send, guard:()=>status.guard, reload:()=>status.reloads++,
    host:async()=>({headers:()=>({'Content-Type':'application/json','X-CSRF-Token':'test'}),busy:()=>status.busy}),
    later(fn,ms){timers.set(fn,ms); return fn;}, clear:fn=>timers.delete(fn), time:()=>clock, ...patch});
  const advance = async () => {
    const [fn,ms] = timers.entries().next().value;
    timers.delete(fn); clock+=ms; await fn();
  };
  t.after(()=>api.dispose());
  return { api, doc, log, timers, advance, status, install:()=>api.install(api.state.latest) };
}
test('version order, exact folder, scope, branch and remote',()=>{
  assert(newer('0.10.0','0.9.9'));
  for (const v of ['0.3.0','0.2.99','0.10.0-beta','99999999.0.0','']) assert(!newer(v,'0.3.0'));
  assert.deepEqual(targetOf(url,[{...item,type:'global'}]),{extensionName:'liminal-axis-mnemosyne-next',global:true});
  for (const list of [[],[item,item],[{...item,type:'system'}]]) assert.throws(()=>targetOf(url,list));
  assert.throws(()=>targetOf(url.replace('-next',''),[item]));
  verifySource(info);
  for(const remoteUrl of [repo.replace('-next',''),repo+'.example',repo+'/extra','']) {
    assert.throws(()=>verifySource({...info,remoteUrl}));
  }
  assert.throws(()=>verifySource({...info,currentBranchName:'dev'}));
});
test('foreground scheduling deduplicates. Remote reads have no credentials, headers or chat data',async t=>{
  const {api,doc,timers,log,advance,status}=fixture(t);
  assert.deepEqual([...timers.values()],[1800]);
  await advance();
  assert.equal(api.state.available,true);
  assert.equal(api.state.notes,'变更说明');
  assert.deepEqual([...timers.values()],[60000]);
  const {address,init}=log[0];
  assert(address.startsWith('https://raw.githubusercontent.com/Roballz/liminal-axis-mnemosyne-next/main/manifest.json?t='));
  assert.equal(init.credentials,'omit');
  assert(!init.headers && !init.body);
  doc.hidden=true; doc.dispatchEvent(new Event('visibilitychange'));
  assert(!timers.size);
  doc.hidden=false;
  for(let i=0;i<5;i++) doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(timers.size,1);
  status.latest = null;
  await advance();
  assert(api.state.available && api.state.error);
  assert.deepEqual([...timers.values()],[120000]);
  status.latest = release(current);
  await advance();
  assert(!api.state.available && !api.state.error);
  api.dispose();
  assert(!timers.size);
});
test('one confirmed host update only, protected target and verified new build before reload',async t=>{
  const {api,install,log,status,timers}=fixture(t);
  await Promise.all([api.check(),api.check(true)]);
  await api.install('0.9.1');
  assert.equal(log.length,1);
  await Promise.all([install(),install()]);
  await install();
  assert.equal(status.reloads,1);
  assert.equal(log.length,5);
  const calls=log.filter(x=>x.init.method==='POST');
  assert.deepEqual(calls.map(x=>x.address),['/api/extensions/version','/api/extensions/update']);
  for(const {init} of calls) {
    assert.equal(init.headers['X-CSRF-Token'],'test');
    assert.deepEqual(JSON.parse(init.body),{extensionName:'liminal-axis-mnemosyne-next',global:false});
  }
  assert(api.state.ready && !timers.size);
});
test('busy, draft and source changes never submit the update', async t=>{
  const {api,status,log,install}=fixture(t);
  await api.check();
  status.guard='draft'; await install();
  status.guard='';status.busy='busy'; await install();
  assert.equal(log.length,1);
  status.busy=''; status.source={...info,remoteUrl:repo.replace('-next','')}; await install();
  status.source=()=>{status.busy='busy';return info;}; await install();
  assert(!log.some(x=>x.address.endsWith('update')) && !status.reloads);
});
test('late completion after closing defers refresh, without re-installing',async t=>{
  const {api,status,log,install}=fixture(t);
  await api.check();
  status.receipt=()=>{status.guard='closed';return receipt;};
  await install();
  assert(api.state.ready && !status.reloads);
  status.guard='';api.refresh();
  assert.equal(status.reloads,1);
  assert.equal(log.filter(x=>x.address.endsWith('update')).length,1);
});
test('stale local manifest, failed or malformed receipt never cause refresh or silent re-submit',async t=>{
  for(const result of [null,{},receipt]) {
    const {api,status,log,install}=fixture(t);
    status.local=release(current);status.receipt=result;
    await api.check();await install();await install();
    assert(api.state.uncertain && !status.reloads);
    assert.equal(log.filter(x=>x.address.endsWith('update')).length,1);
  }
});
test('read timeout and disposal release timers, preserve previous result and reject late actions',async t=>{
  const {api,status,advance,timers,install}=fixture(t);
  await api.check();
  status.latest=()=>new Promise(()=>{});
  const checking=api.check(true);
  await advance(); await checking;
  assert(api.state.available && api.state.error);
  status.receipt=()=>{api.dispose();return receipt;};
  await install();
  assert(!status.reloads && !timers.size);
});
test('hidden manifest requires a changed commit matching the receipt on the same branch', async t=>{
  for (const hash of ['1234567abc',info.currentCommitHash,'bcdef01234']) {
    const {api,status,install}=fixture(t);
    status.local=null;
    status.receipt=()=>{
      status.source={...info,currentCommitHash:hash};
      return receipt;
    };
    await api.check(); await install();
    assert.equal(status.reloads,hash.startsWith(receipt.shortCommitHash)?1:0);
  }
});
test('a new chat draft while installing prevents reload until saved',async t=>{
  const {api,status,install}=fixture(t);
  status.receipt=()=>{status.busy='draft';return receipt;};
  await api.check(); await install();
  assert(api.state.ready && !status.reloads);
  api.refresh();
  assert.equal(status.reloads,0);
  status.busy=''; api.refresh();
  assert.equal(status.reloads,1);
});
