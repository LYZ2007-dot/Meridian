'use strict';
// Some IMEs send a final input after compositionend. Commit that value once.
function bindSearch(input,update){
  let composing=false,last;
  input.addEventListener('compositionstart',()=>{composing=true;});
  input.addEventListener('compositionend',()=>{
    composing=false;
    update(last=input.value);
  });
  input.oninput=e=>{
    if(!composing&&!e.isComposing&&input.value!==last)update(input.value);
    last=undefined;
  };
}

// The owning view retains the page size across edits, not across searches.
function taskPages(){
  let limit=60;
  return function render(out,items,row,reset){
    if(reset)limit=60;
    out.innerHTML=items.slice(0,limit).map(row).join('');
    if(items.length<=limit)return;
    const more=document.createElement('button');
    more.dataset.taskMore='';
    more.className='more-old';
    const label=()=>more.textContent='显示更多（剩余 '+(items.length-limit)+' 条）';
    label();out.append(more);
    more.onclick=e=>{
      const start=limit;
      limit+=60;
      more.insertAdjacentHTML('beforebegin',items.slice(start,limit).map(row).join(''));
      if(!e.detail)out.children[start].querySelector('[data-edit]')?.focus();
      if(limit>=items.length)more.remove();
      else label();
    };
  };
}
