import { scopes, densities, densityFor, parentScope, fontName } from './state.js?ver=__VERSION__';

import { builtin } from './media.js?ver=__VERSION__';

const labels = ['宽松', '标准', '紧凑', '极紧凑'];
const pages = ['home', 'memory', 'world', 'story', 'library', 'manage'];
const worldLists = ['people', 'items', 'places', 'world'];

export function scopeFor(active, worldTab, page) {
  if (page === 'search') return 'search';
  if (page === 'roster') return 'people';
  return active === 2 ? worldLists[worldTab] : pages[active];
}

const examples = {
  memory: ['last', 'previous'], items: ['m7', 'chip'], places: ['room', 'tower'],
  story: ['signal', 'missing'], library: ['chart', 'log'], manage: ['scope', 'organize'],
  people: ['lin', 'xu'], world: ['jiang', 'm7'], home: ['xu', 'tower']
};

export function readingUI(group, choices) {
  const ranges = (name, title, min, max, step) => `<label class="range">
    <span>${title}</span><output data-value="${name}"></output>
    <input type="range" min="${min}" max="${max}" step="${step}" data-reading="${name}"></label>`;
  const help=(k,label)=>`<button type="button" class="help" data-do="help:${k}" aria-label="${label}帮助">？</button>`;
  return group('列表密度', `<div class="panel density-settings">
    <div class="scope-line"><button type="button" data-do="pick:scope" class="select" aria-label="设置范围"></button>
      <select hidden aria-label="设置范围" data-scope>
      <option value="global">全局默认</option>${Object.entries(scopes).map(([k,n]) =>
        `<option value="${k}">${n}</option>`).join('')}</select>
      <button type="button" class="inherit" data-do="inherit">跟随全局</button></div>
    <div class="choices">${labels.map((n,i) =>
      `<button type="button" data-do="density:${i}">${n}</button>`).join('')}</div>
    <div class="density-demo"></div></div>`,help('density','列表密度'))
    + group('正文阅读', `<div class="panel reading-settings">
      ${choices('font')}
      <div class="font-grid">${Object.values(builtin).map(([name],i)=>
        `<button type="button" data-do="pref:font:${i+4}">${name}</button>`).join('')}</div>
      <div class="font-tools"><button type="button" data-do="pick:fonts" class="select">已导入字体</button>
        <button type="button" data-do="file:font">＋ 导入字体</button>
        <input hidden type="file" data-file="font" accept=".ttf,.otf,.woff,.woff2"></div>
      <small class="media-note" data-font-note role="status"></small>
      <label class="family" hidden>字体名称
        <input type="text" data-reading="custom" maxlength="80" placeholder="如 霞鹜文楷" autocomplete="off">
        <small>填写系统或酒馆已加载的字体名称，找不到时使用系统字体。</small>
        <small class="font-error" role="status"></small>
      </label>
      ${ranges('textSize', '正文字号', 14, 22, 1)}
      ${ranges('spacing', '阅读行距', 1.5, 2.4, .05)}
      <div class="prose reading-demo"><p>“那五分钟，你还留着吗？”</p>
        <p>海雾散开，灯塔的影子在波纹里慢慢拉长。窗外又闪过三短一长的灯号。</p></div>
    </div>`,help('read','正文阅读'))
    + group('界面动效', choices('motion'))
    + '<p class="hint">系统开启减少动态效果时，界面会优先遵循系统设置。</p>';
}

export function chooseDensity(prefs, scope, index) {
  const value = densities[index];
  if (scope === 'global') return { ...prefs, density: value };
  const overrides = { ...prefs.overrides };
  if (value) overrides[scope] = value;
  else delete overrides[scope];
  return { ...prefs, overrides };
}

export function previewDensity(main, prefs, scope, list) {
  const selector = main.querySelector('[data-scope]');
  selector.value = scope;
  for (const option of selector.options) {
    const k = option.value;
    if (k === 'global') continue;
    const label = scopes[k] + (prefs.overrides[k] ? ' · ' + labels[densities.indexOf(prefs.overrides[k])] : '');
    if (option.textContent !== label) option.textContent = label;
  }
  main.querySelector('[data-do="pick:scope"]').textContent = selector.selectedOptions[0].textContent;
  const inherit = main.querySelector('.inherit');
  inherit.hidden = scope === 'global';
  inherit.disabled = !prefs.overrides[scope];
  inherit.textContent = parentScope(scope) === 'world' ? '跟随世界' : '跟随全局';
  const demo = main.querySelector('.density-demo');
  if (demo.dataset.scope !== scope) {
    demo.dataset.scope = scope;
    demo.innerHTML = list(examples[scope] || ['xu', 'last', 'm7']);
  }
  const density = densityFor(prefs, scope);
  demo.dataset.density = density;
  main.querySelectorAll('[data-do^="density:"]').forEach((el, i) => {
    el.setAttribute('aria-pressed', String(density === densities[i]));
  });
}

function family(font, name, id) {
  if (builtin[font] || font === 'upload') return `"MnemNext-${font === 'upload' ? id : font}",system-ui,sans-serif`;
  if (font === 'custom' && name && fontName(name)) return `"${name}",system-ui,sans-serif`;
  if (font === 'serif') return '"Noto Serif CJK SC","Songti SC",SimSun,serif';
  if (font === 'sans') return '"Noto Sans CJK SC","Microsoft YaHei",sans-serif';
  return 'system-ui,sans-serif';
}
export function typography(el, prefs) {
  el.style.setProperty('--text-size', prefs.textSize + 'px');
  el.style.setProperty('--spacing', String(prefs.spacing));
  el.style.setProperty('--reading-font', family(prefs.font, prefs.custom, prefs.fontId));
}
function scale(input) {
  const proportion = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min));
  input.style.setProperty('--filled', proportion * 100 + '%');
}
export function previewReading(main, prefs) {
  main.querySelector('.family').hidden = prefs.font !== 'custom';
  for (const el of main.querySelectorAll('[data-reading]')) {
    const name = el.dataset.reading;
    if (el.value !== String(prefs[name])) el.value = prefs[name];
    if (el.type === 'range') scale(el);
    const output = main.querySelector('[data-value="' + name + '"]');
    if (output) output.textContent = name === 'spacing' ? prefs.spacing.toFixed(2) : prefs.textSize + ' px';
  }
  main.querySelector('.font-error').textContent = '';
  typography(main.querySelector('.reading-demo'), prefs);
}

// Slider movement touches the sample and its numeric readout only. Commit on release or exit.
export function previewInput(main, input, prefs) {
  const key = input.dataset.reading;
  const val = key === 'custom' ? input.value : Number(input.value);
  if (key === 'custom') {
    const valid = fontName(val);
    main.querySelector('.font-error').textContent = valid ? '' : '请输入字体名称，不支持链接或样式代码。';
    if (!valid) return null;
  } else {
    scale(input);
    main.querySelector('[data-value="' + key + '"]').textContent = key === 'spacing' ? val.toFixed(2) : val + ' px';
  }
  const next = { ...prefs, [key]: val };
  typography(main.querySelector('.reading-demo'), next);
  return next;
}

export function playMotion(node, mode) {
  if (!node?.animate || mode === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const frames = mode === 'reduced' ? [{opacity:.86}, {opacity:1}] :
    [{opacity:.65, transform:'translateY(5px)'}, {opacity:1, transform:'translateY(0)'}];
  node.animate(frames, { duration: mode === 'normal' ? 155 : 75, easing:'ease-out' });
}
