import { layers } from './layers.js?ver=__VERSION__';
import { chatSettings, chatPreview, capabilities, sampleNotice } from './chat-settings.js?ver=__VERSION__';
import { importFont, fontLoader, fontList, importPhoto, erasePhoto } from './media.js?ver=__VERSION__';
import { scopeFor, readingUI, previewReading, previewDensity, chooseDensity, previewInput,
  typography, playMotion } from './reading.js?ver=__VERSION__';
import { hostBack } from './tt-back.js?ver=__VERSION__';
import { navigationGestures } from './gestures.js?ver=__VERSION__';
import { icons } from './icons.js?ver=__VERSION__';
import { cast, samples, pins, shortcuts, world, search } from './samples.js?ver=__VERSION__';
import { themes, sections, defaults, encode, decode, options, densityFor } from './state.js?ver=__VERSION__';

const glyphs = [
  ['House', 'Layers', 'Orbit', 'GitFork', 'LibraryBig', 'LayoutGrid'],
  ['LayoutGrid', 'Database', 'Globe', 'Waypoints', 'FolderOpen', 'Cpu'],
  ['Landmark', 'BookOpen', 'Compass', 'Feather', 'Library', 'Folders']
];
const icon = (name, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
 stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.Info}</svg>`;
// Templates below accept static labels and bundled samples only. User input stays in form values.
const button = (action, body, cls = '', label = '') =>
  `<button type="button" data-do="${action}" class="${cls}"${label ? ` aria-label="${label}"` : ''}>${body}</button>`;
const tool = (action, glyph, label) => button(action, icon(glyph, 21), 'tool', label);
const group = (title, content, more = '') => `<section><div class="hd"><h2>${title}</h2>${more}</div>${content}</section>`;
const portrait = i => `<span class="portrait pic${i}"></span>`;
const shortMeta = {
  lin: '同场', xu: '主角', jiang: '同场', last: '#2847', previous: '#2845',
  m7: '×1 · 待核对', chip: '林澈持有', tower: '北岬', room: '灯塔顶层',
  map: '路径示例', signal: '事件链', missing: '悬念', chart: '海图', log: '旧航标',
  injection: '未发送', organize: '1 项待核对', choose: '未指定', scope: 'v__VERSION__'
};
function row(id) {
  const { title, meta, icon: name, picture } = samples[id];
  const art = picture == null ? `<span class="tile">${icon(name)}</span>` : portrait(picture);
  return button(id, `${art}<span class="grow"><b>${title}</b><small>${meta}</small>
    <span class="brief">${shortMeta[id]}</span></span>${icon('ChevronRight', 16)}`, 'row');
}
const list = ids => `<div class="panel">${ids.map(row).join('')}</div>`;
const party = () => `<div class="party">${cast.map((id, i) => button(id, `${portrait(i)}
  <span class="tag">${i === 1 ? '主角' : '同场'}</span><span class="name"><b>${samples[id].title}</b>
  <small>${samples[id].meta}</small></span>`, 'person panel')).join('')}</div>`;

function home(recent) {
  const cover = `<span class="branch">${icon('GitBranch', 14)} 初始分支</span><strong>雾海回声</strong>
    <span>${icon('Clock3', 15)} 2086.05.07　21:16</span><span>${icon('MapPin', 15)} 北岬灯塔 · 观测室</span>
    <span class="floor">#2847 ${icon('ArrowUpRight', 15)}</span>`;
  const backup = `${icon('ShieldCheck', 16)}<span class="grow">样本档案　·　未接入备份</span>${icon('ChevronRight', 15)}`;
  const quick = shortcuts.map(([id, glyph, label]) =>
    button('peek:' + id, `<span class="tile">${icon(glyph, 22)}</span>${label}`)).join('');
  const review = `<span class="tile">${icon('FileClock')}</span><span class="grow"><b>物品转交待确认</b>
    <small>#2847 · M-7 录音机</small></span><span class="review">查看 ${icon('ChevronRight', 15)}</span>`;
  return `<div class="overview"><div>
    <div class="panel">${button('last', cover, 'scene') + button('scope', backup, 'backup')}</div>
    <div class="panel quicks">${quick}</div><div data-home-tasks></div>${button('m7', review, 'panel todo')}
    ${group('在场人物', party(), button('roster', '人物名册' + icon('ChevronRight', 15), 'more'))}
    </div><aside>${group('固定访问', list(pins), icon('Bookmark', 17))}
    ${group('最近访问', recent.length ? list(recent) : '<p class="empty panel">查看其他样本后会在这里显示。</p>', icon('History', 17))}
    </aside></div>`;
}

function detail(id) {
  const { title, meta, picture, text, icon: glyph, links } = samples[id];
  const art = picture == null ? `<span class="tile">${icon(glyph, 24)}</span>` : portrait(picture);
  return `<article class="panel prose"><div class="identity">${art}<div><h1>${title}</h1><small>${meta}</small></div></div>
    ${text.split('\n').map(t => `<p>${t}</p>`).join('')}</article>` + (id==='scope' ? '' :
      '<div class="panel choices detail-tools">'+button('peek:'+id,'底部速览')+button('edit:'+id,'长文草稿')+'</div>') + (links.length ? group('关联资料', list(links)) : '');
}

function updatePanel() {
  return `<div class="panel version-card">
    <div class="version-head"><b>Mnemosyne Next</b><span>v__VERSION__</span></div>
    <p data-version role="status"></p><p data-notes></p><small data-update-error></small>
    <div class="update-actions">${button('check', '检查更新')}${button('update', '立即更新')}
      ${button('reload', '刷新启用')}</div>
    <div class="confirmation" hidden>
      <p>安装后会刷新整个酒馆页面。请先保存其他插件的编辑，确认没有正在运行的任务。</p>
      <div class="update-actions">${button('cancelUpdate', '取消')}${button('confirmUpdate', '确认更新并刷新')}</div>
    </div>
  </div>`;
}

function settings() {
  const labels = { size: ['标准', '大', '特大', '小', '特小'], nav: ['随屏宽', '顶部', '底部'], reopen: ['继续浏览', '回到首页'],
    retap: ['收起插件', '回到页首'], swipe: ['开启', '关闭'],
    font: ['系统', '无衬线', '衬线', '自定义'], motion: ['正常', '减弱', '关闭'] };
  const choices = key => `<div class="choices panel">${(key==='size'?[4,3,0,1,2]:labels[key].map((_,i)=>i)).map(i =>
    button('pref:' + key + ':' + i, labels[key][i])).join('')}</div>`;
  const picker = themes.map((label, i) => button('pref:theme:' + i,
    `<span class="swatch theme${i}"></span><b class="grow">${label}</b>${icon('Check')}`, 'theme-option')).join('');
  return `<h1>界面设置</h1>${button('help:settings','？','help title-help','设置帮助')}<p class="pref-message" role="status"></p>
    <div class="panel choices settings-bar">
      ${button('view:read', '阅读与列表')}${button('view:look', '外观与操作')}${button('view:chat', '聊天')}${button('view:version', '版本更新')}
    </div><div data-panel="read">${readingUI(group, choices)}</div>
    <div data-panel="chat" hidden></div><div data-panel="look" hidden>` + group('主题', `<div class="panel">${picker}</div>`)
    + group('界面字号', choices('size')) + group('导航位置', choices('nav')) + group('再次打开', choices('reopen'))
    + group('再点当前一级导航', choices('retap')) + group('底栏下滑收起', choices('swipe'))
    + `<p class="hint">进入详情后，点带箭头的当前导航返回一层。长按当前项后松开可直接收起。</p>
    <details class="panel"><summary>备份与恢复界面偏好</summary>
    <p>复制下方内容留存，或粘贴之前保存的偏好再点恢复。仅含界面设置，不含图片和字体文件。</p>
    <textarea aria-label="界面偏好" rows="3" maxlength="4096" spellcheck="false"></textarea>
    <div class="choices">${button('restore', '恢复偏好') + button('reset', '恢复默认')}</div><small role="alert"></small></details></div>
    <div data-panel="version" hidden>${group('版本更新', updatePanel())}
      <p class="hint">发布源为 Next 的 main 分支。前台每分钟检查，后台暂停。需要你确认后才会安装。</p>
    </div>`;
}

export function createPreview(root, updates, prefs, chat) {
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label', 'Mnemosyne Next 只读样本');
  dialog.lang = 'zh-Hans';
  dialog.innerHTML = `<header><div class="bar">
    ${tool('back', 'ChevronLeft', '返回')}
    <span class="brand"><span class="sigil"><i></i><i></i><b></b></span><strong>Mnemosyne</strong></span>
    <span class="badge">只读样本</span><span class="grow"></span>
    ${tool('search', 'Search', '搜索样本') + tool('settings', 'Settings', '界面设置') + tool('close', 'ChevronsDown', '收起并回到聊天')}
    </div></header><nav aria-label="一级导航"></nav><main tabindex="-1"></main>`;
  dialog.querySelector('[data-do="back"]').hidden = true;
  root.append(dialog);
  const find = s => dialog.querySelector(s);
  const main = find('main'), nav = find('nav');
  const recent = [];
  let pending, confirmed, importing=false, disposed=false, importToken=0, fontNames;
  const fonts = fontLoader(note=>{
    const field=find('[data-font-note]');
    if (field && !importing) field.textContent=note;
  });
  const sheets=layers({dialog,main,prefs,chat,exit:collapse,fonts,save,refresh:demo,go:openDestination,showTasks});
  function openDestination(action) {
    if (action==='open') { sheets.resume(); return; }
    if (action==='chat') {
      if (current().page!=='settings') navigate('settings:chat');
      else navigate('view:chat');
    } else navigate(action);
  }
  function save(patch, loaded) {
    if (prefs.set({...prefs.value,...patch})) appearance(loaded);
  }
  function demo(type) {
    const ok=chat.show(sampleNotice(type));
    if (!ok && find('.pref-message')) find('.pref-message').textContent=
      '请先处理已显示的模拟拦截，或把手动任务设为「正常及异常」。';
    return ok;
  }
  function useFont(loaded) {
    const visible = !!find('article') || (current().page==='settings' && current().view==='read');
    fonts.use(prefs.value,visible,loaded);
  }
  function fontLabel() {
    const btn=find('[data-do="pick:fonts"]');
    if (!btn) return;
    const id=prefs.value.fontId;
    btn.textContent='已导入字体';
    if (prefs.value.font!=='upload') return;
    if (!fontNames) fontNames=fontList().catch(()=>[]);
    fontNames.then(rows=>{
      if (btn.isConnected && prefs.value.font==='upload' && prefs.value.fontId===id)
        btn.textContent=rows.find(r=>r.id===id)?.label || '本机缺少字体';
    });
  }
  async function media(type,file) {
    if (importing || !file) return;
    const isFont=type==='font', panel=find('[data-panel="'+(isFont?'read':'chat')+'"]');
    const status=panel.querySelector(isFont?'[data-font-note]':'[data-photo-note]');
    const token=++importToken;
    importing=true;
    status.textContent='正在处理本机文件…';
    try {
      const result=await (isFont ? importFont(file) : importPhoto(file));
      if (disposed) return;
      if (isFont) fontNames=null;
      else chat.setPhoto(result);
      if (token===importToken && panel.isConnected && dialog.open && !panel.hidden) {
        importing=false;
        if (isFont) save({font:'upload',fontId:result.id},result);
        else { save({symbol:'photo'}); previewChat(); }
        status.textContent=isFont?'已导入并使用 '+result.label:'已使用本机图片';
      } else if (panel.isConnected) status.textContent='文件已保存在本机。';
    } catch (error) {
      status.textContent=error.name==='Error'?error.message:'导入失败，请检查文件格式与本机存储空间。';
    } finally { importing=false; }
  }
  function previewChat() {
    const pane=find('[data-panel=chat]');
    if (!pane || pane.hidden) return;
    if (!pane.firstChild) {
      pane.innerHTML=chatSettings(group,button);
      chat.restorePhoto().then(()=>{ if (pane.isConnected && !pane.hidden) chatPreview(pane,prefs.value,chat.photo); });
    }
    chatPreview(pane,prefs.value,chat.photo);
  }
  function pressed() {
    for (const el of main.querySelectorAll('[data-do^="pref:"]')) {
      const [, k, i] = el.dataset.do.split(':');
      const state = String(options[k][i] === prefs.value[k]);
      if (el.getAttribute('aria-pressed') !== state) el.setAttribute('aria-pressed', state);
    }
  }

  // Remember small route records, never six mounted pages or copies of the story.
  const routes = sections.map((_, i) => [{ page: 'tab:' + i, scroll: 0 }]);
  let active = 0, worldTab = 0;
  const stack = () => routes[active];
  const current = () => stack()[stack().length - 1];
  const adapter = hostBack(dialog, back);
  const bottom = () => prefs.value.nav === 'bottom' ||
    (prefs.value.nav === 'auto' && !window.matchMedia('(min-width:900px)').matches);
  const cancelGesture = navigationGestures(dialog, nav, () => prefs.value.swipe && bottom(), collapse);

  function showTasks() {
    const node=find('[data-home-tasks]');
    if (!node) return;
    const n=chat.notice;
    const message=n?.compact || (sheets.dirty?'继续本页长文草稿':'');
    if (node.textContent!==message) {
      node.textContent='';
      if (message) {
        const link=document.createElement('button');
        link.className='wide-btn panel';
        link.dataset.do='tasks';
        link.textContent=message;
        node.append(link);
      }
    }
  }
  function syncUpdates() {
    if (!dialog.open) return;
    const info = updates?.state;
    const badge = !!(info?.available || info?.ready);
    for (const el of dialog.querySelectorAll('[data-do="settings"],[data-do="tab:5"],[data-do="view:version"]')) {
      el.classList.toggle('has-update', badge);
    }
    const card = find('.version-card');
    if (!card) return;
    const show = (sel, text) => {
      const el = card.querySelector(sel);
      if (el.textContent !== text) el.textContent = text;
    };
    const control = name => card.querySelector('[data-do="' + name + '"]');
    const message = !info?.enabled ? '请通过 Next 仓库安装后检查更新。' :
      info.updating ? '正在核对并更新，请勿刷新…' :
      info.ready ? '已安装，刷新页面即可启用。' :
      info.available ? '可更新至 v' + info.latest :
      info.checking ? '正在检查新版…' :
      info.latest && !info.error ? '当前已是最新版本' : '可手动检查更新';
    show('[data-version]', message);
    show('[data-notes]', info?.available ? info.notes : '');
    show('[data-update-error]', info?.error || '');
    if (confirmed !== info?.latest || !info?.available || info?.updating) confirmed = null;
    card.querySelector('.confirmation').hidden = !confirmed;
    control('check').hidden = !info?.enabled || !!confirmed || info.ready || info.uncertain;
    control('check').disabled = !!(info?.checking || info?.updating);
    control('update').hidden = !info?.available || info.updating || !!confirmed || info.uncertain;
    control('update').disabled = control('confirmUpdate').disabled = !!info?.checking;
    control('reload').hidden = !info?.ready;
  }
  function switchSettings(view, initial=false) {
    if (importing && current().view!==view) importToken++;
    current().view = view;
    for (const panel of main.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== view;
    for (const el of main.querySelectorAll('[data-do^="view:"]')) {
      el.setAttribute('aria-pressed', String(el.dataset.do === 'view:' + view));
    }
    if (view==='chat') { previewChat(); pressed(); }
    if (view==='read' && !initial) { useFont(); fontLabel(); }
  }
  function flushReading() {
    if (!pending) return;
    const value = pending;
    pending = null;
    if (!prefs.set(value)) return;
    if (current().view==='chat') {
      find('.pref-message').textContent=prefs.warning;
      if (current().draft==null) find('textarea').value=encode(prefs.value);
    } else appearance();
  }
  function setListDensity() {
    const scope = scopeFor(active, worldTab, current().page);
    const density = current().page === 'settings' ? 'standard' : densityFor(prefs.value, scope);
    if (main.dataset.density !== density) main.dataset.density = density;
  }
  function appearance(loaded) {
    const { theme, nav: position, size, motion } = prefs.value;
    if (dialog.dataset.motion !== motion) dialog.dataset.motion = motion;
    typography(dialog, prefs.value);
    if (dialog.dataset.nav !== position) dialog.dataset.nav = position;
    if (dialog.style.getPropertyValue('--size') !== size + 'px') dialog.style.setProperty('--size', size + 'px');
    if (nav.dataset.theme !== String(theme)) {
      dialog.className = 'theme' + theme;
      nav.dataset.theme = theme;
      nav.innerHTML = sections.map((label, i) => button('tab:' + i, label)).join('');
      if (updates?.state.available || updates?.state.ready) nav.lastElementChild.classList.add('has-update');
    }
    markTab();
    if (current().page !== 'settings') return;
    previewChat();
    pressed();
    useFont(loaded);
    fontLabel();
    find('.pref-message').textContent = prefs.warning;
    previewReading(main, prefs.value);
    previewDensity(main, prefs.value, current().scope || 'global', list);
    const frame = current();
    find('details').open = !!frame.expanded;
    find('textarea').value = frame.draft ?? encode(prefs.value);
    find('[role="alert"]').textContent = '';
  }
  function markTab() {
    const nested = stack().length > 1;
    Array.from(nav.children).forEach((el, i) => {
      const selected = i === active;
      const glyph = selected && nested ? 'ChevronLeft' : glyphs[prefs.value.theme][i];
      const effect = nested ? '返回上一层' : prefs.value.retap ? '收起插件' : '回到页首';
      const label = selected ? sections[i] + '，' + effect + '，长按收起' : sections[i];
      if (el.dataset.glyph !== glyph) {
        el.dataset.glyph = glyph;
        el.innerHTML = icon(glyph, selected && nested ? 22 : 20) + sections[i];
      }
      if (el.getAttribute('aria-label') !== label) el.setAttribute('aria-label', label);
      const state = selected ? 'page' : 'false';
      if (el.getAttribute('aria-current') !== state) el.setAttribute('aria-current', state);
    });
  }
  function results(query) {
    const ids = search(query);
    find('.results').innerHTML = ids.length ? list(ids) : '<p class="empty panel">没有匹配的样本</p>';
  }
  function content(page) {
    if (page === 'settings') return settings();
    if (page === 'roster') return '<h1>人物名册</h1>' + group('在场人物', list(cast));
    if (page === 'scope') return detail(page) + group('Android 系统返回',
      '<p class="panel empty" data-back-status></p>') + group('宿主能力',capabilities());
    if (page === 'search') return '<h1>搜索样本</h1><input type="search" aria-label="搜索样本" maxlength="80" placeholder="人物、楼号、物品或多个关键词"><div class="results"></div>';
    if (!page.startsWith('tab:')) return detail(page);
    const title = `<h1>${sections[active]}</h1>`;
    switch (active) {
      case 0: return home(recent);
      case 1: return title + group('2086 年 5 月 7 日', list(['last', 'previous']));
      case 2: {
        const labels = Object.keys(world);
        const tabs = labels.map((name, i) => `<button data-do="world:${i}" aria-pressed="${i === worldTab}">${name}</button>`);
        return title + `<div class="choices panel">${tabs.join('')}</div>` + list(world[labels[worldTab]]);
      }
      case 3: return title + group('正在追踪', button('signal', '<small>事件链　·　#2847</small><strong>潮汐号的旧呼号</strong><span>三短一长的灯号又出现了。</span>', 'scene panel tracking'))
        + group('计划与线索', list(['missing']));
      case 4: return title + group('知识库', list(['chart', 'log']));
      case 5: return title + group('版本更新', updatePanel()) + group('试装与版本', list(['scope'])) + '<div class="panel choices">'+button('tasks','任务与草稿')+button('pick:samples','批量查阅')+'</div>' + group('资料整理', list(['organize', 'm7']));
    }
  }
  function render() {
    const { page, scroll, query = '' } = current();
    // Move focus before replacing content. Only a saved nonzero offset needs a new layout.
    if (dialog.open) {
      main.focus({ preventScroll: true });
      if (!scroll && main.scrollTop) main.scrollTop = 0;
    }
    const nested = stack().length > 1;
    find('[data-do="back"]').hidden = !nested;
    find('.sigil').hidden = nested;
    find('[data-do="search"]').hidden = page === 'search';
    find('[data-do="settings"]').hidden = page === 'settings';
    confirmed = null;
    setListDensity();
    if (page !== 'settings') markTab();
    main.innerHTML = `<div class="${page === 'tab:0' ? 'wide' : 'page'}">${content(page)}</div>`;
    if (page === 'scope') find('[data-back-status]').textContent = adapter.status;
    if (page === 'settings') {
      switchSettings(current().view || 'read',true);
      appearance();
    }
    syncUpdates();
    if (page === 'search') {
      find('input').value = query;
      results(query);
    }
    if (page!=='settings') useFont();
    if (page==='tab:0') showTasks();
    if (scroll) main.scrollTop = scroll;
    playMotion(main.firstElementChild, prefs.value.motion);
  }
  function savePosition() {
    const frame = current();
    frame.scroll = main.scrollTop;
    if (frame.page === 'settings') frame.expanded = find('details').open;
  }
  function collapse() {
    if (!dialog.open || sheets.busy) return;
    sheets.suspend();
    importToken++;
    flushReading();
    confirmed = null;
    if (find('.version-card')) syncUpdates();
    savePosition();
    cancelGesture();
    adapter.detach();
    dialog.close();
    chat.cover(false);
  }
  function back() {
    flushReading();
    cancelGesture();
    const focused = root.activeElement;
    if (focused?.matches('input,textarea,[contenteditable=true]')) {
      focused.blur();
      if (focused.closest('.layers')) focused.closest('.sheet').focus({preventScroll:true});
      else main.focus({ preventScroll:true });
      return;
    }
    if (sheets.back()) return;
    if (confirmed) { confirmed = null; syncUpdates(); return; }
    if (stack().length === 1) return collapse();
    stack().pop();
    render();
  }
  function navigate(action) {
    if (!dialog.open) return;
    if (action === 'close') return collapse();
    if (action === 'back') return back();
    flushReading();
    const [kind, key, index] = action.split(':');
    if (kind==='peek') return sheets.preview(key);
    if (kind==='edit') return sheets.edit(key);
    if (kind==='help') return sheets.showHelp(key);
    if (kind==='pick') return sheets.pick(key);
    if (kind==='tasks') return sheets.tasks();
    if (kind==='try') {
      if (demo(key)) collapse();
      else find('.pref-message').scrollIntoView({block:'center'});
      return;
    }
    if (kind==='swap') return save({tap:prefs.value.hold,hold:prefs.value.tap});
    if (kind==='resetPoint') return save({x:defaults.x,y:defaults.y});
    if (kind==='file') { if (!importing) find('[data-file='+key+']').click(); return; }
    if (kind==='erasePhoto') {
      if (importing) return;
      importing=true;
      const note=find('[data-photo-note]');
      erasePhoto().then(()=>{
        if (disposed) return;
        chat.setPhoto(null);
        if (prefs.value.symbol==='photo') save({symbol:'orbit'});
        previewChat();
        note.textContent='本机图片已移除';
      }).catch(()=>{ note.textContent='无法移除图片，请检查本机存储。'; }).finally(()=>{importing=false;});
      return;
    }
    if (kind === 'view') {
      confirmed = null;
      switchSettings(key);
      syncUpdates();
      main.scrollTop = 0;
      return;
    }
    if (kind === 'check') { updates?.check(true); return; }
    if (kind === 'reload') { updates?.refresh(); return; }
    if (kind === 'update' || kind === 'cancelUpdate') {
      confirmed = kind === 'update' ? updates?.state.latest : null;
      syncUpdates();
      if (confirmed) find('.confirmation').scrollIntoView({ block:'nearest' });
      return;
    }
    if (kind === 'confirmUpdate' && confirmed) {
      const version = confirmed;
      confirmed = null;
      updates?.install(version);
      return;
    }
    if (kind === 'density' || kind === 'inherit') {
      const next = chooseDensity(prefs.value, current().scope || 'global', Number(key));
      if (prefs.set(next)) {
        previewDensity(main, prefs.value, current().scope || 'global', list);
        find('.pref-message').textContent = prefs.warning;
        if (current().draft == null) find('textarea').value = encode(prefs.value);
      }
      return;
    }
    if (kind === 'pref' || kind === 'restore' || kind === 'reset') {
      let next;
      try {
        if (kind === 'restore') next = decode(find('textarea').value);
        else if (kind === 'reset') next = defaults;
        else next = { ...prefs.value, [key]: options[key][index] };
      } catch {
        find('[role="alert"]').textContent = '请粘贴完整的 v1 界面偏好。原设置已保留。';
        return;
      }
      current().expanded = find('details').open;
      if (kind !== 'pref') delete current().draft;
      if (kind==='restore' && next.symbol==='photo') chat.restorePhoto();
      if (key==='font' && next.font===prefs.value.font && find('[data-font-note]').textContent.includes('未能加载')) {
        fonts.reset();
        useFont();
      }
      importToken++;
      if (prefs.set(next) || kind !== 'pref') appearance();
      if (key === 'motion') playMotion(find('.reading-demo'), prefs.value.motion);
      if (kind !== 'pref' && !prefs.warning) find('[role="alert"]').textContent = '已恢复';
      return;
    }
    if (kind === 'tab' && Number(key) === active) {
      if (stack().length > 1) return back();
      if (prefs.value.retap) return collapse();
      main.scrollTop = 0;
      return;
    }
    savePosition();
    if (kind === 'tab') {
      active = Number(key);
    } else if (kind === 'world') {
      if (worldTab === Number(key)) return;
      worldTab = Number(key);
      current().scroll = 0;
    } else {
      if (samples[action] && !pins.includes(action) && action !== 'scope') {
        const old = recent.indexOf(action);
        if (old >= 0) recent.splice(old, 1);
        recent.unshift(action);
        recent.splice(5);
      }
      // Re-visiting an associated card still returns to the immediate source.
      const frame = { page: action, scroll: 0 };
      if (action==='settings:chat') { frame.page='settings'; frame.view='chat'; }
      if (action === 'settings' && (updates?.state.available || updates?.state.ready)) frame.view = 'version';
      stack().push(frame);
    }
    render();
  }
  // Keep keyboard shortcuts and text entry inside the modal, including Shadow DOM retargeting.
  for (const type of ['keydown', 'keyup', 'keypress']) {
    dialog.addEventListener(type, event => event.stopPropagation());
  }
  dialog.addEventListener('click', event => {
    const target = event.target.closest('button[data-do]');
    if (target) navigate(target.dataset.do);
  });
  dialog.addEventListener('change', event => {
    if (event.target.dataset.file) {
      media(event.target.dataset.file,event.target.files[0]);
      event.target.value='';
    }
    if (event.target.dataset.reading || event.target.dataset.chat) flushReading();
    if (event.target.hasAttribute('data-scope')) {
      current().scope = event.target.value;
      previewDensity(main, prefs.value, current().scope, list);
    }
  });
  dialog.addEventListener('input', event => {
    if (!main.contains(event.target)) return;
    if (event.target.dataset.chat) {
      const k=event.target.dataset.chat;
      pending={...prefs.value,[k]:Number(event.target.value)};
      chatPreview(event.target.closest('[data-panel]'),pending,chat.photo,k);
      return;
    }
    if (event.target.dataset.reading) {
      pending = previewInput(main, event.target, prefs.value);
      return;
    }
    if (event.target.tagName === 'TEXTAREA') {
      current().draft = event.target.value;
      return;
    }
    if (event.target.type !== 'search' || event.isComposing) return;
    current().query = event.target.value;
    results(current().query);
  });
  dialog.addEventListener('cancel', event => { event.preventDefault(); back(); });
  dialog.addEventListener('close', () => {
    // Native close events can arrive after a rapid reopen.
    if (!dialog.open) { cancelGesture(); adapter.detach(); }
  });
  const viewport=window.visualViewport;
  let viewportFrame;
  function resize() {
    if (!dialog.open || viewportFrame) return;
    viewportFrame=requestAnimationFrame(()=>{
      viewportFrame=null;
      if (!dialog.open) return;
      dialog.style.height=viewport.height+'px';
      dialog.style.top=viewport.offsetTop+'px';
    });
  }
  viewport?.addEventListener('resize',resize);
  viewport?.addEventListener('scroll',resize);
  appearance();
  return {
    syncUpdates,
    updateGuard() {
      if (!dialog.open) return '请重新打开 Next';
      if (sheets.dirty) return '请先复制或处理长文草稿，刷新会清空草稿';
      if (importing || sheets.busy) return '请先等待本机文件处理结束';
      if (pending || prefs.warning || routes.some(route => route.some(frame => frame.draft != null))) {
        return '请先保存界面偏好或处理待恢复的内容';
      }
      return '';
    },
    open(action='open') {
      if (dialog.open) return;
      chat.cover(true);
      const home = action==='open' && prefs.value.reopen === 'home' && !sheets.dirty;
      const reset = home && (active !== 0 || stack().length > 1);
      if (reset) {
        active = 0;
        routes[0].length = 1;
        current().scroll = 0;
      }
      dialog.showModal();
      if (viewport) resize();
      adapter.attach();
      if (!main.firstChild || reset) render();
      else {
        main.focus({ preventScroll: true });
        main.scrollTop = home ? 0 : current().scroll;
      }
      showTasks();
      if (action==='open') sheets.resume();
      else if (action==='chat') openDestination(action);
      else sheets.begin(action);
    },
    dispose() {
      disposed=true;
      viewport?.removeEventListener('resize',resize);
      viewport?.removeEventListener('scroll',resize);
      cancelAnimationFrame(viewportFrame);
      flushReading();
      fonts.reset();
      cancelGesture();
      adapter.detach();
      if (dialog.open) dialog.close();
      dialog.remove();
    }
  };
}
