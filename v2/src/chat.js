import { readPhoto } from './media.js?ver=__VERSION__';

const marks = {
  orbit:'<ellipse cx="16" cy="16" rx="15" ry="6" transform="rotate(45 16 16)"/><ellipse cx="16" cy="16" rx="15" ry="6" transform="rotate(-45 16 16)"/><circle cx="16" cy="16" r="2" fill="currentColor"/>',
  book:'<path d="M3 6Q10 4 16 9Q22 4 29 6V26Q21 24 16 28Q11 24 3 26ZM16 9V28"/>',
  star:'<path d="M16 1Q17 15 31 16Q17 17 16 31Q15 17 1 16Q15 15 16 1Z"/>'
};
const mark = symbol => '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
  (marks[symbol] || marks.orbit) + '</svg>';
const skins = [
  ['#017771','#ecffff','244,253,255','#153648'],
  ['#143151','#83eeff','13,28,50','#ecfaff'],
  ['#385e50','#fff7d9','255,251,235','#30453e']
];
export const clamp = (n, max) => Math.max(0, Math.min(n,max));
export function point(p, w, h) {
  const edge = p.dock === 'half' ? p.diameter*.42 : 0;
  return [p.dock === 'free' ? w*p.x/100 : p.x < 50 ? (edge ? -edge : 0) : w+edge, h*p.y/100];
}
export function allows(p, topic, kind) {
  return kind === 'guard' || p[topic] === 'all' || (kind === 'error' && p[topic] === 'error');
}
export function paint(el,p,photo) {
  const [fill,ink,rgb,text] = skins[p.theme];
  for (const [key,val] of Object.entries({
    fill,ink,rgb,text,d:p.diameter+'px',a:p.alpha/100,bw:p.width+'px',bh:p.height+'px',
    bf:p.bubbleSize+'px',fog:p.opacity/100
  })) if (el.style.getPropertyValue('--mn-'+key)!==String(val)) el.style.setProperty('--mn-'+key,val);
  const ball = el.querySelector('.mn-ball');
  const symbol = p.symbol==='photo' && photo ? photo : p.symbol;
  if (ball.dataset.symbol !== symbol) {
    ball.dataset.symbol = symbol;
    ball.innerHTML = mark(p.symbol);
    if (p.symbol==='photo' && photo) {
      const img = new Image();
      img.alt=''; img.src=photo; img.draggable=false;
      ball.textContent=''; ball.append(img);
    }
  }
  ball.dataset.shape=p.shape;
  ball.hidden=!p.ball;
  el.classList.toggle('mn-glass',p.glass);
  el.classList.toggle('mn-shade',p.shade);
  el.dataset.place=p.place==='near' && !p.ball ? 'top' : p.place;
}

export function chatSurface(root,prefs,open) {
  const css=document.createElement('style');
  css.textContent=__CHAT_CSS__;
  const area=document.createElement('div');
  area.className='mn-area';
  area.innerHTML='<button type="button" class="mn-ball" aria-label="Mnemosyne Next 悬浮球"></button>'+
    '<button type="button" class="mn-bubble" aria-live="polite" hidden></button>';
  root.append(css,area);
  const ball=area.firstChild, bubble=area.lastChild;
  for (const type of ['keydown','keyup','keypress']) area.addEventListener(type,event=>event.stopPropagation());
  const view=window.visualViewport;
  let frame,stroke,photo,photoVersion=0,disposed=false,screen=false,rect,notice,timer,blocked=false,held=false;
  const bounds=()=>[Math.max(0,rect.width-prefs.value.diameter),Math.max(0,rect.height-prefs.value.diameter)];
  function place(x,y) {
    ball.style.transform='translate3d('+x+'px,'+y+'px,0)';
    if (bubble.hidden || area.dataset.place!=='near') return;
    const left=x<rect.width/2, d=prefs.value.diameter;
    bubble.style.left=left ? Math.max(0,x+d+8)+'px' : 'auto';
    bubble.style.right=left ? 'auto' : Math.max(0,rect.width-x+8)+'px';
    bubble.style.top=clamp(y+d/2,rect.height-48)+'px';
    bubble.style.transform='translateY('+(y<48?'0':y>rect.height-110?'-100%':'-50%')+')';
  }
  function layout() {
    frame=null;
    if (area.hidden || disposed) return;
    if (!stroke) {
      const composer=document.getElementById('send_form') || document.getElementById('send_textarea');
      const top=view?.offsetTop||0, bottom=top+(view?.height||innerHeight);
      const box=composer?.getBoundingClientRect();
      const limit=box?.height && box.bottom>top && box.top>top ? Math.min(bottom,box.top) : bottom;
      if (limit-top < prefs.value.diameter+68) {
        area.style.visibility='hidden';
        return;
      }
      area.style.visibility='';
      area.style.setProperty('--mn-top',top+'px');
      area.style.setProperty('--mn-space',Math.max(0,innerHeight-limit)+'px');
      rect=area.getBoundingClientRect();
    }
    if (stroke?.moved) place(stroke.x,stroke.y);
    else place(...point(prefs.value,...bounds()));
  }
  function schedule() {
    if (!area.hidden && !frame && !disposed) frame=requestAnimationFrame(layout);
  }
  function sync() {
    if (notice && !allows(prefs.value,notice.topic,notice.kind)) notice=null;
    area.hidden=screen || document.hidden || (!prefs.value.ball && !notice);
    paint(area,prefs.value,photo);
    bubble.hidden=!notice;
    if (notice) {
      bubble.dataset.kind=notice.kind;
      bubble.textContent=notice.short || notice.title;
    }
    if (area.dataset.place!=='near') bubble.removeAttribute('style');
    clearTimeout(timer);
    if (area.hidden) {
      cancelAnimationFrame(frame); frame=null;
      return;
    }
    if (notice && !notice.short) {
      timer=setTimeout(()=>{
        if (notice.compact) notice.short=notice.compact;
        else notice=null;
        sync();
      },prefs.value.duration*1000);
    }
    schedule();
  }
  function setPhoto(blob) {
    photoVersion++;
    if (photo) URL.revokeObjectURL(photo);
    photo=blob && !disposed ? URL.createObjectURL(blob) : undefined;
    if (!disposed) sync();
  }
  let photoRead;
  async function restorePhoto() {
    if (!photoRead) {
      const generation=photoVersion;
      photoRead=readPhoto().then(blob=>{
        if (blob && generation===photoVersion && !disposed) setPhoto(blob);
      }).catch(()=>{});
    }
    return photoRead;
  }
  function cancel() {
    if (!stroke) return;
    stroke=null;
    blocked=true;
    window.removeEventListener('pointerdown',second,true);
    schedule();
  }
  function second(e) { if (e.pointerId!==stroke?.id) cancel(); }
  function move(e) {
    if (!stroke || e.pointerId!==stroke.id) return;
    const dx=e.clientX-stroke.startX, dy=e.clientY-stroke.startY;
    if (!stroke.moved && Math.hypot(dx,dy)<9) return;
    stroke.moved=true;
    const [w,h]=bounds();
    stroke.x=clamp(stroke.originX+dx,w);
    stroke.y=clamp(stroke.originY+dy,h);
    schedule();
  }
  ball.addEventListener('pointerdown',e=>{
    blocked=true;
    if (e.button!==0 || !e.isPrimary || stroke) return cancel();
    if (!rect) layout();
    if (!rect) return;
    const [originX,originY]=point(prefs.value,...bounds());
    stroke={id:e.pointerId,startX:e.clientX,startY:e.clientY,time:e.timeStamp,originX,originY};
    window.addEventListener('pointerdown',second,true);
    if (e.isTrusted) try { ball.setPointerCapture(e.pointerId); } catch { cancel(); }
  });
  ball.addEventListener('pointermove',move);
  ball.addEventListener('pointerup',e=>{
    if (!stroke || e.pointerId!==stroke.id) return;
    move(e);
    const old=stroke;
    cancel();
    if (!old.moved) {
      blocked=false;
      held=e.timeStamp-old.time>=450;
      return;
    }
    e.preventDefault();
    const [w,h]=bounds();
    prefs.set({...prefs.value,x:Math.round(100*old.x/(w||1)),y:Math.round(100*old.y/(h||1))});
  });
  for (const type of ['pointercancel','lostpointercapture']) ball.addEventListener(type,cancel);
  ball.addEventListener('contextmenu',e=>e.preventDefault());
  ball.addEventListener('click',e=>{
    e.preventDefault(); e.stopPropagation();
    if (e.detail && blocked) return;
    open(e.detail && held ? prefs.value.hold : prefs.value.tap);
  });
  ball.addEventListener('keydown',e=>{
    if (e.key==='ContextMenu' || (e.shiftKey && e.key==='F10')) { e.preventDefault(); open('quick'); }
  });
  bubble.addEventListener('click',()=>open('tasks'));
  const resize=()=>{cancel(); schedule();};
  const visibility=()=>{cancel(); sync();};
  window.addEventListener('resize',resize);
  view?.addEventListener('resize',resize);
  view?.addEventListener('scroll',schedule);
  document.addEventListener('visibilitychange',visibility);
  const composer=document.getElementById('send_form') || document.getElementById('send_textarea');
  const watcher=composer && window.ResizeObserver ? new ResizeObserver(schedule) : null;
  watcher?.observe(composer);
  if (prefs.value.symbol==='photo') restorePhoto();
  sync();
  return {
    get photo(){return photo;}, setPhoto,restorePhoto,
    get notice(){return notice;},
    show(next) {
      if (next && (!allows(prefs.value,next.topic,next.kind) ||
          (notice?.kind==='guard' && next.kind!=='guard'))) return false;
      notice=next;
      sync(); return true;
    },
    cover(value) {
      screen=value;
      if (!screen && prefs.value.symbol==='photo' && !photo) restorePhoto();
      cancel(); sync();
    },
    dispose() {
      disposed=true; cancel(); setPhoto(null); watcher?.disconnect();
      clearTimeout(timer); cancelAnimationFrame(frame);
      window.removeEventListener('resize',resize);
      view?.removeEventListener('resize',resize);
      view?.removeEventListener('scroll',schedule);
      document.removeEventListener('visibilitychange',visibility);
      area.remove(); css.remove();
    }
  };
}
