import {updatePublicState,safeNoticeURL,sessionWanted,wantSession,canReuseBaseline} from './notification-state.js?v=2';
const dialog=document.querySelector('[data-notice-dialog]');
if(dialog){
 const guide=dialog.querySelector("[data-guide-open]");
 const list=dialog.querySelector('[data-notice-list]'),status=dialog.querySelector('[data-notice-status]'),unread=dialog.querySelector('[data-notice-unread]'),all=dialog.querySelector('[data-notice-read-all]'),more=dialog.querySelector('[data-notice-more]');
 const helpNotes=dialog.querySelectorAll('[data-notice-help]');
 const publicKey='archive-notice-updates:v1';
 const read=key=>{try{return JSON.parse(localStorage.getItem(key)||'null');}catch{return null;}};
 const write=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value));}catch{}};
 let updates=read(publicKey),personal={items:[],unread:0,through:0,nextCursor:null},tab='personal',error='',scope='',busy=false,lastCheck=0,nextCursor=null,expandedId=null,personalReady=false;
 const marking=new Set();
 // The inbox is read when the page opens, when the visitor comes back to the
 // tab and when she opens the bell. A tab left open asks again every five
 // minutes, not every minute: each read is a server function and a storage read.
 const CHECK_EVERY=300000;
 if(updates&&(!Array.isArray(updates.items)||!Array.isArray(updates.known)))updates=null;
 let catalogChecked=canReuseBaseline(updates,dialog.dataset.catalogVersion);
 const enabled=document.body.dataset.notificationBridge==='true';
 const visibleUpdates=()=>catalogChecked ? updates?.items||[] : [];
 const publicUnread=()=>visibleUpdates().filter(x=>!x.read).length;
 function badges(){const total=publicUnread()+(enabled?personal.unread:0);for(const badge of document.querySelectorAll('[data-notice-badge]')){badge.hidden=!total;badge.textContent=total>99?'99+':String(total);badge.parentElement.setAttribute('aria-label',total?`通知，${total} 条未读`:'打开通知');}}
 async function api(query='',options={}){const r=await fetch('/api/notifications'+query,{...options,credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});const data=await r.json();if(!r.ok)throw Error(data.error||'通知暂时无法读取。');return data;}
 function rows(){return tab==='updates'?visibleUpdates():personal.items;}
 async function mark(id){if(marking.has(id))return;if(tab==='updates'){updates.items=updates.items.map(x=>x.id===id?{...x,read:true}:x);write(publicKey,updates);render();return;}marking.add(id);try{await api('',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({id})});const wasUnread=personal.items.some(x=>x.id===id&&!x.read);personal.items=personal.items.map(x=>x.id===id?{...x,read:true}:x);if(wasUnread)personal.unread=Math.max(0,personal.unread-1);if(scope)write('archive-notice-inbox:v2:'+scope,personal);render();}catch(e){status.textContent=e.message;}finally{marking.delete(id);}}
 // Keep the same visible notification under the reader when new rows arrive.
 function rememberList(){
  if(!dialog.open||list.dataset.tab!==tab)return;
  const top=dialog.getBoundingClientRect().top;
  const anchor=dialog.scrollTop>0 && Array.from(list.children).find(li=>li.getBoundingClientRect().bottom>top);
  const active=list.contains(document.activeElement)?document.activeElement:null;
  return {id:anchor?.dataset?.id,y:anchor?anchor.getBoundingClientRect().top:0,
   focusId:active?.closest('li')?.dataset.id,tag:active?.localName};
 }
 function render(){
  const saved=rememberList();
  list.dataset.tab=tab;
  for(const note of helpNotes)note.hidden=note.dataset.noticeHelp!==tab;
  badges();const items=rows();list.replaceChildren();const count=tab==='updates'?publicUnread():personal.unread;unread.textContent=tab==='personal'?(!enabled?'互动通知尚未启用':!personalReady?'正在更新通知':`${count} 条未读`):`${count} 条未读`;all.disabled=!count||busy||(tab==='personal'&&!personalReady);more.hidden=tab!=='personal'||!nextCursor;
  status.textContent=tab==='personal'&&!enabled?'互动通知暂未启用。你可以在“文库更新”中查看新内容提醒。':error||(tab==='personal'&&!personalReady?'正在读取互动通知…':items.length?'':tab==='updates'?(catalogChecked?'从首次访问起提醒新收录。暂时没有新内容，往期内容可在各栏目查看。':'正在读取文库更新…'):'暂时没有通知。');
  for(const item of items){const li=document.createElement('li');li.dataset.id=item.id;li.classList.toggle('is-unread',!item.read);const button=document.createElement('button');button.type='button';button.className='archive-notice-item';button.setAttribute('aria-expanded',String(expandedId===tab+':'+item.id));const title=document.createElement('strong');title.textContent=item.title;const time=document.createElement('time');time.textContent=new Date(item.time).toLocaleString('zh-CN');const message=document.createElement('span');message.className='archive-notice-message';message.textContent=item.message;button.append(title,time,message);li.append(button);const href=safeNoticeURL(item.href);if(href){const link=document.createElement('a');link.className='archive-notice-source';link.href=href;link.textContent='查看内容 →';link.hidden=expandedId!==tab+':'+item.id;link.addEventListener('click',event=>{
    dialog.close();
    if(link.hash.startsWith('#report-') && link.href===location.href){
     event.preventDefault();
     window.dispatchEvent(new Event('archive-report-jump'));
    }
   });li.append(link);button.addEventListener('click',()=>{const open=button.getAttribute('aria-expanded')!=='true';expandedId=open?tab+':'+item.id:null;button.setAttribute('aria-expanded',String(open));link.hidden=!open;if(!item.read)mark(item.id);});}list.append(li);}
  if(saved){
   const find=id=>id && Array.from(list.children).find(li=>li.dataset.id===id);
   find(saved.focusId)?.querySelector(saved.tag)?.focus({preventScroll:true});
   const anchor=find(saved.id);
   if(anchor)dialog.scrollTop+=anchor.getBoundingClientRect().top-saved.y;
  }
 }
 let historyOpen=false;
 async function readInbox(before=null){
  const oldest=historyOpen && personal.items.at(-1)?.id;
  const query=before?'?before='+before:oldest?'?since='+oldest:'';
  const data=await api(query);
  if(before){
   const known=new Set(personal.items.map(item=>item.id));
   data.items=[...personal.items,...data.items.filter(item=>!known.has(item.id))];
   // Older pages do not show arrivals since the last refresh. Keep them unread.
   data.through=personal.through;
   historyOpen=true;
  }
  personal=data;
  nextCursor=data.nextCursor;
  personalReady=true;
  if(scope)write('archive-notice-inbox:v2:'+scope,personal);
 }
 async function refresh(force=false,before=null){
  if(busy||document.visibilityState==='hidden'||(!force&&Date.now()-lastCheck<CHECK_EVERY))return;busy=true;lastCheck=Date.now();
  try{
   let catalogError='';
   if(!before&&(!catalogChecked||!updates||Date.now()-updates.checked>=600000)){
    try{
     const r=await fetch('/notifications.json',{cache:'no-cache',signal:AbortSignal.timeout(15000)});
     if(!r.ok)throw Error();
     const feed=await r.json();
     if(!Array.isArray(feed.items)||feed.count!==feed.items.length)throw Error();
     const next=updatePublicState(updates,feed.items);
     if(!next||next===updates)throw Error();
     updates={...next,version:feed.version};catalogChecked=true;write(publicKey,updates);
    }catch{catalogError='文库更新暂时无法读取。';}
   }
   if(enabled&&sessionWanted(localStorage)){
    if(!scope){
     const session=await api('?operation=session');
     scope=session.scope;
     const saved=scope && read('archive-notice-inbox:v2:'+scope);
     if(Array.isArray(saved?.items)){personal=saved;personalReady=true;render();}
    }
    await readInbox(before);
   }
   error=catalogError;
  }catch(e){error=e.message;}finally{busy=false;render();}
 }
 for(const trigger of document.querySelectorAll('[data-notice-open]'))trigger.addEventListener('click',()=>{dialog.showModal();const first=enabled&&!sessionWanted(localStorage);if(first)wantSession(localStorage);render();refresh(first||(enabled&&!personalReady)||Date.now()-lastCheck>30000);});
 dialog.querySelector('[data-notice-close]').addEventListener('click',()=>dialog.close());dialog.addEventListener('click',e=>{if(e.target===dialog){const rect=dialog.getBoundingClientRect();if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)dialog.close();}});
 for(const button of dialog.querySelectorAll('[data-notice-tab]'))button.addEventListener('click',()=>{tab=button.dataset.noticeTab;if(guide)guide.hidden=tab!=="updates";for(const other of dialog.querySelectorAll('[data-notice-tab]'))other.setAttribute('aria-selected',String(other===button));dialog.querySelector('[role=tabpanel]').setAttribute('aria-labelledby',button.id);render();});
 all.addEventListener('click',async()=>{if(tab==='updates'){updates.items=updates.items.map(x=>({...x,read:true}));write(publicKey,updates);render();return;}if(busy)return;busy=true;const through=personal.through;try{await api('',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({through})});personal.items=personal.items.map(x=>x.id<=through?{...x,read:true}:x);await readInbox();}catch(e){error=e.message;}finally{busy=false;render();}});
 more.addEventListener('click',()=>refresh(true,nextCursor));
 const visible=()=>{if(document.visibilityState==='visible')refresh();};document.addEventListener('visibilitychange',visible);window.addEventListener('focus',visible);window.addEventListener('storage',event=>{if(event.key===publicKey){
   const next=read(publicKey);
   // Ignore a stale page writing the old edition back to shared storage.
   if(next?.version && updates?.version && next.version!==updates.version){
     if(next.checked>updates.checked)refresh(true);
     return;
   }
   updates=next;render();
 }});setInterval(visible,CHECK_EVERY);render();refresh();
}
