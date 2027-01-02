// Only UI assets live here. List labels without reading any of the binary records.
export const builtin = {
  wenkai: ['霞鹜文楷','LXGWWenKai'], song: ['思源宋体','SourceHanSerifCN'],
  hei: ['思源黑体','SourceHanSansCN'], zhuque: ['朱雀仿宋','ZhuqueFangsong']
};
let connection;
function open() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const request = indexedDB.open('mnemosyne.next.media', 1);
    request.onupgradeneeded = () => {
      for (const key of ['labels','files']) request.result.createObjectStore(key);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = null; };
      resolve(db);
    };
  }).catch(error => { connection = null; throw error; });
  return connection;
}
async function transact(write, run) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['labels','files'],write ? 'readwrite' : 'readonly');
    tx.onabort = () => reject(tx.error);
    const result = run(tx.objectStore('labels'),tx.objectStore('files'));
    tx.oncomplete = () => resolve(result?.result);
  });
}
const read = id => transact(false, (_,files) => files.get(id));
export const fontList = () => transact(false, labels => labels.getAll());
export const removeFont = id => transact(true,(labels,files) => { labels.delete(id); files.delete(id); });
export const readPhoto = () => read('ball');
export const erasePhoto = () => transact(true,(_,files) => files.delete('ball'));

export async function importPhoto(file) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 8*1024*1024) throw Error('请选择 8 MiB 以内的 PNG、JPG 或 WebP。');
  const url = URL.createObjectURL(file);
  const img = new Image();
  try {
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 192;
    const w = img.naturalWidth, h = img.naturalHeight, side = Math.min(w,h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img,(w-side)/2,(h-side)/2,side,side,0,0,192,192);
    const blob = await new Promise(resolve => canvas.toBlob(resolve,'image/png'));
    if (!blob) throw Error('无法读取图片');
    await transact(true,(_,files) => files.put(blob,'ball'));
    return blob;
  } finally { URL.revokeObjectURL(url); }
}

function face(id, source) {
  if (!document.fonts || typeof FontFace !== 'function') throw Error('当前环境不支持加载字体。');
  return new FontFace('MnemNext-' + id, source).load();
}
export async function importFont(file) {
  if (!/\.(ttf|otf|woff2?)$/i.test(file.name) || !file.size || file.size > 48*1024*1024)
    throw Error('请选择 48 MiB 以内的 TTF、OTF、WOFF 或 WOFF2 字体。');
  const id = 'f' + [...crypto.getRandomValues(new Uint8Array(12))].map(n=>n.toString(16).padStart(2,'0')).join('');
  const label = file.name.slice(0,100);
  const blob = file.slice();
  const loaded = await fromBlob(id, blob);
  await transact(true,(labels,files) => { labels.put({id,label},id); files.put(blob,id); });
  return {id,label,loaded};
}
async function fromBlob(id, blob) {
  if (!blob) throw Error('此设备缺少该字体，请重新导入。');
  const url = URL.createObjectURL(blob);
  try { return await face(id, 'url("' + url + '")'); }
  finally { URL.revokeObjectURL(url); }
}
export function fontLoader(report) {
  let active;
  function reset() {
    if (active?.loaded) document.fonts.delete(active.loaded);
    active = undefined;
  }
  function use(prefs, visible, imported) {
    const info = builtin[prefs.font];
    const id = info ? prefs.font : prefs.font === 'upload' ? prefs.fontId : '';
    if (id === active?.id) { report(active.note); return; }
    reset();
    if (!id || !visible) { report(''); return; }
    const slot = active = {id, note:'正在加载字体…'};
    report(slot.note);
    async function load() {
      if (imported?.id === id) return imported.loaded;
      if (info) {
        const url = new URL('./fonts/' + info[1] + '-Regular.woff2', import.meta.url);
        return face(id, 'url("' + url.href + '") format("woff2")');
      }
      const blob = await read(id);
      if (slot === active) return fromBlob(id,blob);
    }
    load().then(font => {
      if (slot !== active) return;
      document.fonts.add(font);
      slot.loaded = font;
      report(slot.note = '');
    }).catch(() => {
      if (slot === active) report(slot.note = '未能加载字体，暂用系统字体。请检查安装或重新导入。');
    });
  }
  return {use,reset};
}
