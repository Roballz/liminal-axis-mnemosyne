import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, encode, decode, densityFor, scopes } from '../release/dist/state.js';
import { chooseDensity, scopeFor } from '../release/dist/reading.js';

test('inheritance goes from global to module to specific world list', () => {
  let value = chooseDensity(defaults,'global',2);
  for(const scope of Object.keys(scopes)) assert.equal(densityFor(value,scope),'compact');
  value = chooseDensity(value,'world',0);
  value = chooseDensity(value,'people',3);
  assert.equal(densityFor(value,'items'),'roomy');
  assert.equal(densityFor(value,'people'),'minimal');
  assert.equal(densityFor(value,'memory'),'compact');
  value = chooseDensity(value,'people');
  assert.equal(densityFor(value,'people'),'roomy');
  assert.deepEqual(decode(encode(value)),value);
  assert.deepEqual(defaults.overrides,{});
  assert.equal(scopeFor(0,0,'roster'),'people');
  assert.equal(scopeFor(2,1,'search'),'search');
  assert.equal(scopeFor(2,2,'tab:2'),'places');
});
test('old preferences migrate in memory. No arbitrary style, unknown module or invalid number', () => {
  const old = {theme:1,size:18,nav:'bottom',reopen:'home'};
  const value = decode(encode(old));
  assert.equal(value.textSize,18);
  assert.equal(value.density,'standard');
  for (const invalid of [{textSize:23},{textSize:14.1},{spacing:1.51},{spacing:2.5},
    {overrides:{people:'broken'}},{overrides:{unknown:'minimal'}},{custom:'url(https://bad.test)'},
    {custom:'a";display:none;'},{motion:'broken'}]) {
    assert.throws(()=>decode(encode({...old,...invalid})));
  }
  assert.equal(decode(encode({...old,custom:'霞鹜文楷 (SC)'})).custom,'霞鹜文楷 (SC)');
});
