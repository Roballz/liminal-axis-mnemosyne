// Menu adapter. The optional Android Back adapter lives in tt-back.js.
const hostId = 'mnemosyne-next-host';
const menuId = 'mnemosyne-next-menu-item';
const teardown = 'mnemosyne-next-dispose';
const title = 'Mnemosyne Next';

function install() {
  document.getElementById(hostId)?.dispatchEvent(new Event(teardown));
  const host = document.createElement('div');
  host.id = hostId;
  host.style.setProperty('display', 'contents', 'important');
  const root = host.attachShadow({ mode: 'open' });
  document.body.append(host);

  const entry = document.createElement('div');
  entry.className = 'extension_container interactable';
  entry.innerHTML = '<a class="list-group-item" href="#" id="' + menuId + '" title="' + title +
    '"><i class="fa-solid fa-layer-group" aria-hidden="true"></i><span>' + title + '</span></a>';
  const label = entry.querySelector('span');
  let preview, updater, chat, prefs, loading = false, disposed = false;
  function showUpdate() {
    const info = updater?.state;
    const msg = title + (info?.ready ? ' · 待刷新' : info?.available ? ' · 新版 ' + info.latest : '');
    if (!loading && label.textContent !== msg) label.textContent = msg;
    preview?.syncUpdates();
  }
  const updatesReady = import('./updates.js?ver=__VERSION__').then(({ createUpdates }) => {
    if (disposed) return;
    updater = createUpdates({
      notify: showUpdate,
      guard: () => preview?.updateGuard() ?? '请重新打开 Next'
    });
  }).catch(error => console.warn('[Mnemosyne Next] 版本检查不可用', error));

  function styles() {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./style.css?ver=__VERSION__', import.meta.url).href;
    return new Promise((resolve, reject) => {
      link.onload = resolve;
      link.onerror = () => reject(new Error('Next stylesheet failed to load'));
      root.append(link);
    });
  }

  const chatReady = Promise.all([import('./state.js?ver=__VERSION__'), import('./chat.js?ver=__VERSION__')])
    .then(([state,ui]) => {
      if (disposed) return;
      prefs = state.preferences();
      chat = ui.chatSurface(root,prefs,open);
    });
  chatReady.catch(error => console.warn('[Mnemosyne Next] 聊天入口不可用', error));
  entry.addEventListener('click', event => { event.preventDefault(); open('open'); });
  async function open(action) {
    if (loading || disposed) return;
    loading = true;
    try {
      if (!preview) {
        label.textContent = title + ' · 加载中…';
        const [app] = await Promise.all([import('./app.js?ver=__VERSION__'), styles(), updatesReady, chatReady]);
        if (disposed || !host.isConnected) return;
        preview = app.createPreview(root, updater, prefs, chat);
      }
      preview.open(action);
      loading = false;
      showUpdate();
      if (entry.parentElement?.id === 'extensionsMenu') entry.parentElement.style.display = 'none';
    } catch (error) {
      if (disposed) return;
      preview?.dispose();
      preview = undefined;
      root.querySelector('link')?.remove();
      label.textContent = title + ' · 加载失败，请重载扩展';
      console.error('[Mnemosyne Next]', error);
    } finally {
      loading = false;
    }
  }

  // While waiting for a lazy menu, observe insertions. Once attached, ignore chat subtree changes.
  let menu;
  const observer = new MutationObserver(() => {
    if (!host.isConnected) dispose();
    else if (!menu ? document.getElementById('extensionsMenu') : !entry.isConnected || entry.parentElement !== menu) mount();
  });
  function mount() {
    observer.disconnect();
    menu = document.getElementById('extensionsMenu');
    if (menu) {
      menu.append(entry);
      for (let node = menu; node; node = node.parentElement) {
        observer.observe(node, { childList: true });
        if (node === document.body) break;
      }
    } else {
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }
  function dispose() {
    disposed = true;
    observer.disconnect();
    updater?.dispose();
    chat?.dispose();
    preview?.dispose();
    entry.remove();
    host.remove();
  }
  host.addEventListener(teardown, dispose, { once: true });
  mount();
}

if (document.body) install();
else document.addEventListener('DOMContentLoaded', install, { once: true });
