export const key = 'mnemosyne.next.ui.v1';
export const themes = ['数码档案馆', '深空终端', '现代典藏'];
export const sections = ['首页', '记忆', '世界', '剧情', '资料库', '管理'];
export const scopes = {
  home: '首页', memory: '记忆', world: '世界', people: '世界 · 人物', items: '世界 · 物品',
  places: '世界 · 地点', story: '剧情', library: '资料库', manage: '管理', search: '搜索结果'
};
export const densities = ['roomy', 'standard', 'compact', 'minimal'];
export function parentScope(scope) {
  return ['people', 'items', 'places'].includes(scope) ? 'world' : 'global';
}
export function densityFor(prefs, scope) {
  return prefs.overrides[scope] || prefs.overrides[parentScope(scope)] || prefs.density;
}
export function fontName(text) {
  return typeof text === 'string' && text.length <= 80 && /^[\p{L}\p{M}\p{N} ._()-]*$/u.test(text);
}
export const options = {
  theme: [0, 1, 2],
  size: [14, 16, 18],
  nav: ['auto', 'top', 'bottom'],
  reopen: ['resume', 'home'],
  retap: [true, false],
  swipe: [true, false],
  font: ['system', 'sans', 'serif', 'custom'],
  motion: ['normal', 'reduced', 'off']
};
export const defaults = {
  ...Object.fromEntries(Object.entries(options).map(([k, list]) => [k, list[0]])),
  density: 'standard', overrides: {}, textSize: 16, spacing: 1.95, custom: ''
};

export function decode(text) {
  const data = JSON.parse(text);
  if (data?.version !== 1) throw new Error('偏好版本不匹配');
  const clean = { ...defaults, overrides: {} };
  for (const [k, values] of Object.entries(options)) {
    // First two releases exported four or six v1 fields. Migrate in memory only.
    if (!(k in data) && !['theme', 'size', 'nav', 'reopen'].includes(k)) continue;
    if (!values.includes(data[k])) throw new Error('界面偏好格式错误');
    clean[k] = data[k];
  }
  const { density = defaults.density, overrides = {}, textSize = data.size,
    spacing = defaults.spacing, custom = '' } = data;
  if (!densities.includes(density) || !Number.isInteger(textSize) || textSize < 14 || textSize > 22 ||
      typeof spacing !== 'number' || spacing < 1.5 || spacing > 2.4 ||
      Math.abs(spacing * 20 - Math.round(spacing * 20)) > 1e-8 || !fontName(custom) ||
      !overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new Error('阅读偏好格式错误');
  }
  for (const [scope, value] of Object.entries(overrides)) {
    if (!Object.hasOwnProperty.call(scopes, scope) || !densities.includes(value)) throw new Error('未知列表设置');
    clean.overrides[scope] = value;
  }
  return { ...clean, density, textSize, spacing, custom: custom.trim() };
}
export function encode(value) {
  return JSON.stringify({ version: 1, ...value });
}
export function preferences(storage = () => window.localStorage) {
  let value = { ...defaults };
  let warning = '';
  try {
    const raw = storage().getItem(key);
    if (raw !== null) value = decode(raw);
  } catch {
    warning = '未能读取偏好，已使用默认设置。';
  }
  return {
    get value() { return value; },
    get warning() { return warning; },
    set(next) {
      const clean = decode(encode(next));
      const data = encode(clean);
      if (data === encode(value) && !warning) return false;
      value = clean;
      try {
        storage().setItem(key, data);
        warning = '';
      } catch {
        warning = '本机存储不可用，本次调整仅在当前页面有效。';
      }
      return true;
    }
  };
}
