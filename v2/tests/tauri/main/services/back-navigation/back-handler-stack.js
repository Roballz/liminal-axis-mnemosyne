// Test-only module at the relative URL used by the TT adapter. Never included in release/.
const handlers = new Set();
export const count = () => handlers.size;
export function pushBackNavigationHandler(fn) {
  handlers.add(fn);
  return () => handlers.delete(fn);
}
export function consumeBackNavigationHandlers() {
  return Array.from(handlers).reverse().some(fn => fn());
}
