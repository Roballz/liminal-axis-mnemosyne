// No timer or scroll listener. Decide at release while the pointer still belongs to the bar.
const slop = 9;
const slide = 20;
const holdMs = 450;

export function classifyStroke(start, event) {
  const dx = Math.abs(event.clientX - start.x);
  const dy = event.clientY - start.y;
  if (start.cancelled || dy < -slop || (dx > slop && dx >= dy)) return 'cancel';
  if (dy >= slide && dy > dx * 1.4) return start.slide ? 'collapse' : 'cancel';
  if (start.moved || dx > slop || Math.abs(dy) > slop) return 'cancel';
  if (event.timeStamp - start.time >= holdMs) return start.current ? 'collapse' : 'cancel';
  return 'tap';
}

export function navigationGestures(dialog, nav, canSlide, collapse) {
  let stroke, blockClick = false;

  function cancel() {
    if (!stroke) return;
    stroke.target.removeAttribute('data-holding');
    stroke = undefined;
    blockClick = true;
  }
  dialog.addEventListener('pointerdown', event => {
    if (stroke) { cancel(); return; }
    if (!nav.contains(event.target)) return;
    blockClick = true;
    if (event.button !== 0 || !event.isPrimary) return;
    const target = event.target.closest('button') || nav;
    const current = target.getAttribute('aria-current') === 'page';
    stroke = {
      id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp,
      slide: canSlide(), target, current, moved: false, cancelled: false
    };
    if (current) target.setAttribute('data-holding', '');
    // Preserve normal button clicks and receive the release even across button boundaries.
    if (target.hasPointerCapture && event.isTrusted) {
      try { target.setPointerCapture(event.pointerId); } catch { cancel(); }
    }
  }, true);
  nav.addEventListener('pointermove', event => {
    if (!stroke || stroke.id !== event.pointerId || stroke.cancelled) return;
    const dx = Math.abs(event.clientX - stroke.x);
    const dy = event.clientY - stroke.y;
    if (dy < -slop || (dx > slop && dx >= dy)) stroke.cancelled = true;
    if (!stroke.moved && (dx > slop || Math.abs(dy) > slop)) {
      stroke.moved = true;
      stroke.target.removeAttribute('data-holding');
    }
  });
  nav.addEventListener('pointerup', event => {
    if (!stroke || stroke.id !== event.pointerId) return;
    const result = classifyStroke(stroke, event);
    cancel();
    blockClick = result !== 'tap';
    if (blockClick) event.preventDefault();
    if (result === 'collapse') collapse();
  });
  for (const type of ['lostpointercapture', 'pointercancel']) {
    nav.addEventListener(type, event => {
      if (stroke?.id === event.pointerId) cancel();
    });
  }
  nav.addEventListener('contextmenu', event => event.preventDefault());
  nav.addEventListener('click', event => {
    if (blockClick && event.detail !== 0) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  return cancel;
}
