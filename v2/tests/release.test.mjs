import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { decode, encode, preferences, defaults, key, sections, themes } from '../release/dist/state.js';
import { cast, samples, search, pins, shortcuts, world } from '../release/dist/samples.js';
import { icons } from '../release/dist/icons.js';

const read = name => readFile(new URL('../release/' + name, import.meta.url), 'utf8');
const manifest = JSON.parse(await read('manifest.json'));
test('TT manifest, isolated files, same-version relative imports only', async () => {
  const suffix = '?ver=' + manifest.version;
  assert.equal(manifest.js, 'dist/index.js' + suffix);
  assert.equal(manifest.auto_update, false);
  assert.equal(manifest.display_name, 'Mnemosyne Next');
  assert.equal(manifest.homePage, 'https://github.com/Roballz/liminal-axis-mnemosyne-next');
  assert(!('generate_interceptor' in manifest));
  assert(!('css' in manifest));
  const names = await readdir(new URL('../release/dist/', import.meta.url));
  assert.deepEqual(names.sort(), ['app.js', 'chat-settings.js', 'chat.js', 'draft.js', 'fonts', 'gestures.js', 'icons.js', 'index.js', 'layers.js', 'media.js', 'reading.js', 'samples.js', 'state.js', 'style.css', 'tt-back.js', 'updates.js']);
  for (const name of names) {
    if (name==='fonts') continue;
    const source = await read('dist/' + name);
    assert(!source.includes('__VERSION__'));
    if (!name.endsWith('.js')) continue;
    assert.doesNotMatch(source, /extension_settings|generateInterceptor|registerMacro|eventSource|XMLHttpRequest|setInterval\(/);
    if (!['media.js','chat-settings.js'].includes(name)) assert.doesNotMatch(source,/indexedDB/);
    if (name!=='chat.js') assert.doesNotMatch(source,/setTimeout\(/);
    if (name !== 'updates.js') assert.doesNotMatch(source, /SillyTavern|\bfetch\b|raw\.githubusercontent/);
    for (const [, path, query] of source.matchAll(/['"]\.\/([\w.]+)(\?[^'"]+)?['"]/g)) {
      if (name==='media.js' && path==='fonts') continue;
      assert(names.includes(path),path+' in '+name);
      assert.equal(query, suffix);
    }
  }
  const entry = await read('dist/index.js');
  assert.match(entry, /await Promise\.all\(\[import\(/);
  assert.doesNotMatch(entry, /localStorage|^import /m);
  assert(Buffer.byteLength(entry) < 5000);
});
test('three R4 covers and three portraits are local, icons include attribution', async () => {
  assert.equal(sections.length, 6);
  assert.equal(themes.length, 3);
  const css = await read('dist/style.css');
  assert.equal((css.match(/url\(/g) || []).length, 6);
  for (const [, data] of css.matchAll(/url\(data:image\/webp;base64,([\w+/=]+)\)/g)) {
    assert.equal(Buffer.from(data, 'base64').toString('ascii', 8, 12), 'WEBP');
  }
  assert.match(await read('dist/icons.js'), /Copyright .* Lucide/);
  for (const sample of Object.values(samples)) assert(icons[sample.icon]);
});
test('sample paths are closed, multi-term lookup stays local', () => {
  for (const id of [...pins, ...cast, ...Object.values(world).flat(), ...shortcuts.map(x => x[0]),
    ...Object.values(samples).flatMap(x => x.links)]) assert(samples[id], id);
  assert(search('林澈 m-7').includes('last'));
  assert.deepEqual(search('<script>'), []);
  assert.equal(cast.length, 3);
});
test('one read, no writes on startup or repeated selection, only recoverable settings', () => {
  const data = new Map([['daily', 'unchanged']]);
  let reads = 0, writes = 0;
  const store = () => ({
    getItem(k) { assert.equal(k, key); reads++; return data.get(k) ?? null; },
    setItem(k, v) { assert.equal(k, key); writes++; data.set(k, v); }
  });
  const prefs = preferences(store);
  assert.deepEqual(prefs.value, defaults);
  assert.equal(writes, 0);
  const next = { ...defaults, theme: 2, size: 18, nav: 'bottom', reopen: 'home' };
  prefs.set({ ...next, ignored: 'secret' });
  assert(!prefs.set(next));
  assert.equal(data.get(key), encode(next));
  assert.equal(data.get('daily'), 'unchanged');
  assert.deepEqual([reads, writes], [1, 1]);
  assert.deepEqual(preferences(store).value, next);
});
test('invalid inputs, incompatible versions and inaccessible storage are contained', () => {
  for (const raw of ['{', '{}', '{"version":2}', encode({ ...defaults, size: 999 })]) {
    assert.throws(() => decode(raw));
    const prefs = preferences(() => ({ getItem: () => raw, setItem: assert.fail }));
    assert.deepEqual(prefs.value, defaults);
    assert(prefs.warning);
  }
  const blocked = preferences(() => { throw new Error('blocked'); });
  blocked.set({ ...defaults, nav: 'top' });
  assert.equal(blocked.value.nav, 'top');
  assert.match(blocked.warning, /当前页面/);
});
