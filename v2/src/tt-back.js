// TT 2.2 / 2.5 use a shared ES module for their synchronous Android Back stack.
// The URL must be the host's exact module URL, without the extension version suffix.
async function resolveHostStack() {
  if (typeof window.__TAURITAVERN_HANDLE_BACK__ !== 'function') return null;
  const url = new URL('tauri/main/services/back-navigation/back-handler-stack.js', document.baseURI);
  if (url.origin !== location.origin) return null;
  const api = await import(url.href);
  return api.pushBackNavigationHandler;
}

export function hostBack(dialog, back, load = resolveHostStack) {
  let registration, unsubscribe, active = false, received = false;
  let status = '未接入系统返回，可点当前导航返回。';

  function report(message) {
    status = message;
    const label = dialog.querySelector('[data-back-status]');
    if (label) label.textContent = message;
  }
  function detach() {
    active = false;
    const remove = unsubscribe;
    unsubscribe = undefined;
    try { remove?.(); } catch (error) {
      // The callback is already inert. A host failure must not trap the user inside Next.
      console.warn('[Mnemosyne Next] TT 返回接口解绑失败', error);
    }
  }
  function attach() {
    if (active) return;
    active = true;
    received = false;
    report('正在检查 TT 返回接口…');
    // Never wait on the adapter to open the UI. A late import must not outlive the panel.
    if (!registration) registration = load().catch(() => null);
    registration.then(push => {
      if (!active || unsubscribe || !dialog.open || !dialog.isConnected) return;
      if (typeof push !== 'function') {
        report('未接入系统返回，可点当前导航返回。');
        return;
      }
      let valid = true;
      try {
        const release = push(() => {
          if (!valid || !active || !dialog.open || !dialog.isConnected) return false;
          // A modal opened above Next owns the next back action.
          if (document.activeElement !== dialog.getRootNode().host) return false;
          if (!received) {
            received = true;
            report('本次打开已收到 TT 系统返回。');
          }
          back();
          return true;
        });
        if (typeof release !== 'function') throw new Error('TT 未提供解绑接口');
        unsubscribe = () => { valid = false; release(); };
        report('已挂接 TT 返回接口，等待本次系统返回。');
      } catch {
        valid = false;
        report('TT 返回接口不可用，可点当前导航返回。');
      }
    });
  }
  return { attach, detach, get status() { return status; } };
}
