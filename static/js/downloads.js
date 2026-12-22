import {kinds,filterItems,changeSelection,createArchive} from './download-archive.js?v=3';

const root=document.querySelector('[data-downloads]');
const find=attr=>root.querySelector('[data-'+attr+']');
const items=JSON.parse(find('download-catalog').textContent);
const form=find('download-form');
const {kind,group,query,visible,comments}=form.elements;
const pageSize=8;
const selected=new Set();
const params=new URLSearchParams(location.search);
const preselect=items.find(item=>item.url===params.get('page'));
let page=0,results=[],controller=null,savedURL='';
const actions=find('selected');
const clear=find('clear');
const status=find('status');
const save=find('save');
const cancel=find('cancel');
const list=find('choices');
for(const [id,label] of Object.entries(kinds)){
  const count=items.filter(item=>item.kind===id).length;
  if(count || id==='group-affairs')kind.add(new Option(`${label}（${count}）`,id));
}
if(preselect){
  kind.value=preselect.kind;
  selected.add(preselect.url);
}else if(Array.from(kind.options).some(opt=>opt.value===params.get('section')))kind.value=params.get('section');

function updateCounts(){
  const n=results.filter(item=>selected.has(item.url)).length;
  visible.checked=!!n && n===results.length;
  visible.indeterminate=!!n && n!==results.length;
  visible.disabled=!results.length;
  clear.disabled=!selected.size;
  actions.disabled=!selected.size;
  actions.textContent=`下载所选（${selected.size}）`;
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
  query.value=first?.title || '';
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
async function download(rows,all=false){
  if(controller || !rows.length)return;
  controller=new AbortController();
  const fields=form.querySelector('fieldset');
  fields.disabled=true;
  fields.setAttribute('aria-busy','true');
  release();
  cancel.hidden=false;
  status.textContent='正在准备下载…';
  try {
    const {blob,count,incomplete}=await createArchive(rows,{
      comments:comments.checked,signal:controller.signal,
      server:document.body.dataset.walineServerUrl,
      progress:(n,total)=>{status.textContent=`正在打包 ${n} / ${total} 项…`;},
    });
    savedURL=URL.createObjectURL(blob);
    save.href=savedURL;
    save.download='女议文库-'+(all?'全部':count===1?'单篇':'选集')+'-'+new Date().toISOString().slice(0,10)+'.zip';
    save.hidden=false;
    save.click();
    status.textContent=incomplete ?
      `已打包 ${count} 项。有 ${incomplete} 项未能完整收录，详见目录。可保留勾选重试。` :
      `已打包 ${count} 项。解压后请打开「目录.html」。`;
    if(!incomplete){selected.clear();render();}
  }catch(error){
    status.textContent=controller.signal.aborted ? '已取消打包，勾选已保留。' : '打包失败，请检查网络或分批下载。勾选已保留。';
  }finally{
    fields.disabled=false;
    fields.removeAttribute('aria-busy');
    cancel.hidden=true;
    controller=null;
  }
}
cancel.addEventListener('click',()=>controller?.abort());
form.addEventListener('submit',event=>{event.preventDefault();download(items.filter(item=>selected.has(item.url)));});
find('all').addEventListener('click',()=>download(items,true));
window.addEventListener('pagehide',event=>{if(!event.persisted){controller?.abort();release();}});
changeKind(preselect);
form.hidden=false;
