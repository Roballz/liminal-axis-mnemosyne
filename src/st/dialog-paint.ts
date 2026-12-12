/** Let Vue remove the dialog and the WebView paint before starting a chat replay.
 * A hidden/background WebView may stop delivering animation frames. */
export function afterDialogClose(): Promise<void> {
  if (typeof requestAnimationFrame !== 'function' || globalThis.document?.hidden) return Promise.resolve();
  return new Promise(resolve => {
    const fallback = setTimeout(resolve, 100);
    requestAnimationFrame(() => {
      clearTimeout(fallback);
      setTimeout(resolve, 0);
    });
  });
}
