import {sessionWanted} from './notification-state.js?v=2';
import {mountCorrectionSelection,packReport,reportLink,unpackReport} from './correction-anchor.js?v=4';
import {groupReports, reportFloors} from './report-threads.js?v=3';
import {loadTurnstile as captchaReady} from './turnstile-loader.js';
import {submitComment} from './notification-transport.js?v=guest-2';
import {readComments} from './comment-read.js?v=guest-2';
export const REPORT_CACHE_TTL = 5 * 60 * 1000;
const cacheKey = server => `archive-reports:v4:${server}`;
export function readReportCache(storage, key, catalog, now = Date.now()) {
  try {
    const raw = storage.getItem(key);
    if (!raw || raw.length > 2000000) return null;
    const data = JSON.parse(raw);
    if (data.version !== 1 || data.catalog !== JSON.stringify(catalog) || !Number.isFinite(data.time) || data.time > now || now - data.time > 86400000 || !Array.isArray(data.records) || !Array.isArray(data.sources)) return null;
    const paths = new Set(catalog.map(x => x.path));
    if (!data.records.every(x => paths.has(x.path) && x.comment && typeof x.comment === 'object') || !data.sources.every(x => paths.has(x.path) && Number.isInteger(x.page) && x.page >= 1 && Number.isInteger(x.total) && x.total >= 0)) return null;
    return {...data, fresh: now - data.time < REPORT_CACHE_TTL};
  } catch { return null; }
}
export const reportPath = page => '/feedback/' + (page || '').replace(/^\/+/, '');
async function request(server, query, options = {}) {
  const transport=options.method==='POST'?submitComment:readComments;
  const response = await transport(server.replace(/\/$/, '') + '/api/comment' + query, {...options, signal: AbortSignal.timeout(20000)});
  const data = await response.json();
  if (!response.ok || data.errno) throw new Error(data.errmsg || `请求失败（${response.status}）`);
  return data.data;
}
function mountEditor(root, { onSubmitted, edit } = {}) {
  const form=root.querySelector('form'), detail=form.elements.detail, status=root.querySelector('[data-report-status]'), button=form.querySelector('button[type=submit]');
  let token='', widget, initialized=false, sending=false, disposed=false;
  const replyId=root.dataset.replyId;
  const page=()=>root.dataset.page;
  const quoteBox=root.querySelector('[data-report-quote]');
  let quote=edit?.quote || null;
  const setQuote=value=>{
    quote=value;
    quoteBox.hidden=!value;
    quoteBox.querySelector('q').textContent=value?.text || '';
  };
  quoteBox.querySelector('button').addEventListener('click',()=>{setQuote(null);save();});
  if(edit){
    form.elements.nick.closest('label').hidden=true;
    button.textContent='保存修改';
    quoteBox.querySelector('button').hidden=true;
    setQuote(quote);
  }
  const key=()=>`archive-report-draft:${edit ? JSON.stringify(['edit',page(),edit.id]) : replyId ? JSON.stringify([page(), replyId]) : page() || 'website'}`;
  const save=()=>{try{sessionStorage.setItem(key(),packReport(detail.value,quote));}catch{}};
  const load=()=>{
    detail.value=edit?.text??'';
    try{
      const saved=sessionStorage.getItem(key());
      if(saved===null)return;
      const draft=unpackReport(saved);
      detail.value=draft.text;
      if(!edit)setQuote(draft.quote);
    }catch{}
  };
  load(); detail.addEventListener('input',save);
  root.addEventListener('feedback-page-change',()=>{setQuote(null);load();});
  const verification=root.querySelector('[data-report-verification]');
  const retry=root.querySelector('[data-report-retry]');
  const captchaHost=root.querySelector('[data-report-captcha]');
  let generation=0;
  function verificationState(message,canRetry=false){
    token='';
    button.disabled=true;
    verification.textContent=message;
    verification.hidden=!message;
    retry.hidden=!canRetry;
  }
  async function start(){
    if(initialized||disposed||sending)return;
    initialized=true;
    if(!root.dataset.key){verificationState('申报验证尚未配置，请联系网站维护者。');return;}
    const attempt=++generation;
    const current=()=>!disposed && attempt===generation && !sending;
    const failed=message=>{
      if(!current())return;
      generation++;
      verificationState(message,true);
    };
    verificationState('正在加载提交验证…');
    try{
      const api=await captchaReady();
      if(!current())return;
      if(widget!=null){api.remove(widget);widget=undefined;}
      captchaHost.replaceChildren();
      widget=api.render(captchaHost,{
        sitekey:root.dataset.key,
        callback:value=>{
          if(!current())return;
          token=value;button.disabled=false;verification.hidden=true;retry.hidden=true;
        },
        retry:'never',
        'expired-callback':()=>failed('验证已过期，请重新验证。'),
        'timeout-callback':()=>failed('验证超时，请重新验证。'),
        'error-callback':code=>{
          const ref=/^[0-9]{6}$/.test(String(code))?'（'+code+'）':'';
          failed(location.hostname==='127.0.0.1'||location.hostname==='localhost'
            ?'本地预览未通过验证。请确认预览域名已获授权。'
            :'提交验证失败'+ref+'，请重新验证。');
          return true;
        },
      });
    }catch{failed('验证服务暂时无法加载，请检查网络后重新验证。');}
  }
  retry.addEventListener('click',()=>{
    if(retry.hidden||disposed||sending)return;
    initialized=false;
    start();
  });
  const fold=root.closest('details');if(fold){fold.addEventListener('toggle',()=>{if(fold.open)start();});if(fold.open)start();}else start();
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(sending)return;
    const text=detail.value.trim();if(!text){detail.focus();return;}
    if(!token){start();return;}
    const snapshot=detail.value, submittedQuote=quote, submittedPage=page();
    sending=true;button.disabled=true;status.textContent='正在提交…';
    try{
      const comment=packReport(text,submittedQuote);
      if(edit){
        await updateReport({url:reportPath(submittedPage), id:edit.id, comment, turnstile:token});
      }else{
        await request(root.dataset.server,'?lang=zh-CN',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({nick:form.elements.nick.value.trim()||'匿名',comment,url:reportPath(submittedPage),ua:navigator.userAgent,turnstile:token,...(replyId?{pid:replyId,rid:root.dataset.rootId||replyId}:{})})});
      }
      if(detail.value===snapshot && quote===submittedQuote && page()===submittedPage){
        detail.value='';
        if(!edit)setQuote(null);
        try{sessionStorage.removeItem(key());}catch{}
      }
      try{localStorage.removeItem(cacheKey(root.dataset.server));}catch{}
      status.textContent=edit?'修改已保存。':'申报已提交；如开启审核，将在审核后公开显示。';
      if(onSubmitted)onSubmitted();
      document.dispatchEvent(new Event('feedback-submitted'));
    }catch(error){status.textContent=`提交未确认：${error.name==='TimeoutError'?'网络超时':error.message}。文字已保留，请先查看主页是否收到，再决定是否重试。`;}
    finally{
      sending=false;token='';button.disabled=true;
      if(!disposed && widget!=null){
        try{window.turnstile.reset(widget);}
        catch{generation++;verificationState('请重新验证。',true);}
      }
    }
  });
  return {
    isSending:()=>sending,
    setQuote(value){setQuote(value);save();},
    dispose(){
      disposed=true;
      if(widget!=null)window.turnstile?.remove(widget);
    },
  };
}
async function reportOperation(operation, method, data) {
  const response=await fetch('/api/community?operation='+operation,{
    method, credentials:'same-origin',
    headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),
    signal:AbortSignal.timeout(20000),
  });
  const result=await response.json();
  if(!response.ok || result.errno)throw new Error(result.errmsg || '申报操作暂时不可用。');
  return result.data;
}
const updateReport=data=>reportOperation('report-edit','PATCH',data);

const reportNumber=value=>typeof value==='string' && /^\d+$/.test(value) ? Number(value) : value;

export function reportCounts(data,size){
  const counts=(Array.isArray(data)?data:[data]).map(reportNumber);
  if(counts.length!==size || counts.some(n=>!Number.isSafeInteger(n)||n<0)){
    throw Error('Incomplete report counts');
  }
  return counts;
}

export async function loadReportPage(source, requestPage) {
  const query='?path='+encodeURIComponent(reportPath(source.path))+
    '&pageSize=10&page='+source.page+'&sortBy=insertedAt_desc&lang=zh-CN';
  const data=await requestPage(query);
  if(!Array.isArray(data?.data))throw Error('Incomplete report page');
  const entries=data.data.map(comment=>({comment,path:source.path}));
  const total=reportNumber(data.totalPages);
  source.total=entries.length && Number.isSafeInteger(total) && total>=source.page ? total : source.page;
  source.page++;
  return entries;
}

async function mountHome(root){
  const catalog=JSON.parse(root.querySelector('[data-report-catalog]').textContent), list=root.querySelector('[data-report-list]'), status=root.querySelector('[data-report-list-status]'), more=root.querySelector('[data-report-more]');
  let sources=[], records=[], loading=false, pendingRefresh=false, sequence=0, expanded=false;
  const key=cacheKey(root.dataset.server);
  const editorTemplate=root.querySelector('[data-feedback-editor]')?.cloneNode(true);
  let activeReply=null;
  let redrawPending=false;
  const closeReply=(restoreFocus=false)=>{
    if(!activeReply)return;
    const {host,button,controller}=activeReply;
    activeReply=null;
    controller.dispose();
    host.remove();
    button.setAttribute('aria-expanded','false');
    if(redrawPending)draw();
    if(restoreFocus){
      const replacement=Array.from(list.querySelectorAll('[data-report-reply]'))
        .find(candidate=>candidate.dataset.reportReply===button.dataset.reportReply && candidate.textContent===button.textContent);
      (button.isConnected?button:replacement)?.focus({preventScroll:true});
    }
  };
  function openReply(item,button,source,node,edit=null){
    if(activeReply?.controller.isSending())return;
    if(activeReply?.button===button){closeReply(true);return;}
    // Keep this card attached while switching between reply boxes.
    const pending=redrawPending;
    redrawPending=false;
    closeReply();
    redrawPending=pending;
    const host=document.createElement('div');
    host.className='report-item__editor';
    const editor=editorTemplate.cloneNode(true);
    editor.dataset.page=source.path;
    if(!edit)editor.dataset.replyId=node.id;
    editor.dataset.rootId=String(node.rootId||node.id);
    const cancel=document.createElement('button');
    cancel.type='button';
    cancel.className='report-item__reply-action';
    cancel.textContent=edit?'取消编辑':'取消回应';
    cancel.addEventListener('click',()=>{if(!activeReply?.controller.isSending())closeReply(true);});
    const targetLabel=document.createElement('p');
    targetLabel.className='report-item__editor-target';
    targetLabel.textContent=edit?'编辑申报':'回复 '+item.querySelector('.report-item__reply-context > span').textContent;
    host.append(targetLabel,editor,cancel);
    item.querySelector(':scope > .report-item__meta').after(host);
    const controller=mountEditor(editor,{edit,onSubmitted:()=>{
      closeReply(true);
      status.textContent=edit?'修改已保存。':'回应已提交；如开启审核，将在审核后公开显示。';
    }});
    activeReply={host,button,controller};
    button.setAttribute('aria-expanded','true');
    editor.querySelector('textarea').focus({preventScroll:true});
  }
  let storage;try{storage=localStorage;}catch{storage={getItem:()=>null};}
  const cached=readReportCache(storage,key,catalog);
  const expand=document.createElement('button');expand.type='button';expand.className='report-list__expand';expand.hidden=true;expand.setAttribute('aria-expanded','false');list.after(expand);
  function updateVisibility(){
    Array.from(list.children).forEach((item,index)=>{item.hidden=!expanded&&index>=3;});
    const pending=sources.some(x=>x.page<=x.total);
    expand.hidden=list.children.length<=3&&!pending;
    expand.textContent=expanded?'收起申报':'展开全部申报';expand.setAttribute('aria-expanded',String(expanded));
    more.hidden=!expanded||!pending;
    editCandidates.forEach(({button})=>{button.hidden=ownership.get(button.dataset.reportReply)!==true;});
    showOwnedEdits();
  }
  expand.addEventListener('click',()=>{expanded=!expanded;updateVisibility();});
  const lookup=new Map(catalog.map(source=>[source.path,source]));
  function renderItem(node,source,target=list,isReply=false,floors=reportFloors(node)){
    const {comment}=node;
    const item=document.createElement('article');item.className='report-item'+(isReply?' report-item--reply':'');item.dataset.time=String(new Date(comment.time).getTime());
    const floor=floors.get(node);
    item.id=`report-${encodeURIComponent(JSON.stringify([node.path,node.id]))}`;
    const author=value=>value?.nick||'匿名用户';
    const read=value=>unpackReport(typeof value?.orig==='string'
      ? value.orig
      : new DOMParser().parseFromString(value?.comment||'','text/html').body.textContent);
    const {text:body,quote}=read(comment);
    if(!isReply){
      const heading=document.createElement('a');heading.textContent=source.title;heading.href=source.path||'/#feedback';item.append(heading);
    }
    const context=document.createElement('div');context.className='report-item__reply-context';
    const label=document.createElement('span');
    const floorName=floor===0?'主楼':floor!=null?`${floor} 楼`:'回应';
    label.textContent=`${floorName} · ${author(comment)}`;context.append(label);
    if(node.parentId||node.rootId){
      const parentFloor=floors.get(node.parent);
      if(parentFloor!=null){
        const targetLink=document.createElement('a');
        targetLink.href=`#report-${encodeURIComponent(JSON.stringify([node.parent.path,node.parent.id]))}`;
        targetLink.textContent=parentFloor===0?'查看主楼':`查看第 ${parentFloor} 楼`;
        context.append(targetLink);
      }else{
        const missing=document.createElement('small');missing.textContent='回复对象暂不可见';context.append(missing);
      }
    }
    item.append(context);
    if(!isReply&&quote){
      const original=document.createElement('a');
      original.className='report-item__location';
      original.href=reportLink(source.path,quote);
      original.title='定位原文';
      const excerpt=document.createElement('q');
      excerpt.textContent=quote.text;
      original.append(excerpt);
      const location=document.createElement('p');
      location.className='report-item__selection';
      location.append(original);
      item.append(location);
    }
    if(isReply&&node.parent){
      const excerpt=document.createElement('blockquote');excerpt.className='report-item__quote';
      const original=read(node.parent.comment).text.replace(/\s+/gu,' ').trim();
      excerpt.textContent=original.length>36?original.slice(0,36)+'…':original;
      if(original)item.append(excerpt);
    }
    const text=document.createElement('p');text.className='report-item__text';text.id=`report-text-${++sequence}`;
    text.textContent=body;item.append(text);
    text.classList.add('is-expanded');
    const footer=document.createElement('div');
    footer.className='report-item__meta';
    item.append(footer);
    const meta=document.createElement('small');
    meta.textContent=new Date(comment.time).toLocaleDateString('zh-CN');
    footer.append(meta);
    if(editorTemplate&&comment.objectId){
      const reply=document.createElement('button');
      reply.type='button';
      reply.className='report-item__reply-action';
      reply.textContent='写回应';
      reply.dataset.reportReply=JSON.stringify([source.path,node.id]);
      reply.setAttribute('aria-expanded','false');
      reply.addEventListener('click',()=>openReply(item,reply,source,node));
      footer.append(reply);
      if(!isReply && document.body.dataset.notificationBridge==='true'){
        const editButton=document.createElement('button');
        editButton.type='button';
        editButton.className='report-item__reply-action';
        editButton.textContent='编辑';
        editButton.hidden=true;
        editButton.dataset.reportReply=reply.dataset.reportReply;
        editButton.setAttribute('aria-expanded','false');
        editButton.addEventListener('click',()=>openReply(item,editButton,source,node,{text:body,quote,id:node.id}));
        footer.append(editButton);
        editCandidates.push({button:editButton,id:node.id,path:reportPath(source.path)});
      }
    }
    target.append(item);
    if(node.replies.length){const replies=document.createElement('section');replies.className='report-replies';replies.setAttribute('aria-label','申报回应');item.append(replies);for(const child of node.replies)renderItem(child,source,replies,true,floors);}
  }
  let editCandidates=[];
  const ownership=new Map();
  let checkingOwnership=false,ownershipQueued=false;
  async function showOwnedEdits(){
    if(!sessionWanted(storage))return;
    if(checkingOwnership){ownershipQueued=true;return;}
    const pending=editCandidates.filter(entry=>!entry.button.parentElement.closest('[hidden]')&&!ownership.has(entry.button.dataset.reportReply));
    if(!pending.length)return;
    checkingOwnership=true;
    try{
      for(let offset=0;offset<pending.length;offset+=24){
        const batch=pending.slice(offset,offset+24);
        const owned=await reportOperation('report-ownership','POST',batch.map(({id,path})=>({id,path})));
        if(!Array.isArray(owned)||owned.length!==batch.length)throw Error('Incomplete ownership response');
        batch.forEach(({button},index)=>ownership.set(button.dataset.reportReply,owned[index]===true));
      }
    }catch{ /* The report list remains readable without an editing session. */ }
    finally{
      checkingOwnership=false;
      editCandidates.forEach(({button})=>{button.hidden=ownership.get(button.dataset.reportReply)!==true;});
      // A refresh, expansion or page change may have revealed new buttons
      // while this batch was pending. Only check the newly visible ones.
      if(ownershipQueued){ownershipQueued=false;void showOwnedEdits();}
    }
  }
  function draw(){
    if(activeReply){redrawPending=true;return;}
    redrawPending=false;
    editCandidates=[];
    list.replaceChildren();
    groupReports(records).forEach(node=>renderItem(node,lookup.get(node.path)));
    updateVisibility();
    if(!records.length)status.textContent='暂时没有公开申报。';
    else if(status.textContent==='正在读取申报…')status.textContent='';
  }
  function saveCache(){
    try{localStorage.setItem(key,JSON.stringify({version:1,time:Date.now(),catalog:JSON.stringify(catalog),sources,records}));}catch{}
  }
  if(cached){sources=cached.sources.map(x=>({...lookup.get(x.path),page:x.page,total:x.total}));records=cached.records;draw();}
  // An ordinary index jump leaves feedback collapsed. A reply notification
  // names the exact page and reply, using the same anchor as renderItem.
  let linkedReport=null, observer;
  function revealReport(){
    const item=linkedReport && document.getElementById(linkedReport.hash.slice(1));
    if(!item || !list.contains(item))return false;
    linkedReport=null;
    const panel=root.closest('details');
    if(panel)panel.open=true;
    if(item.closest('[hidden]')){expanded=true;updateVisibility();}
    item.tabIndex=-1;
    item.focus({preventScroll:true});
    item.scrollIntoView({block:'center'});
    return true;
  }
  function followReport(){
    linkedReport=null;
    const hash=location.hash;
    if(!hash.startsWith('#report-'))return;
    try{
      const pair=JSON.parse(decodeURIComponent(hash.slice('#report-'.length)));
      if(!Array.isArray(pair)||pair.length!==2||!lookup.has(pair[0])||typeof pair[1]!=='string')return;
      linkedReport={hash,path:pair[0]};
    }catch{return;}
    observer?.disconnect();
    if(!revealReport()&&!loading)load(true);
  }
  // Keep partial results usable, but never cache them as a complete refresh.
  let incomplete=false;
  async function load(reset=false,onlyPath=null){
    if(loading){if(reset)pendingRefresh=true;return;}
    loading=true;more.disabled=true;
    if(!records.length)status.textContent='正在读取申报…';
    else if(status.textContent.endsWith('暂时无法读取。'))status.textContent='';
    if(reset)incomplete=false;
    const failedPaths=new Set();
    let fatal=false;
    try{
      const previousSources=new Map(sources.map(source=>[source.path,source]));
      const nextSources=reset?[]:sources.map(source=>({...source}));
      let nextRecords=reset?[]:[...records];
      const keepPrevious=path=>{
        nextRecords.push(...records.filter(record=>record.path===path));
      };
      async function fetchPage(source){
        const firstPage=reset && source.page===1;
        try{
          const entries=await loadReportPage(source,query=>request(root.dataset.server,query));
          if(firstPage)nextRecords=nextRecords.filter(record=>record.path!==source.path);
          nextRecords.push(...entries);
        }catch{
          failedPaths.add(source.path);
          if(firstPage&&!nextRecords.some(record=>record.path===source.path))keepPrevious(source.path);
        }
      }

      // A deep link already identifies a public source. Read that discussion
      // before waiting on counts for unrelated pages. Do not cache a partial list.
      const target=reset && linkedReport && lookup.get(linkedReport.path);
      let focused;
      if(target){
        const source={...target,page:1,total:1};
        nextSources.push(source);
        while(linkedReport?.path===target.path && source.page<=source.total){
          await fetchPage(source);
          if(failedPaths.has(source.path)||linkedReport?.path!==target.path)break;
          if(!nextRecords.length)break;
          records=nextRecords.concat(records.filter(record=>record.path!==target.path));
          draw();
          const id=linkedReport.hash.slice(1);
          if(revealReport()){
            focused=document.getElementById(id);
            break;
          }
        }
      }
      if(reset){
        const others=target?catalog.filter(source=>source.path!==target.path):catalog;
        const batches=[];
        for(let offset=0;offset<others.length;offset+=20)batches.push(others.slice(offset,offset+20));
        const readBatch=async batch=>{
          try{
            const query='?type=count&url='+encodeURIComponent(batch.map(source=>reportPath(source.path)).join(','))+'&lang=zh-CN';
            const counts=reportCounts(await request(root.dataset.server,query),batch.length);
            return batch.filter((_,i)=>counts[i]>0).map(source=>({...source,page:1,total:1}));
          }catch{
            for(const source of batch){failedPaths.add(source.path);keepPrevious(source.path);}
            return batch.map(source=>previousSources.get(source.path)).filter(Boolean);
          }
        };
        for(let i=0;i<batches.length;i+=2){
          const rows=await Promise.all(batches.slice(i,i+2).map(readBatch));
          nextSources.push(...rows.flat());
        }
      }
      const pending=nextSources.filter(source=>source.path!==target?.path &&
        source.page<=source.total && (onlyPath===null||source.path===onlyPath));
      for(let offset=0;offset<pending.length;offset+=4){
        await Promise.all(pending.slice(offset,offset+4).map(fetchPage));
      }
      const focusTarget=focused && document.activeElement===focused && !activeReply;
      const top=focusTarget && focused.getBoundingClientRect().top;
      sources=nextSources;records=nextRecords;draw();
      if(focusTarget){
        const updated=document.getElementById(focused.id);
        if(updated && list.contains(updated)){
          if(updated.closest('[hidden]')){expanded=true;updateVisibility();}
          updated.tabIndex=-1;
          updated.focus({preventScroll:true});
          window.scrollBy({top:updated.getBoundingClientRect().top-top,behavior:'instant'});
        }
      }
      incomplete ||= failedPaths.size>0;
      if(incomplete)status.textContent=records.length?'部分申报暂时无法读取。':'申报暂时无法读取，请稍后再来。';
      else saveCache();
    }catch{
      fatal=incomplete=true;
      status.textContent='申报暂时无法读取，请稍后再来。';
    }finally{loading=false;more.disabled=false;}
    if(pendingRefresh){pendingRefresh=false;load(true);return;}
    if(linkedReport && !revealReport()){
      const source=sources.find(row=>row.path===linkedReport.path);
      const targetFailed=fatal||failedPaths.has(linkedReport.path);
      if(!targetFailed && source && source.page<=source.total){
        // Continue just this thread's source, never every other archive page.
        load(false,source.path);
      }else{
        linkedReport=null;
        if(!targetFailed)status.textContent='暂时找不到这条申报回应。';
        status.scrollIntoView({block:'center'});
      }
    }
  }
  more.addEventListener('click',()=>load(false));document.addEventListener('feedback-submitted',()=>load(true));
  window.addEventListener('hashchange',followReport);
  window.addEventListener('archive-report-jump',followReport);
  followReport();
  if(!loading && !cached?.fresh){
    if(location.hash==='#feedback'||!('IntersectionObserver' in window)){
      load(true);
    }else{
      observer=new IntersectionObserver(entries=>{
        if(entries.some(entry=>entry.isIntersecting)){
          observer.disconnect();
          load(true);
        }
      },{rootMargin:'200px'});
      observer.observe(root);
    }
  }

}
if(typeof document!=='undefined'){
 document.querySelectorAll('[data-feedback-home]').forEach(mountHome);
 const editors=new Map(Array.from(document.querySelectorAll('[data-feedback-editor]'),root=>[root,mountEditor(root)]));
 const articleEditor=document.querySelector('#report-problem [data-feedback-editor]');
 const siteEditor=document.querySelector('[data-feedback-home] [data-feedback-editor]');
 function open(root,quote){
   const editor=editors.get(root);
   if(quote)editor.setQuote(quote);
   for (let details = root.closest('details'); details; details = details.parentElement.closest('details')) {
     details.open = true;
   }
   root.querySelector('textarea').focus();
 }
 if(siteEditor){
   try{
     const pending=sessionStorage.getItem('archive-report-selection');
     if(pending&&location.hash==='#feedback'){
       const {quote}=unpackReport(pending);
       if(quote){open(siteEditor,quote);sessionStorage.removeItem('archive-report-selection');}
     }
   }catch{}
 }
 mountCorrectionSelection(articleEditor&&document.querySelector('.article-content'),(quote,dialogEditor)=>{
   if(dialogEditor){open(dialogEditor,quote);return;}
   if(articleEditor){open(articleEditor,quote);return;}
   if(siteEditor){open(siteEditor,quote);return;}
   try{sessionStorage.setItem('archive-report-selection',packReport('',quote));}
   catch{}
   location.assign('/#feedback');
 });
}
