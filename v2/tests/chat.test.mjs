import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {defaults, decode, encode, ranges,topics} from '../release/dist/state.js';
import {allows, point} from '../release/dist/chat.js';
import {builtin, fontLoader, importFont} from '../release/dist/media.js';

test('all UI sizes round-trip independently of prose, including old index values',()=>{
  for(const size of [10,12,14,16,18]) {
    const settings=decode(encode({...defaults,size,textSize:22,font:'hei',shape:'diamond',dock:'half',tap:'map'}));
    assert.equal(settings.size,size);
    assert.equal(settings.textSize,22);
    assert.equal(settings.tap,'map');
  }
  for(const [k,[min,max]] of Object.entries(ranges)) {
    for(const n of [min-1,max+1,null,{},String(min)]) assert.throws(()=>decode(encode({...defaults,[k]:n})));
    for(const n of [min,max]) assert.equal(decode(encode({...defaults,[k]:n}))[k],n);
  }
  for(const patch of [{font:'upload',fontId:'../../file'}, {tap:'send'}, {symbol:'url()'}, {manual:'always'}])
    assert.throws(()=>decode(encode({...defaults,...patch})));
  assert(!encode(decode(encode({...defaults,blob:'bytes',draft:'text'}))).includes('bytes'));
});
test('edge, half and free positions survive changes in available travel',()=>{
  assert.deepEqual(point({...defaults,x:48,y:25},100,200),[0,50]);
  assert.deepEqual(point({...defaults,dock:'free',x:80,y:25},100,200),[80,50]);
  for (const x of [25,75]) {
    const [px,py]=point({...defaults,dock:'half',x,y:100,diameter:50},200,300);
    assert.equal(py,300);
    assert.equal(px,x<50?-21:221);
  }
});
test('severe guard cannot be filtered, recall and automatic backups start quiet',()=>{
  for(const k of Object.keys(topics)) {
    assert(allows({...defaults,[k]:'off'},k,'guard'));
    assert(!allows({...defaults,[k]:'off'},k,'error'));
    assert(allows(defaults,k,'error'));
    assert.equal(allows(defaults,k,'normal'),!['recall','backup'].includes(k));
  }
});
test('four exact local WOFF2 files and matching license texts in distribution',async()=>{
  const dir=new URL('../release/dist/fonts/',import.meta.url);
  assert.equal((await readdir(dir)).length,8);
  for(const [,stem] of Object.values(builtin)) {
    for(const suffix of ['-Regular.woff2','-LICENSE.txt']) {
      const name=stem+suffix;
      const bytes=await readFile(new URL(name,dir));
      assert(bytes.equals(await readFile(new URL('../fonts/'+name,import.meta.url))));
      if(suffix.endsWith('.txt')) assert.match(bytes.toString(),/OPEN FONT LICENSE/i);
      else assert.equal(bytes.toString('ascii',0,4),'wOF2');
    }
  }
});
test('selected resource only, same selection reuses in-flight face, late loads cannot replace it',async t=>{
  const calls=[], loaded=new Set(), reports=[];
  globalThis.document={fonts:loaded};
  globalThis.FontFace=class { constructor(family,src){ this.family=family;this.src=src; }
    load(){ return new Promise((resolve,reject)=>calls.push({done:()=>resolve(this),reject})); }
  };
  t.after(()=>{delete globalThis.document;delete globalThis.FontFace;});
  const loader=fontLoader(n=>reports.push(n));
  const use=(font,visible=true)=>loader.use({...defaults,font},visible);
  use('system');use('wenkai',false);
  assert.equal(calls.length,0);
  use('wenkai');use('wenkai');use('hei');
  assert.equal(calls.length,2);
  calls[1].done();calls[0].done();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual([...loaded].map(f=>f.family),['MnemNext-hei']);
  use('hei',false);use('hei');
  assert.equal(calls.length,2);
  use('song');calls[2].reject(Error('missing'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(reports.at(-1),/系统字体/);
  assert.equal(loaded.size,0);
  loader.reset();
  for(const file of [{name:'font.exe',size:10},{name:'bad.otf',size:0},{name:'huge.woff',size:49*1024*1024}])
    await assert.rejects(importFont(file));
});

import {splitDraft} from '../release/dist/draft.js';
test('long drafts preserve paragraphs, astral characters, selected spans and cursor boundaries',()=>{
  const text='长'.repeat(3599)+'🌊'+'\n合成材料'.repeat(8500);
  for(const [a,b] of [[0,0],[3599,3601],[3000,11000],[text.length,text.length],[9900,9900]]) {
    const {chunks,index,start,end}=splitDraft(text,a,b);
    assert.equal(chunks.join(''),text);
    assert.equal(chunks[index].slice(start,end),text.slice(a,b));
    assert.equal(chunks.slice(0,index).join('').length+start,a);
    assert(!chunks.some(s=>/[\uD800-\uDBFF]$/.test(s)));
  }
});
