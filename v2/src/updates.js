// Host adapter for Next only. Never send host headers or application data to GitHub.
export const current = '__VERSION__';
const folder = 'liminal-axis-mnemosyne-next';
const home = 'https://github.com/Roballz/' + folder;
const remote = 'https://raw.githubusercontent.com/Roballz/' + folder + '/main/manifest.json';
const valid = v => typeof v === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v);
export function newer(a, b) {
  if (!valid(a) || !valid(b)) return false;
  const left = a.split('.').map(Number), right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i];
  return false;
}
function versionOf(manifest) {
  if (manifest?.homePage !== home || manifest.display_name !== 'Mnemosyne Next' ||
      !valid(manifest.version) || manifest.js !== 'dist/index.js?ver=' + manifest.version) {
    throw Error('版本清单与 Next 不符');
  }
  return manifest.version;
}

export function targetOf(url, extensions) {
  const path = new URL(url).pathname;
  if (!path.endsWith('/third-party/' + folder + '/dist/updates.js')) throw Error('请从 Next 独立仓库安装');
  const matches = extensions.filter(x => x?.name === 'third-party/' + folder);
  if (matches.length !== 1 || !['local','global'].includes(matches[0].type)) {
    throw Error('无法唯一确认 Next 的安装目录');
  }
  return { extensionName: folder, global: matches[0].type === 'global' };
}
export function verifySource(info) {
  if (!['main','refs/heads/main'].includes(info?.currentBranchName) ||
      ![home,home+'.git'].some(url => info.remoteUrl?.replace(/\/$/,'').toLowerCase() === url.toLowerCase())) {
    throw Error('安装来源不是 Next 的 main 分支，请在扩展管理中核对');
  }
}

async function connectHost() {
  if (!window.SillyTavern?.getContext) throw Error('请在宿主扩展管理中更新');
  const url = new URL('script.js', document.baseURI);
  if (url.origin !== location.origin) throw Error('宿主地址异常');
  const api = await import(url.href);
  if (typeof api.getRequestHeaders !== 'function' || typeof api.isGenerating !== 'function') {
    throw Error('无法核对宿主状态，请在扩展管理中更新');
  }
  return {
    headers: () => api.getRequestHeaders(),
    busy() {
      if (api.isGenerating() || api.hasActiveAgentRun?.()) return '请等生成结束';
      if (document.querySelector('#send_textarea')?.value?.trim() ||
          document.querySelector('#chat .mes_edit_textarea')) return '请先保存聊天草稿';
      return '';
    }
  };
}

export function createUpdates({
  url = import.meta.url, doc = document, send = window.fetch.bind(window), host = connectHost,
  notify = () => {}, guard = () => '', reload = () => location.reload(),
  time = () => Date.now(), later = setTimeout, clear = clearTimeout
} = {}) {
  const enabled = new URL(url).pathname.endsWith('/third-party/' + folder + '/dist/updates.js');
  const state = { current, latest:'', notes:'', checking:false, updating:false,
    ready:false, uncertain:false, available:false, error:'', enabled };
  let alive = true, timer, deadline, request, previous = -Infinity, failures = 0, context;
  const publish = patch => {
    if (!alive) return;
    Object.assign(state, patch);
    notify(state);
  };
  const stopClock = () => { clear(timer); timer = undefined; };
  function schedule(delay) {
    stopClock();
    if (!alive || !enabled || doc.hidden || state.ready || state.uncertain || state.updating || state.checking) return;
    timer = later(() => check(), delay);
  }
  function foreground() {
    if (doc.hidden) stopClock();
    else schedule(Math.max(0, 10000 - (time() - previous)));
  }
  async function json(address, init, limit = 10000) {
    if (!alive) throw Error('已卸载');
    const ctrl = new AbortController();
    request = ctrl;
    try {
      const read = async () => {
        const response = await send(address, { ...init, cache:'no-store', signal:ctrl.signal });
        if (!response.ok) throw Error('HTTP ' + response.status);
        return response.json();
      };
      return await Promise.race([read(), new Promise((_, reject) => {
        deadline = later(() => { reject(Error('请求超时')); ctrl.abort(); }, limit);
      })]);
    } finally {
      clear(deadline);
      request = undefined;
    }
  }
  async function check(manual = false) {
    if (!alive || !enabled || state.checking || state.updating || state.ready || state.uncertain ||
        (!manual && doc.hidden)) return;
    stopClock();
    previous = time();
    publish({ checking:true });
    try {
      const data = await json(remote + '?t=' + previous, { credentials:'omit', referrerPolicy:'no-referrer' });
      const latest = versionOf(data);
      failures = 0;
      publish({ checking:false, latest, available:newer(latest,current), error:'',
        notes: typeof data.release_notes === 'string' ? data.release_notes.slice(0,500) : '' });
    } catch {
      failures++;
      publish({ checking:false, error:'检查失败，请检查网络后重试。' });
    } finally {
      schedule(Math.min(600000, 60000 * 2 ** Math.min(failures, 4)));
    }
  }
  function idle() {
    if (!alive || doc.hidden) throw Error('请回到 Next 后继续');
    const reason = guard() || context?.busy();
    if (reason) throw Error(reason);
  }
  function refresh() {
    if (!alive || !state.ready) return;
    try {
      idle();
      reload();
    } catch (error) { publish({ error: error.message + '，再点刷新启用。' }); }
  }
  async function install(expectedVersion) {
    if (!alive || !enabled || !state.available || expectedVersion !== state.latest ||
        state.updating || state.checking || state.ready || state.uncertain) return;
    stopClock();
    publish({ updating:true, error:'' });
    let submitted = false;
    try {
      context = await host();
      idle();
      const list = await json('/api/extensions/discover', { headers:context.headers() });
      const target = targetOf(url,list);
      const post = path => json('/api/extensions/' + path, {
        method:'POST', headers:context.headers(), body:JSON.stringify(target)
      }, path === 'update' ? 90000 : 20000);
      const source = await post('version');
      verifySource(source);
      idle();
      submitted = true;
      const receipt = await post('update');
      if (typeof receipt?.isUpToDate !== 'boolean') throw Error('未收到更新回执');
      // A successful HTTP status alone may mean the host still has the old build.
      const local = new URL('../manifest.json', url);
      local.searchParams.set('t', String(time()));
      let manifest;
      try {
        manifest = await json(local.href, { credentials:'same-origin' });
      } catch {
        // Some hosts cache or hide extension files. Verify the deployed commit instead.
        const after = await post('version');
        verifySource(after);
        const hash = receipt.shortCommitHash;
        if (!source.currentCommitHash || !/^[0-9a-f]{7,40}$/i.test(hash) ||
            !after.currentCommitHash?.startsWith(hash) || after.currentCommitHash === source.currentCommitHash) {
          throw Error('未能核实更新');
        }
      }
      if (manifest !== undefined && newer(expectedVersion, versionOf(manifest))) throw Error('本地版本仍旧');
      publish({ ready:true, available:false, updating:false });
      refresh();
    } catch (error) {
      if (!alive) return;
      publish({ updating:false, uncertain:submitted, error: submitted ?
        '更新结果未确认，请到扩展管理核对已安装版本。未自动刷新。' :
        (error instanceof TypeError ? '无法连接宿主，请稍后再试。' : error.message) });
      schedule(60000);
    }
  }
  if (enabled) {
    doc.addEventListener('visibilitychange', foreground);
    schedule(1800);
  }
  return { state, check, install, refresh, dispose() {
    alive = false;
    doc.removeEventListener('visibilitychange', foreground);
    stopClock();
    clear(deadline);
    request?.abort();
  }};
}
