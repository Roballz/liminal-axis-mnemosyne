import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyStroke } from '../release/dist/gestures.js';
import { hostBack } from '../release/dist/tt-back.js';
import { decode, encode, preferences, defaults } from '../release/dist/state.js';

test('old v1 preferences receive defaults for new fields, without a migration write', () => {
  const old = { theme: 1, size: 16, nav: 'bottom', reopen: 'resume' };
  const prefs = preferences(() => ({ getItem: () => encode(old), setItem: assert.fail }));
  assert.deepEqual(prefs.value, { ...defaults, ...old, swipe: true, retap: true });
  assert.deepEqual(decode(encode({ ...old, swipe: false })), { ...defaults, ...old, retap: true, swipe: false });
  assert.throws(() => decode(encode({ ...old, swipe: 1 })));
  assert.throws(() => decode(encode({ ...old, retap: null })));
});

const stroke = (x,y,ms,flags) => classifyStroke(
  { x: 0, y: 0, slide: true, current: true, time: 100, ...flags },
  { clientX: x, clientY: y, timeStamp: 100+ms }
);
test('tap, hold and downward strokes across the bar', () => {
  assert.equal(stroke(3,3,140), 'tap');
  assert.equal(stroke(0,0,449), 'tap');
  assert.equal(stroke(2,-1,450), 'collapse');
  assert.equal(stroke(0,0,650,{ current: false }), 'cancel');
  assert.equal(stroke(5,20,80,{ current: false, moved: true }), 'collapse');
});
test('cancel dominant sideways, diagonal, upward, disabled, interrupted and dragged holds', () => {
  for (const args of [[25,12,100],[20,25,100],[0,-18,100],[0,12,100],[0,0,720,{moved:true}],
    [0,24,80,{slide:false}],[0,32,80,{cancelled:true}]]) assert.equal(stroke(...args),'cancel');
});

const tick = () => new Promise(resolve => setImmediate(resolve));
function setup() {
  const host = {};
  const modal = { open:true, isConnected:true, getRootNode:()=>({host}), querySelector:()=>null };
  globalThis.document = {activeElement:host};
  return modal;
}
test('late host module cannot register after collapse or register twice on rapid reopen', async t => {
  const modal = setup();
  t.after(() => { delete globalThis.document; });
  let ready, calls = 0, registrations = 0;
  const pending = new Promise(resolve => { ready = resolve; });
  const stack = [];
  const adapter = hostBack(modal, () => { calls++; }, () => pending);
  adapter.attach();
  adapter.detach();
  ready(callback => {
    registrations++;
    stack.push(callback);
    return () => stack.splice(stack.indexOf(callback), 1);
  });
  await tick();
  assert.equal(stack.length, 0);
  adapter.attach(); adapter.detach(); adapter.attach();
  await tick();
  assert.equal(registrations, 1);
  const stale = stack[0];
  assert.equal(stale(), true);
  document.activeElement = {};
  assert.equal(stale(), false);
  document.activeElement = modal.getRootNode().host;
  adapter.detach(); adapter.detach();
  assert.equal(stack.length, 0);
  adapter.attach(); await tick();
  assert.equal(stale(), false);
  assert.equal(stack[0](), true);
  assert.equal(calls, 2);
  modal.isConnected = false;
  assert.equal(stack[0](), false);
  adapter.detach();
  assert.equal(stack.length, 0);
});
test('a missing or unavailable host stack leaves manual navigation available', async t => {
  const modal = setup();
  t.after(() => { delete globalThis.document; });
  for (const load of [async () => null, async () => { throw Error('unavailable'); },
    async () => () => undefined, async () => () => { throw Error('integration failed'); }]) {
    const adapter = hostBack(modal, assert.fail, load);
    adapter.attach(); await tick();
    assert.match(adapter.status, /当前导航返回/);
    adapter.detach();
  }
});
