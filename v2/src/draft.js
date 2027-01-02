// Store segments in memory. Only the visible one is assigned to a native textarea.
// Keep line endings, surrogate pairs and the current selection intact.
export function splitDraft(text,start=0,end=start) {
  const chunks=[];
  let offset=0, index=0, base=0;
  while (offset<text.length) {
    let stop=Math.min(text.length,offset+3600);
    if (stop<text.length) {
      const line=text.slice(offset+2400,stop).lastIndexOf('\n');
      if (line>=0) stop=offset+2400+line+1;
      if (/[\uD800-\uDBFF]/.test(text[stop-1])) stop--;
      if (stop>start && stop<end) stop=end;
    }
    if (offset<=start) {index=chunks.length; base=offset;}
    chunks.push(text.slice(offset,stop));
    offset=stop;
  }
  return {chunks:chunks.length?chunks:[''],index,start:start-base,end:end-base};
}

export function draftWindow(input,bar,old,source,fit) {
  const limit=16000;
  let chunks=old?.chunks?.slice() || [source], index=old?.index||0, whole=old?.whole||false;
  const prev=bar.querySelector('[data-layer=prev]'), next=bar.querySelector('[data-layer=next]');
  const toggle=bar.querySelector('[data-layer=whole]');
  function show(start=0,end=start,direction) {
    input.value=chunks[index];
    bar.hidden=chunks.length===1 && !whole;
    prev.hidden=next.hidden=whole;
    prev.disabled=!index;
    next.disabled=index+1===chunks.length;
    toggle.textContent=whole?'分段':'整篇';
    bar.querySelector('span').textContent=whole?'整篇编辑':'第 '+(index+1)+' / '+chunks.length+' 段';
    input.setSelectionRange(start,end,direction);
    if (!start) input.scrollTop=0;
    fit();
  }
  function segment() {
    const parts=splitDraft(input.value,input.selectionStart,input.selectionEnd);
    const direction=input.selectionDirection;
    chunks=chunks.slice(0,index).concat(parts.chunks,chunks.slice(index+1));
    index+=parts.index;
    whole=false;
    show(parts.start,parts.end,direction);
  }
  function update(e) {
    if (e.isComposing) return;
    if (!whole && input.textLength>limit) segment();
    else fit();
  }
  input.addEventListener('input',update);
  input.addEventListener('compositionend',update);
  show(old?.start,old?.end,old?.direction);
  function change(action) {
    chunks[index]=input.value;
    if (action==='whole') {
      if (whole) segment();
      else {
        const offset=chunks.slice(0,index).reduce((length,s)=>length+s.length,0);
        const start=input.selectionStart+offset,end=input.selectionEnd+offset;
        chunks=[chunks.join('')]; index=0; whole=true;
        show(start,end,input.selectionDirection);
      }
    } else {
      index+=action==='prev'?-1:1;
      show();
    }
    input.focus({preventScroll:true});
  }
  return {
    change,
    get dirty(){return chunks.length>1 || input.value!==source;},
    snapshot(){
      chunks[index]=input.value;
      return {chunks:chunks.slice(),index,whole};
    }
  };
}
