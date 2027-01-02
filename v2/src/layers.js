import { draftWindow } from './draft.js?ver=__VERSION__';
import { samples, shortcuts } from './samples.js?ver=__VERSION__';
import { choicesFor } from './chat-settings.js?ver=__VERSION__';
import { fontList, removeFont } from './media.js?ver=__VERSION__';
import { playMotion } from './reading.js?ver=__VERSION__';

const help = {
  ball:['悬浮球','在聊天中拖动，松手保存位置。长按约半秒后松手。半隐藏时从露出的部分拖出。关闭球后仍可从魔杖打开插件。图片仅保存在本机。'],
  bubble:['状态气泡','普通提示按停留时间消失。任务和阻塞会缩成可点的标记。关掉悬浮球时，球旁提示移到顶部。文字不随底色变淡。'],
  read:['正文阅读','点选内置字库，或导入本机 TTF、OTF、WOFF、WOFF2。自定义可沿用已安装的字体名称。字体只影响样文、详情和编辑区，不修改酒馆。'],
  density:['列表密度','点范围可搜索并定位当前值。人物、物品和地点均可跟随世界。每行仍可点击，密度不影响正文。'],
  draft:['临时草稿','编辑只影响本页内存，不改样本或聊天。长文超过 16,000 个文本单元时分段编辑，点「整篇」可统一查看和复制，切段会重置输入框的撤销历史。收起后能继续。刷新、停用或关闭酒馆前请复制留存。'],
  settings:['界面设置','阅读和外观分开调整。聊天页可试用悬浮球与气泡。偏好可在外观页备份，导入的文件只在当前设备上。']
};
const textButton = (name,label) => '<button type="button" data-layer="'+name+'">'+label+'</button>';
const tools = (...pairs) => '<div class="sheet-actions">'+pairs.map(pair=>textButton(...pair)).join('')+'</div>';

export function layers({dialog,main,prefs,chat,exit,go,save,fonts,refresh,showTasks}) {
  const host=document.createElement('div');
  host.className='layers';
  host.hidden=true;
  dialog.append(host);
  const pages=[], drafts=new Map();
  let previous, transient=false, resume, composing=false, busy=false;
  const active=()=>pages[pages.length-1];
  const root=dialog.getRootNode();
  const focus = node => node?.focus({preventScroll:true});
  function display() {
    const page=active();
    host.hidden=!page;
    for (const node of dialog.children) if (node!==host) {
      node.inert=!!page;
      if (page) node.setAttribute('aria-hidden','true');
      else node.removeAttribute('aria-hidden');
    }
    dialog.toggleAttribute('data-peek',transient);
    host.textContent=''; if (page) host.append(page.box);
    if (page) {
      page.box.scrollTop=page.scroll||0;
      focus(page.focus?.isConnected ? page.focus : page.box);
      page.restore?.();
      playMotion(page.box,prefs.value.motion);
    } else {
      focus(previous?.isConnected ? previous : main);
      previous=null;
      showTasks();
    }
  }
  // A sheet can be lifted by its title. Never treat a gesture inside text as a close.
  function handle(box) {
    const grip=box.querySelector('.sheet-title');
    let stroke;
    grip.addEventListener('pointerdown',e=>{
      if (!e.isPrimary || e.button!==0 || e.target.closest('button')) { stroke=null; return; }
      const room=Math.max(0,(dialog.clientWidth-box.offsetWidth)/2);
      stroke={x:e.clientX,y:e.clientY,id:e.pointerId,room,dx:parseFloat(box.style.left)||0};
      if (e.isTrusted) try { grip.setPointerCapture(e.pointerId); } catch { stroke=null; }
    });
    grip.addEventListener('pointermove',e=>{
      if (stroke?.id!==e.pointerId || !stroke.room) return;
      const offset=stroke.dx+e.clientX-stroke.x;
      box.style.left='clamp(min(0px,340px - 50vw), '+Math.max(-stroke.room,Math.min(offset,stroke.room))+'px, max(0px,50vw - 340px))';
    });
    grip.addEventListener('pointerup',e=>{
      if (stroke?.id!==e.pointerId) return;
      const dy=e.clientY-stroke.y, dx=Math.abs(e.clientX-stroke.x);
      stroke=null;
      if (Math.abs(dy)<36 || dx>Math.abs(dy)*.6) return;
      if (dy>0 && !box.classList.contains('lifted')) back();
      else box.classList.toggle('lifted',dy<0);
    });
    grip.addEventListener('pointercancel',()=>{stroke=null;});
  }
  function push(title,body,handler,cls='') {
    if (!pages.length) previous=root.activeElement;
    else {
      active().remember?.();
      active().scroll=active().box.scrollTop;
      active().focus=root.activeElement;
    }
    const box=document.createElement('section');
    box.className='sheet '+cls;
    box.setAttribute('role','dialog');
    box.setAttribute('aria-label',title);
    box.tabIndex=-1;
    box.innerHTML='<div class="sheet-title"><b></b>'+textButton('back','返回')+'</div>'+body;
    box.querySelector('b').textContent=title;
    if (cls!=='editor') handle(box);
    const page={box,handler};
    pages.push(page);
    display();
    return page;
  }
  function clear() {
    transient=false;
    pages.length=0;
    display();
  }
  function pop() {
    if (busy) return;
    pages.pop();
    if (!pages.length && transient) { transient=false; exit(); }
    else display();
  }
  function back() {
    const page=active();
    if (!page) return false;
    if (!busy && !composing) {
      if (page.leave) page.leave();
      else pop();
    }
    return true;
  }
  host.addEventListener('click',e=>{
    e.stopPropagation();
    const button=e.target.closest('[data-layer]');
    if (!button || !active() || busy) return;
    if (button.dataset.layer==='back') back();
    else active().handler?.(button.dataset.layer);
  });
  host.addEventListener('compositionstart',()=>{composing=true;});
  host.addEventListener('compositionend',()=>{composing=false;});
  host.addEventListener('focusout',()=>{composing=false;});
  host.addEventListener('keydown',e=>{
    if (e.key==='Escape' && (e.isComposing || composing)) e.preventDefault();
    if (e.key!=='Tab') return;
    const all=[...host.querySelectorAll('button,input,textarea')].filter(n=>!n.disabled && n.getClientRects().length);
    const end=e.shiftKey?all[0]:all[all.length-1];
    if (root.activeElement===end || root.activeElement===active().box) {
      e.preventDefault(); focus(e.shiftKey?all[all.length-1]:all[0]);
    }
  });
  function full(id) {
    clear();
    go(id);
  }
  function preview(id) {
    const s=samples[id];
    fonts.use(prefs.value,true);
    push(s.title,'<small>'+s.meta+'</small><div class="prose"><p></p></div>'+
      tools(['edit','长文草稿'],['full','打开完整档案']),action=>{
      if (action==='edit') edit(id);
      if (action==='full') full(id);
    }).box.querySelector('p').textContent=s.text;
  }
  function edit(id) {
    fonts.use(prefs.value,true);
    const old=drafts.get(id);
    const page=push(samples[id].title,
      '<div class="draft-info">临时草稿 · 仅本次页面保留'+textButton('hint','？')+'</div>'+
      '<div class="draft-pages" hidden>'+textButton('prev','上一段')+'<span></span>'+textButton('next','下一段')+textButton('whole','整篇')+'</div>'+
      '<textarea rows="4" spellcheck="false" aria-label="临时长文草稿"></textarea>'+
      tools(['close','收起到聊天'],['expand','全屏'],['keep','保留草稿']),action=>{
        if (['prev','next','whole'].includes(action)) { editor.change(action); return; }
        if (action==='hint') showHelp('draft');
        if (action==='expand') {
          const large=page.box.classList.toggle('expanded');
          page.box.querySelector('[data-layer=expand]').textContent=large?'还原':'全屏';
          fit();
        }
        if (action==='close') exit();
        if (action==='keep') { capture(); pop(); }
      },'editor');
    const input=page.box.querySelector('textarea');
    let fitId, saturated=false;
    function fit() {
      if (fitId || saturated || page.box.classList.contains('expanded')) return;
      fitId=requestAnimationFrame(()=>{
        fitId=null;
        if (!input.isConnected || page.box.classList.contains('expanded')) return;
        // Once the editor fills the viewport, leave scrolling and caret anchoring to the browser.
        const h=input.scrollHeight;
        if (h>input.clientHeight+1) {
          saturated=h>=innerHeight*.55;
          input.style.height=Math.min(h+4,innerHeight*.55)+'px';
        }
      });
    }
    const editor=draftWindow(input,page.box.querySelector('.draft-pages'),old,samples[id].text,fit);
    if (old?.full) page.box.querySelector('[data-layer=expand]').click();
    focus(input);
    if (old) input.setSelectionRange(old.start,old.end,old.direction);
    fit();
    if (old) input.scrollTop=old.scroll;
    function capture() {
      if (!editor.dirty) drafts.delete(id);
      else drafts.set(id,{...editor.snapshot(),start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection,
        scroll:input.isConnected?input.scrollTop:position?.[3]||0,full:page.box.classList.contains('expanded')});
    }
    page.editor={id,capture,get dirty(){return editor.dirty;}};
    let position;
    page.remember=()=>{position=[input.selectionStart,input.selectionEnd,input.selectionDirection,input.scrollTop];};
    page.restore=()=>{
      if (!position) return;
      input.setSelectionRange(position[0],position[1],position[2]);
      input.scrollTop=position[3];
    };
    page.leave=()=>{
      if (!editor.dirty && !old) return pop();
      push('离开编辑','<p>草稿只在当前页面保留，刷新后会清空。</p>'+
        tools(['drop','丢弃草稿'],['back','继续编辑'],['keep','保留草稿']),action=>{
        if (action==='keep') capture();
        else drafts.delete(id);
        pages.pop(); pop();
      });
    };
  }
  function picker(title,items,selected,apply,{multiple=false,manage=false}={}) {
    const chosen=new Set(selected);
    const page=push(title,'<input type="search" maxlength="80" placeholder="搜索名称" aria-label="搜索选项">'+
      '<div class="pick-list"></div><small role="status"></small>'+
      (multiple?tools(['range','选中筛选结果'],['empty','清空'],['ok','查看所选']):''),
      action=>{
        const [type,n]=action.split(':');
        if (type==='ok') { if (chosen.size) {pop(); apply([...chosen]);} return; }
        if (type==='range') visible.forEach(i=>chosen.add(items[i][0]));
        else if (type==='empty') chosen.clear();
        else {
          const [id]=items[n];
          if (type==='remove') {
            push('移除本机字体','<p>将从当前设备删除这个字体文件。正在使用时恢复系统字体。</p>'+
              tools(['back','取消'],['yes','移除']),async()=>{
              busy=true;
              try {
                await removeFont(id);
                if (prefs.value.fontId===id) save({fontId:'',font:prefs.value.font==='upload'?'system':prefs.value.font});
                busy=false; pop(); pop();
              } catch { active().box.querySelector('p').textContent='移除失败，请检查本机存储。'; }
              finally { busy=false; }
            });
            return;
          }
          if (!multiple) {pop(); apply(id); return;}
          if (chosen.has(id)) chosen.delete(id); else chosen.add(id);
        }
        filter();
      });
    const input=page.box.querySelector('input'), list=page.box.querySelector('.pick-list');
    let visible=[];
    function filter() {
      const scroll=list.scrollTop;
      const q=input.value.trim().toLowerCase();
      visible=[];
      list.textContent='';
      items.forEach(([id,name],i)=>{
        if (!name.toLowerCase().includes(q)) return;
        visible.push(i);
        const line=document.createElement('div');
        line.innerHTML=textButton('pick:'+i,'')+(manage?textButton('remove:'+i,'移除'):'');
        line.firstChild.textContent=name;
        line.firstChild.setAttribute('aria-pressed',String(chosen.has(id)));
        list.append(line);
      });
      list.scrollTop=scroll;
      page.box.querySelector('small').textContent=multiple?'已选 '+chosen.size+' 项 · 当前 '+visible.length+' 项':
        visible.length?'':manage && !items.length?'尚未导入字体，可在正文阅读中选择本机文件。':'没有匹配项';
    }
    input.addEventListener('input',e=>{if (!e.isComposing) filter();});
    filter();
    list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'center'});
  }
  function pick(k) {
    if (k==='scope') {
      const select=main.querySelector('[data-scope]');
      picker('设置范围',[...select.options].map(o=>[o.value,o.textContent]),[select.value],value=>{
        select.value=value; select.dispatchEvent(new Event('change',{bubbles:true}));
      });
    } else if (k==='fonts') {
      const page=push('已导入字体','<p>读取本机字体列表…</p>');
      fontList().then(rows=>{
        if (active()!==page) return;
        pop();
        picker('已导入字体',rows.map(r=>[r.id,r.label]),[prefs.value.fontId],id=>save({font:'upload',fontId:id}),{manage:true});
      }).catch(()=>{page.box.querySelector('p').textContent='本机字体库不可用。';});
    } else if (k==='samples') {
      picker('批量查看样本',Object.entries(samples).filter(([id])=>id!=='scope').map(([id,s])=>[id,s.title]),[],
        ids=>push('已选样本 · '+ids.length,ids.map(id=>textButton(id,samples[id].title)).join(''),preview,'shortcuts'),{multiple:true});
    } else picker('选择操作或提示方式',choicesFor(k),[prefs.value[k]],value=>save({[k]:value}));
  }
  function showHelp(k) { push(help[k][0],'<p>'+help[k][1]+'</p>'); }
  function tasks() {
    const n=chat.notice, guard=n?.kind==='guard', run=n?.kind==='run';
    const title=guard?'前情核对 · 模拟拦截':run?'资料整理 · 模拟进度 40%':'任务与待办';
    push(title,'<p>'+(guard?'示例前情缺少 #2831–2833。可核对来源，本次没有实际拦截生成。':
      run?'阶段 2 / 5 · 资料核对。未调用模型，不计真实耗时。':'转交待核对 · M-7 录音机。当前只显示试装样本。')+'</p>'+
      tools(['review',guard?'核对前情':'查看转交'],...(guard?[['done','结束演示']]:run?[['stop','停止演示']]:[['start','试用任务']]))+
      [...drafts.keys()].map(id=>textButton('draft:'+id,'继续草稿 · '+samples[id].title)).join(''),a=>{
        if (a.startsWith('draft:')) return edit(a.slice(6));
        if (a==='review') return preview(guard?'injection':'m7');
        if (a==='start') {
          if (refresh('run')) exit();
          else active().box.querySelector('p').textContent='手动任务提示已关闭或仅显示异常。请在聊天设置中调整。';
          return;
        }
        chat.show(null); pop();
      },'shortcuts');
  }
  function quick() {
    push('快捷操作',shortcuts.map(([id,,name])=>textButton(id,name)).join('')+
      textButton('tasks','任务与待办')+textButton('chat','聊天设置')+textButton('samples','批量查阅样本')+
      textButton('open','打开插件'),id=>{
        if (id==='samples') pick(id);
        else start(id);
      },'shortcuts');
  }
  function start(action) {
    if (action==='open'||action==='chat') full(action);
    else if (action==='quick') quick();
    else if (action==='tasks') tasks();
    else preview(action);
  }
  return {
    showHelp,pick,preview,edit,tasks,quick,back,
    get busy(){return busy;},
    get dirty(){return drafts.size>0 || pages.some(p=>p.editor?.dirty);},
    begin(action) { transient=true; start(action); },
    suspend() {
      const page=pages.find(p=>p.editor);
      if (page) { page.editor.capture(); resume=page.editor.id; }
      if (pages.length || !host.hidden) clear();
      composing=false;
    },
    resume() {
      if (!resume) return;
      const id=resume; resume=null;
      edit(id);
    }
  };
}
