import {kinds,filterItems,changeSelection,createArchive,singlePreview,estimateSize} from './download-archive.js?v=4';

const root=document.querySelector('[data-downloads]');
const find=attr=>root.querySelector('[data-'+attr+']');
const items=JSON.parse(find('download-catalog').textContent);
const form=find('download-form');
const {kind,group,query,visible,comments}=form.elements;
const pageSize=8;
const selected=new Set();
const params=new URLSearchParams(location.search);
const preview=singlePreview(items,params.get('page'));
let single=!!preview;
let page=0,results=[],controller=null,savedURL='';
let retryRows=[],retryMode='selected';
const actions=find('selected');
const clear=find('clear');
const status=find('status');
const save=find('save');
const cancel=find('cancel');
const list=find('choices');
const review=find('review');
const reviewList=find('review-list');
const retryButton=find('retry');
const selectedItems=()=>items.filter(item=>selected.has(item.url));
for(const [id,label] of Object.entries(kinds)){
  const count=items.filter(item=>item.kind===id).length;
  if(count || id==='group-affairs')kind.add(new Option(`${label}（${count}）`,id));
}
if(preview){
  const {item,meta}=preview;
  kind.value=item.kind;
  selected.add(item.url);
  find('single-title').textContent=item.title;
  find('single-meta').textContent=meta;
}else if(Array.from(kind.options).some(opt=>opt.value===params.get('section')))kind.value=params.get('section');

function renderReview(rows){
  reviewList.replaceChildren();
  if(!review.open)return;
  rows.forEach((item,index)=>{
    const li=document.createElement('li');
    const title=document.createElement('span');
    title.textContent=kinds[item.kind]+' · '+item.title;
    const remove=document.createElement('button');
    remove.type='button';
    remove.textContent='移除';
    remove.setAttribute('aria-label','移除《'+item.title+'》');
    remove.addEventListener('click',()=>{
      selected.delete(item.url);
      render();
      const next=reviewList.children[index]||reviewList.lastElementChild;
      (next?.querySelector('button')||query).focus();
    });
    li.append(title,remove);
    reviewList.append(li);
  });
}
review.addEventListener('toggle',()=>renderReview(selectedItems()));
function updateCounts(){
  const n=results.filter(item=>selected.has(item.url)).length;
  visible.checked=!!n && n===results.length;
  visible.indeterminate=!!n && n!==results.length;
  visible.disabled=!results.length;
  clear.disabled=!selected.size;
  actions.disabled=!selected.size;
  const rows=selectedItems();
  find('selected-label').textContent=single?preview.label:`下载所选（${selected.size}）`;
  find('selected-size').textContent=estimateSize(rows);
  review.hidden=!rows.length;
  if(!rows.length)review.open=false;
  find('review-label').textContent=`核对已选的 ${rows.length} 项`;
  renderReview(rows);
  find('count').textContent=`（${results.length} 项）`;
}
function render(){
  list.replaceChildren();
  const total=Math.ceil(results.length/pageSize);
  page=Math.max(0,Math.min(page,total-1));
  if(!total){
    const li=document.createElement('li');
    li.className='download-empty';
    li.textContent=kind.value==='group-affairs' && !query.value?'暂无公开的组内讨论存档。':'没有匹配的内容。';
    list.append(li);
  }
  for(const item of results.slice(page*pageSize,(page+1)*pageSize)){
    const li=document.createElement('li');
    const label=document.createElement('label');
    const box=document.createElement('input');
    box.type='checkbox';
    box.checked=selected.has(item.url);
    box.addEventListener('change',()=>{
      changeSelection(selected,[item],box.checked);
      updateCounts();
    });
    const text=document.createElement('span');
    text.textContent=item.title;
    const meta=document.createElement('small');
    meta.textContent=[item.groups.join('、'),item.date].filter(Boolean).join('　');
    label.append(box,text,meta);
    li.append(label);
    list.append(li);
  }
  find('pager').hidden=total<=1;
  find('position').textContent=`${page+1} / ${total}`;
  find('prev').disabled=page===0;
  find('next').disabled=page+1>=total;
  updateCounts();
}
function filter(first){
  results=filterItems(items,kind.value,group.value,query.value);
  page=first ? Math.floor(results.indexOf(first)/pageSize) : 0;
  render();
}
function changeKind(first){
  const rows=items.filter(item=>item.kind===kind.value);
  query.value='';
  group.replaceChildren(new Option('全部分区',''));
  const names=[...new Set(rows.flatMap(item=>item.groups))];
  names.sort((a,b)=>a.localeCompare(b,'zh-CN'));
  for(const name of names){
    const count=rows.filter(item=>item.groups.includes(name)).length;
    group.add(new Option(`${name}（${count}）`,name));
  }
  if(names.length && rows.some(item=>!item.groups.length))group.add(new Option('未分区','-'));
  group.disabled=group.options.length===1;
  filter(first);
}
function setScope(){
  root.classList.toggle('is-single',single);
  find('title').textContent=single?'下载'+kinds[preview.item.kind]:'文库下载';
  find('lead').hidden=single;
  find('chooser').hidden=single;
  find('all').hidden=single;
  find('single').hidden=!single;
  find('expand').hidden=!single;
  find('unzip').hidden=!single;
  if(single)updateCounts();
  else changeKind(preview?.item);
}
find('expand').addEventListener('click',()=>{
  single=false;
  setScope();
  kind.focus();
});
comments.addEventListener('change',()=>{find('estimate-note').hidden=!comments.checked;});
kind.addEventListener('change',()=>changeKind());
group.addEventListener('change',()=>filter());
query.addEventListener('input',()=>filter());
query.addEventListener('keydown',event=>{if(event.key==='Enter')event.preventDefault();});
visible.addEventListener('change',()=>{changeSelection(selected,results,visible.checked);render();});
clear.addEventListener('click',()=>{selected.clear();render();});
for(const [name,step] of [['prev',-1],['next',1]])find(name).addEventListener('click',()=>{
  page+=step;
  render();
  if(list.getBoundingClientRect().top<60)list.scrollIntoView({block:'start'});
});
function release(){
  if(savedURL)URL.revokeObjectURL(savedURL);
  savedURL='';
  save.hidden=true;
  save.removeAttribute('href');
}
async function download(rows,mode='selected'){
  if(controller || !rows.length)return;
  controller=new AbortController();
  const fields=form.querySelector('fieldset');
  fields.disabled=true;
  fields.setAttribute('aria-busy','true');
  release();
  retryRows=[];
  retryMode=mode;
  retryButton.hidden=true;
  cancel.hidden=false;
  status.textContent='正在准备下载…';
  try {
    const {blob,count,incomplete,retry}=await createArchive(rows,{
      comments:comments.checked,signal:controller.signal,
      server:document.body.dataset.walineServerUrl,
      progress:(n,total)=>{status.textContent=`正在打包 ${n} / ${total} 项…`;},
    });
    controller.signal.throwIfAborted();
    savedURL=URL.createObjectURL(blob);
    save.href=savedURL;
    const label=mode==='retry'?'补充包':mode==='all'?'全部':count===1?'单篇':'选集';
    save.download='女议文库-'+label+'-'+new Date().toISOString().slice(0,10)+'.zip';
    save.hidden=false;
    save.click();
    retryRows=retry;
    retryMode='retry';
    const packed=mode==='retry'?`补充包已收录 ${count} 项。`:`已打包 ${count} 项。`;
    status.textContent=packed+(incomplete?
      `有 ${incomplete} 项未完整收录。请保留原包，可单独补下载。`:
      '解压后请打开「目录.html」。');
    if(!incomplete&&!single&&mode!=='retry'){selected.clear();render();}
  }catch(error){
    if(!controller.signal.aborted||mode==='retry')retryRows=rows;
    status.textContent=controller.signal.aborted ? '已取消打包，勾选已保留。' : '打包失败，请检查网络或分批下载。勾选已保留。';
  }finally{
    fields.disabled=false;
    fields.removeAttribute('aria-busy');
    cancel.hidden=true;
    retryButton.hidden=!retryRows.length;
    retryButton.textContent=`${retryMode==='retry'?'补下载未完整的':'重试'} ${retryRows.length} 项`;
    find('unzip').hidden=!single||!!savedURL;
    controller=null;
  }
}
cancel.addEventListener('click',()=>controller?.abort());
form.addEventListener('submit',event=>{event.preventDefault();download(selectedItems());});
find('all').addEventListener('click',()=>download(items,'all'));
retryButton.addEventListener('click',()=>download(retryRows,retryMode));
window.addEventListener('pagehide',()=>{controller?.abort();release();});
find('all-size').textContent=estimateSize(items);
comments.checked=false;
setScope();
form.hidden=false;
