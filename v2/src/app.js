import { icons } from './icons.js?ver=__VERSION__';
import { cast, samples, pins, shortcuts, world, search } from './samples.js?ver=__VERSION__';
import { themes, sections, preferences, defaults, encode, decode, options } from './state.js?ver=__VERSION__';

const glyphs = [
  ['House', 'Layers', 'Orbit', 'GitFork', 'LibraryBig', 'LayoutGrid'],
  ['LayoutGrid', 'Database', 'Globe', 'Waypoints', 'FolderOpen', 'Cpu'],
  ['Landmark', 'BookOpen', 'Compass', 'Feather', 'Library', 'Folders']
];
const icon = (name, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
 stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
// Templates below accept static labels and bundled samples only. User input stays in form values.
const button = (action, body, cls = '', label = '') =>
  `<button type="button" data-do="${action}" class="${cls}"${label ? ` aria-label="${label}"` : ''}>${body}</button>`;
const tool = (action, glyph, label) => button(action, icon(glyph, 21), 'tool', label);
const group = (title, content, more = '') => `<section><div class="hd"><h2>${title}</h2>${more}</div>${content}</section>`;
const portrait = i => `<span class="portrait pic${i}"></span>`;
function row(id) {
  const { title, meta, icon: name, picture } = samples[id];
  const art = picture == null ? `<span class="tile">${icon(name)}</span>` : portrait(picture);
  return button(id, `${art}<span class="grow"><b>${title}</b><small>${meta}</small></span>${icon('ChevronRight', 16)}`, 'row');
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
    button(id, `<span class="tile">${icon(glyph, 22)}</span>${label}`)).join('');
  const review = `<span class="tile">${icon('FileClock')}</span><span class="grow"><b>物品转交待确认</b>
    <small>#2847 · M-7 录音机</small></span><span class="review">查看 ${icon('ChevronRight', 15)}</span>`;
  return `<div class="overview"><div>
    <div class="panel">${button('last', cover, 'scene') + button('scope', backup, 'backup')}</div>
    <div class="panel quicks">${quick}</div>${button('m7', review, 'panel todo')}
    ${group('在场人物', party(), button('roster', '人物名册' + icon('ChevronRight', 15), 'more'))}
    </div><aside>${group('固定访问', list(pins), icon('Bookmark', 17))}
    ${group('最近访问', recent.length ? list(recent) : '<p class="empty panel">查看其他样本后会在这里显示。</p>', icon('History', 17))}
    </aside></div>`;
}

function detail(id) {
  const { title, meta, picture, text, icon: glyph, links } = samples[id];
  const art = picture == null ? `<span class="tile">${icon(glyph, 24)}</span>` : portrait(picture);
  return `<article class="panel"><div class="identity">${art}<div><h1>${title}</h1><small>${meta}</small></div></div>
    ${text.split('\n').map(t => `<p>${t}</p>`).join('')}</article>` + (links.length ? group('关联资料', list(links)) : '');
}

function settings() {
  const labels = { size: ['标准', '大', '特大'], nav: ['随屏宽', '顶部', '底部'], reopen: ['继续浏览', '回到首页'] };
  const choices = key => `<div class="choices panel">${labels[key].map((label, i) =>
    button('pref:' + key + ':' + i, label)).join('')}</div>`;
  const picker = themes.map((label, i) => button('pref:theme:' + i,
    `<span class="swatch theme${i}"></span><b class="grow">${label}</b>${icon('Check')}`, 'theme-option')).join('');
  return `<h1>界面设置</h1><p role="status"></p>` + group('主题', `<div class="panel">${picker}</div>`)
    + group('阅读字号', choices('size')) + group('导航位置', choices('nav')) + group('再次打开', choices('reopen'))
    + `<details class="panel"><summary>备份与恢复界面偏好</summary>
    <p>复制下方内容留存，或粘贴之前保存的偏好再点恢复。仅含本页四项设置。</p>
    <textarea aria-label="界面偏好" rows="3" maxlength="512" spellcheck="false"></textarea>
    <div class="choices">${button('restore', '恢复偏好') + button('reset', '恢复默认')}</div><small role="alert"></small></details>`;
}

export function createPreview(root) {
  const prefs = preferences();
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
  const tabs = sections.map((_, i) => ({ page: 'tab:' + i, scroll: 0 }));
  let active = 0, stack = [tabs[0]], worldTab = 0;
  const current = () => stack[stack.length - 1];

  function appearance() {
    const { theme, nav: position, size } = prefs.value;
    dialog.className = 'theme' + theme;
    dialog.dataset.nav = position;
    dialog.style.setProperty('--size', size + 'px');
    if (nav.dataset.theme !== String(theme)) {
      nav.dataset.theme = theme;
      nav.innerHTML = sections.map((label, i) => button('tab:' + i, icon(glyphs[theme][i]) + label)).join('');
      markTab();
    }
    if (current().page !== 'settings') return;
    for (const el of main.querySelectorAll('[data-do^="pref:"]')) {
      const [, k, i] = el.dataset.do.split(':');
      el.setAttribute('aria-pressed', String(options[k][i] === prefs.value[k]));
    }
    find('[role="status"]').textContent = prefs.warning;
    find('textarea').value = encode(prefs.value);
    find('[role="alert"]').textContent = '';
  }
  function markTab() {
    Array.from(nav.children).forEach((el, i) => el.setAttribute('aria-current', i === active ? 'page' : 'false'));
  }
  function results(query) {
    const ids = search(query);
    find('.results').innerHTML = ids.length ? list(ids) : '<p class="empty panel">没有匹配的样本</p>';
  }
  function content(page) {
    if (page === 'settings') return settings();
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
      case 5: return title + group('试装与版本', list(['scope'])) + group('资料整理', list(['organize', 'm7']));
    }
  }
  function render() {
    const { page, scroll, query = '' } = current();
    // Move focus before replacing content. Only a saved nonzero offset needs a new layout.
    if (dialog.open) {
      main.focus({ preventScroll: true });
      if (!scroll && main.scrollTop) main.scrollTop = 0;
    }
    const nested = stack.length > 1;
    find('[data-do="back"]').hidden = !nested;
    find('.sigil').hidden = nested;
    find('[data-do="search"]').hidden = page === 'search';
    find('[data-do="settings"]').hidden = page === 'settings';
    nav.hidden = nested;
    main.innerHTML = `<div class="${page === 'tab:0' ? 'wide' : 'page'}">${content(page)}</div>`;
    if (page === 'settings') appearance();
    if (page === 'search') {
      find('input').value = query;
      results(query);
    }
    if (scroll) main.scrollTop = scroll;
  }
  function back() {
    if (stack.length === 1) return dialog.close();
    stack.pop();
    render();
  }
  function navigate(action) {
    if (action === 'close') return dialog.close();
    if (action === 'back') return back();
    const [kind, key, index] = action.split(':');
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
      if (prefs.set(next) || kind !== 'pref') appearance();
      if (kind !== 'pref' && !prefs.warning) find('[role="alert"]').textContent = '已恢复';
      return;
    }
    current().scroll = main.scrollTop;
    if (kind === 'tab' || action === 'roster') {
      const target = action === 'roster' ? 2 : Number(key);
      if (action === 'roster') { worldTab = 0; tabs[2].scroll = 0; }
      if (target === active) { main.scrollTop = 0; return; }
      active = target;
      stack = [tabs[active]];
      markTab();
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
      const previous = stack.findIndex(frame => frame.page === action);
      if (previous >= 0) stack.length = previous + 1;
      else stack.push({ page: action, scroll: 0 });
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
  dialog.addEventListener('input', event => {
    if (event.target.type !== 'search') return;
    current().query = event.target.value;
    results(current().query);
  });
  dialog.addEventListener('cancel', event => { event.preventDefault(); back(); });
  appearance();
  return {
    open() {
      if (dialog.open) return;
      // Let native modal focus settle on the light shell before the first content layout.
      if (!main.firstChild) {
        dialog.showModal();
        render();
        return;
      }
      if (prefs.value.reopen === 'home' && (stack.length > 1 || active !== 0)) {
        active = 0;
        tabs[0].scroll = 0;
        stack = [tabs[0]];
        markTab();
        render();
      }
      dialog.showModal();
      if (prefs.value.reopen === 'home') main.scrollTop = 0;
      main.focus({ preventScroll: true });
    },
    dispose() {
      if (dialog.open) dialog.close();
      dialog.remove();
    }
  };
}
