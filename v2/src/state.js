export const key = 'mnemosyne.next.ui.v1';
export const themes = ['数码档案馆', '深空终端', '现代典藏'];
export const sections = ['首页', '记忆', '世界', '剧情', '资料库', '管理'];
export const options = {
  theme: [0, 1, 2],
  size: [14, 16, 18],
  nav: ['auto', 'top', 'bottom'],
  reopen: ['resume', 'home'],
  retap: [true, false],
  swipe: [true, false]
};
export const defaults = Object.fromEntries(Object.entries(options).map(([k, list]) => [k, list[0]]));

export function decode(text) {
  const data = JSON.parse(text);
  if (data?.version !== 1) throw new Error('偏好版本不匹配');
  const clean = {};
  for (const [k, values] of Object.entries(options)) {
    // The original v1 export had four fields. Never migrate on a read.
    if ((k === 'retap' || k === 'swipe') && !(k in data)) {
      clean[k] = defaults[k];
      continue;
    }
    if (!values.includes(data[k])) throw new Error('界面偏好格式错误');
    clean[k] = data[k];
  }
  return clean;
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
