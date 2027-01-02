// Independent of the historical package, its bundler and its dist/ directory.
import { readFile, mkdir, writeFile, rm, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';

const root = new URL('./', import.meta.url);
const read = name => readFile(new URL(name, root), 'utf8');
const out = new URL('release/', root);
const emit = (name, data) => writeFile(new URL(name, out), data);
const { version, releaseNotes } = JSON.parse(await read('package.json'));
assert.match(version, /^0\.\d+\.\d+$/);
const r4 = (await read('../docs/prototypes/Mnemosyne-v2-Prototypes-R4.html')).replaceAll('\r\n', '\n');
// Pin the exact Git blob reviewed as R4. Extract static artwork only. Never run the prototype.
assert.equal(createHash('sha1').update('blob ' + Buffer.byteLength(r4) + '\0' + r4).digest('hex'),
  '01fe9a35f7a363f5c8047eccb873cbd94fee3ba7', 'Review the updated R4 asset source before building');
const art = [...r4.matchAll(/\.(theme[012]|pic[012])\{(?:--generic|background-image):url\(data:image\/webp;base64,[\w+/=]+\)\}/g)];
assert.equal(new Set(art.map(m => m[1])).size, 6);
const icons = Object.fromEntries([...r4.matchAll(/<g id="ic-(\w+)">([\s\S]*?)<\/g>/g)].map(m => [m[1], m[2]]));
const license = r4.match(/<!-- (ISC License[\s\S]+?) -->/)[1];
const used = ('House Layers Orbit GitFork LibraryBig LayoutGrid Database Globe Waypoints FolderOpen Cpu ' +
  'Landmark BookOpen Compass Feather Library Folders Search Settings ChevronsDown ChevronLeft ' +
  'ChevronRight ArrowUpRight Clock3 MapPin GitBranch ShieldCheck Map ScanLine FileClock Bookmark ' +
  'History Package Users UserRound Waves Radio Anchor NotebookText Info Check LockKeyhole ' +
  'Sailboat AudioLines BookOpenText ListChecks').split(' ');
const paths = {};
for (const name of used) {
  assert(icons[name], 'Missing R4 icon ' + name);
  paths[name] = icons[name];
}
const manifest = {
  display_name: 'Mnemosyne Next', loading_order: 100, requires: [], optional: [],
  js: 'dist/index.js?ver=' + version, author: 'Roballz', version,
  homePage: 'https://github.com/Roballz/liminal-axis-mnemosyne-next',
  release_notes: releaseNotes, auto_update: false, minimum_client_version: '1.12.13'
};
await rm(out, { recursive: true, force: true });
await mkdir(new URL('dist/', out), { recursive: true });
await emit('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
await emit('dist/icons.js', '/* ' + license + ' */\nexport const icons = ' + JSON.stringify(paths, null, 2) + ';\n');
await emit('dist/style.css', await read('src/style.css') + '\n' + art.map(m => m[0]).join('\n') + '\n');
await mkdir(new URL('dist/fonts/',out));
for (const family of ['LXGWWenKai','SourceHanSansCN','SourceHanSerifCN','ZhuqueFangsong']) {
  for (const ext of ['-Regular.woff2','-LICENSE.txt']) {
    const file = 'fonts/' + family + ext;
    await copyFile(new URL(file,root), new URL('dist/'+file,out));
  }
}
const css = JSON.stringify(await read('src/chat.css'));
for (const name of ['chat.js','chat-settings.js','draft.js','layers.js','media.js','index.js', 'app.js', 'state.js', 'samples.js', 'gestures.js', 'tt-back.js', 'reading.js', 'updates.js']) {
  await emit('dist/' + name, (await read('src/' + name)).replaceAll('__VERSION__', version).replace('__CHAT_CSS__', () => css));
}
await emit('README.md', (await read('install.md')).replaceAll('__VERSION__', version));
console.log('Mnemosyne Next', version, fileURLToPath(out));
