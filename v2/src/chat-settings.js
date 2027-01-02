import { ranges, topics, levels, options } from './state.js?ver=__VERSION__';
import { paint } from './chat.js?ver=__VERSION__';

const actionLabels = ['打开插件','快捷菜单','当前地图','注入详情','资料整理','指定注入','任务与待办','聊天设置'];
const modeLabels = ['关闭','仅异常','正常及异常'];
const onOff = ['开','关'];
const names = {
  ball:['显示','隐藏'],shape:['圆形','方形','菱形'],dock:['两侧吸附','自由停放','半隐藏'],
  symbol:['星轨','书本','星光','图片'],shade:onOff,glass:onOff,place:['球旁','顶部','中部']
};
const range = (key,label) => {
  const [min,max,step]=ranges[key];
  return `<label class="range"><span>${label}</span><output data-unit="${key}"></output>
    <input type="range" min="${min}" max="${max}" step="${step}" data-chat="${key}"></label>`;
};
export const choicesFor = key => (options[key]===levels ? modeLabels : actionLabels)
  .map((name,i)=>[options[key][i],name]);
export function chatSettings(group,button) {
  const segment = key => '<div class="choices panel">'+names[key].map((n,i)=>button('pref:'+key+':'+i,n)).join('')+'</div>';
  const line=(k,label)=>`<div class="line"><span>${label}</span>${segment(k)}</div>`;
  const pick=(k,label)=>`<div class="line"><span>${label}</span>${button('pick:'+k,'','select')}</div>`;
  const demo = text => `<div class="mn-demo" aria-hidden="true"><span class="mn-ball"></span>
    <span class="mn-bubble">${text}</span></div>`;
  return `<div class="chat-controls">${group('悬浮球',demo('长按打开快捷菜单')+
    '<div class="panel">'+line('ball','聊天入口')+line('shape','形状')+line('symbol','图标')+
    '<div class="file-tools">'+button('file:photo','选择本机图片')+button('erasePhoto','移除图片')+
    '<input hidden type="file" data-file="photo" accept="image/png,image/jpeg,image/webp"></div>'+
    '<small class="media-note" role="status" data-photo-note></small>'+
    range('diameter','大小')+range('alpha','不透明度')+line('dock','停靠')+
    pick('tap','短按')+pick('hold','长按')+'<div class="file-tools">'+button('swap','互换短按和长按')+
    button('resetPoint','位置复原')+'</div></div>',button('help:ball','？','help','悬浮球帮助'))}
    ${group('状态气泡',demo('资料整理完成 · 查看详情')+
    '<div class="panel">'+line('place','位置')+range('width','最大宽度')+range('height','最小高度')+
    range('bubbleSize','提示字号')+range('opacity','底色不透明度')+range('duration','停留时间')+
    line('shade','柔和阴影')+line('glass','局部玻璃效果')+'</div>',button('help:bubble','？','help','气泡帮助'))}
    ${group('提示类别','<div class="panel">'+Object.entries(topics).map(([k,n])=>pick(k,n)).join('')+'</div>')}
    <p class="hint">严重阻塞始终保留处理入口。下列试用会回到聊天，只演示样本状态。</p>
    <div class="panel choices">${button('try:normal','普通提示')+button('try:run','后台任务')+button('try:guard','模拟拦截')}</div>
    ${button('tasks','查看任务与待办','wide-btn')}
  </div>`;
}
export function chatPreview(panel,p,photo,key) {
  if (!key) {
    for (const sample of panel.querySelectorAll('.mn-demo')) paint(sample,p,photo);
  } else if (key!=='duration') {
    const vars={diameter:'d',alpha:'a',width:'bw',height:'bh',bubbleSize:'bf',opacity:'fog'};
    const css=key==='opacity' || key==='alpha' ? String(p[key]/100) : p[key]+'px';
    for (const sample of panel.querySelectorAll('.mn-demo')) sample.style.setProperty('--mn-'+vars[key],css);
  }
  for (const el of panel.querySelectorAll('[data-chat]')) {
    const k=el.dataset.chat;
    if (key && k!==key) continue;
    if (+el.value!==p[k]) el.value=p[k];
    el.style.setProperty('--filled', (p[k]-el.min)/(el.max-el.min)*100+'%');
    panel.querySelector('[data-unit='+k+']').textContent=p[k]+
      (['alpha','opacity'].includes(k)?'%':k==='duration'?' 秒':' px');
  }
  if (key) return;
  for (const el of panel.querySelectorAll('[data-do^="pick:"]')) {
    const k=el.dataset.do.slice(5);
    el.textContent=choicesFor(k)[options[k].indexOf(p[k])][1];
  }
  panel.querySelector('[data-do=erasePhoto]').hidden=!photo;
  panel.querySelector('[data-do="pref:symbol:3"]').disabled=!photo;
}
export function sampleNotice(type) {
  if (type==='guard') return {topic:'recall',kind:'guard',title:'模拟拦截 · 前情缺失 #2831–2833，点此核对',compact:'前情缺失 · 核对示例'};
  if (type==='run') return {topic:'manual',kind:'run',title:'示例 · 资料整理已开始',compact:'整理中 · 40%'};
  return {topic:'manual',kind:'normal',title:'示例 · 资料核对完成'};
}

export function capabilities() {
  let storage=false;
  try { storage=!!window.indexedDB; } catch { /* restricted origin */ }
  const rows=[
    ['界面窗口',innerWidth+' × '+innerHeight+' px · '+(window.visualViewport?'可跟随可视区域':'使用窗口高度，键盘待测')],
    ['宿主聊天窗口','待测 · 未读聊天、窗口起点、楼层定位或 swipe'],
    ['偏好与本机资料','界面偏好使用本机存储。档案保存和恢复待测'],
    ['独立文件库',!storage?'不可用，无法保留导入文件':'检测到 IndexedDB，容量与持久性待测'],
    ['字体与文件',typeof FontFace==='function' && window.File && window.Blob?'支持网页字体和文件选择接口，原生选取待测':'接口不全，使用系统字体'],
    ['Worker',typeof Worker==='function'?'检测到接口，实际创建与负载待测':'不可用，长任务暂不开启'],
    ['资源加载','Next 脚本和样式已加载。字库按需加载，离线缓存待测'],
    ['生成暂停与停止','待测 · 未调用宿主停止接口，演示不影响生成'],
    ['写槽与最终组装','待测 · 未写提示槽、未核对实发内容'],
    ['宿主文件与备份','待测 · 未申请文件权限、未访问聊天档案']
  ];
  return '<div class="panel">'+rows.map(([name,value])=>'<div class="cap"><b>'+name+'</b><small>'+value+'</small></div>').join('')+'</div>';
}
