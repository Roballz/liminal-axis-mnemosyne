// R4's fictional cast. No host IDs, live tasks or stored story records.
export const cast = ['lin', 'xu', 'jiang'];
export const pins = ['xu', 'signal', 'tower'];
export const shortcuts = [
  ['injection', 'Layers', '注入详情'], ['organize', 'Folders', '资料整理'],
  ['map', 'Map', '当前地图'], ['choose', 'ScanLine', '指定注入']
];
export const world = {
  人物: cast, 物品: ['m7', 'chip'], 地点: ['tower', 'room'], 地图: ['map']
};

function card(title, meta, icon, text, links, picture) {
  return { title, meta, icon, text, links, picture };
}
export const samples = {
  lin: card('林澈', '海洋声学研究员', 'UserRound',
    '观测站 · 28 岁\n林澈穿着深蓝色防水夹克，左手夹着刚取出的存储卡。\n他能从一段混有雨声的录音里分辨出两艘不同的船。',
    ['chip', 'm7', 'last'], 0),
  xu: card('许知遥', '航线测绘师', 'UserRound',
    '远航队 · 27 岁 · 主角\n她把耳机搁在桌沿，海图摊在接收机和玻璃窗之间。\n她画的海图上常有两套线。实线记船走过的路，铅笔虚线记尚未核实的口述。',
    ['m7', 'chart', 'last'], 1),
  jiang: card('江屿', '救援队飞行员', 'UserRound',
    '搜救队 · 26 岁\n江屿将耳麦推向一边，在窗前核对港口的灯号。\n两年前的一次大雾救援中，他靠老灯塔的手动灯号找到了返航的方向。',
    ['signal', 'tower', 'last'], 2),
  last: card('被抹去的五分钟', '#2847 · 21:16', 'BookOpenText',
    '2086.05.07　北岬灯塔 · 观测室\n“那五分钟，你还留着吗？”\n许知遥问那段录音还在不在。林澈将 M-7 录音机交给她，自己留下存储卡。江屿辨认出窗外三短一长的灯号，正是潮汐号失联前最后一次联络用的旧呼号。',
    [...cast, 'm7', 'signal']),
  previous: card('灯室重启', '#2845 · 21:08', 'BookOpenText',
    '2086.05.07　北岬灯塔 · 观测室\n江屿合上备用电闸。接收机亮起，屏幕上的最后一条记录停留在三年前的五月七日。',
    ['jiang', 'room', 'last']),
  m7: card('M-7 录音机', '物品 · 待核对转交', 'AudioLines',
    '林澈 → 许知遥　× 1\n#2847 中，许知遥接过机身。存储卡仍在林澈手里，需要分开记录。\n这里仅展示转交前后的差异，无法提交变动。', ['lin', 'xu', 'chip', 'last']),
  chip: card('存储卡', '物品 · 林澈持有', 'Package', '从 M-7 中取出，录音是否完整仍待核实。', ['lin', 'm7']),
  tower: card('北岬灯塔', '临海市 · 北岬', 'Anchor', '雾天的备用航标，观测室位于顶层。', ['room', 'map']),
  room: card('观测室', '北岬灯塔 · 顶层', 'MapPin', '窗户朝向港口。接收机已恢复供电。', [...cast, 'map']),
  map: card('当前地图', '地点路径 · 文字示例', 'Map', '临海市 › 北岬 › 北岬灯塔 › 顶层 › 观测室\n当前位置在灯塔顶层，向窗外可见港口。', ['room', 'tower']),
  signal: card('潮汐号的旧呼号', '事件链 · #2845–2847', 'Radio',
    '三短一长。失联前的最后一组灯号又出现了。\n接收机停在三年前的五月七日。八分钟后，江屿在窗前认出了旧呼号。', ['previous', 'last', 'log']),
  missing: card('消失的录音', '悬念 · 尚未解开', 'Waves', '许知遥追问的五分钟，是否还留在林澈手中的存储卡上？', ['last', 'chip']),
  chart: card('北岬航线图', '资料库 · 海图图例', 'NotebookText',
    '实线　已航行的路线\n虚线　有待核实的口述航线\n背面　沿岸地名及其旧称', ['xu', 'tower']),
  log: card('港口灯号表', '资料库 · 旧航标', 'Sailboat', '三短一长　潮汐号旧呼号\n识别来源　江屿在观测室的辨认记录', ['signal', 'jiang']),
  injection: card('本轮注入详情', '只读示例 · 未发送', 'Layers',
    '前情候选　灯室重启\n地点候选　北岬灯塔 · 观测室\n没有连接聊天或模型，以下仅演示从候选资料回查来源。', ['previous', 'room']),
  organize: card('资料整理', '待核对 · 1 项', 'Folders', '本楼将录音机和存储卡分开记录。可查看两件物品的去向。', ['m7', 'chip']),
  choose: card('本轮指定注入', '候选示例 · 未指定', 'ScanLine', '可查看资料内容。本批不改变提示词或下一轮发送内容。', ['chart', 'log']),
  scope: card('试装范围', 'Mnemosyne Next · v__VERSION__', 'ShieldCheck',
    '第 02c 批 · 聊天交互与字体试装\n本机保存界面偏好和导入的字体、悬浮球图片。草稿仅本页有效。后台检查 Next 新版。更新前检查生成及草稿状态，不发送聊天数据，不接管生成或读写日用档案。\n故事与待办均为示例，未接入备份。可在扩展管理中单独停用 Next 并重载。', [])
};

export function search(query) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return Object.keys(samples).filter(id => {
    const { title, meta, text } = samples[id];
    const value = [title, meta, text].join(' ').toLowerCase();
    return terms.every(term => value.includes(term));
  });
}
