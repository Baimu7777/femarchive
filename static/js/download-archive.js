import {commentReadURL} from './comment-read.js';
import {Zip} from './download-zip.js';
import {attachmentCloud, IMAGE_CDN} from './comment-image-path.js';

export const kinds = {posts:'文章',lexicon:'词条',news:'新闻',figures:'人物',
  'group-affairs':'组内讨论存档',allsis:'作品存档'};
const fold = value => String(value).trim().normalize('NFKC').toLocaleLowerCase('zh-CN');
export function filterItems(items, kind, group, query) {
  const text=fold(query);
  return items.filter(item=>(!kind || item.kind===kind) &&
    (!group || (group==='-' ? !item.groups.length : item.groups.includes(group))) &&
    (!text || [item.title,...item.groups,...(item.aliases||[])].some(value=>fold(value).includes(text))));
}
export function changeSelection(selected,items,add) {
  for (const item of items) add ? selected.add(item.url) : selected.delete(item.url);
}
export function singlePreview(items,path) {
  const item=items.find(row=>row.url===path);
  if(!item)return null;
  const label=Array.from(item.title).length<=12?`下载《${item.title}》`:'下载本页';
  const images=item.images?`${item.images} 张配图`:'仅正文';
  const meta=[item.groups.join('、'),item.date?.replaceAll('-','.'),images].filter(Boolean).join('　·　');
  return {item,label,meta};
}
export function estimateSize(items) {
  if(!items.length)return '';
  if(items.some(row=>!Number.isSafeInteger(row.bytes)||row.bytes<=0))return '大小待确认';
  const bytes=items.reduce((sum,row)=>sum+row.bytes,0);
  if(bytes<1048576)return '约 '+Math.max(1,Math.round(bytes/1024))+' KiB';
  const mib=bytes/1048576;
  return '约 '+(mib<10?Math.round(mib*10)/10:Math.round(mib))+' MiB';
}

function publicPath(value) {
  if(typeof value!=='string'||!Object.hasOwn(kinds,value.split('/')[1]))return false;
  try {
    const path=decodeURIComponent(value);
    return /^\/[a-z-]+\/(?:[\p{L}\p{N}_-]+\/)+$/u.test(path)&&!/%2f/i.test(value);
  }catch{return false;}
}

// Parallelize pages OR images within one page, never both at the same time.
const concurrency=3;
async function eachLimited(items,limit,signal,visit) {
  let next=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{
    while(next<items.length){
      signal.throwIfAborted();
      const i=next++;
      await visit(items[i],i);
    }
  }));
}
export function entryFile(item,index) {
  const title=Array.from(item.title.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim()).slice(0,48).join('');
  return `${kinds[item.kind]}/${String(index+1).padStart(3,'0')} ${title || '正文'}.html`;
}
const escape = text => String(text??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replaceAll('"','&quot;').replaceAll("'",'&#39;');
const link = path => path.split('/').map(encodeURIComponent).join('/');
const labelDate = time => {
  if(!time) return '';
  const date=new Date(time);
  return Number.isFinite(date.valueOf()) ? date.toISOString().slice(0,16).replace('T',' ')+' UTC' : '';
};
// Anonymous exports contain no live links, account fields or untrusted HTML.
export function displayComment(value) {
  return String(value).normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g,'')
    .replace(/(?:https?:|\/\/|www\.|mailto:|[\w.+-]+@)[^\s<>，。！、）]+/giu,'[链接已省略]')
    .replace(/(?:[\w-]+\.)+[a-z]{2,}(?:[/?#][^\s<>]*)?/gi,'[链接已省略]');
}
export function assetSource(raw,origin) {
  try {
    const url=new URL(raw,origin);
    if(url.username || url.password || url.search || url.hash) return null;
    if(url.origin===origin && /^\/(?:images|allsis\/media)\/[^?#]+\.(?:jpe?g|png|gif|webp|avif)$/i.test(url.pathname))return url.pathname;
    if(url.origin===IMAGE_CDN && attachmentCloud(url.pathname))return '/api/comment-images?attachment='+encodeURIComponent(url.pathname);
  } catch {}
  return null;
}

async function commentRequest(server,query,transport,signal) {
  const url=new URL(server.replace(/\/$/,'')+'/api/comment');
  url.search=new URLSearchParams({...query,lang:'zh-CN'});
  const res=await transport(commentReadURL(url.href),{credentials:'omit',mode:'cors',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal});
  if(!res.ok) throw Error('评论服务未响应');
  const body=await res.json();
  if(body.errno || !body.data) throw Error('评论读取失败');
  return body.data;
}

// Always use the public, logged-out feed. Map upstream identifiers to local
// floors before writing anything. Related replies may arrive on later pages.
export async function publicThread(server,path,transport=fetch,signal) {
  const rows=[],floors=new Map();
  function collect(row,parent) {
    if(!row || (row.status!=null && row.status!=='approved') || row.deleted || typeof row.comment!=='string') return;
    const key=String(row.objectId??'');
    if(key && floors.has(key))return;
    if(key) floors.set(key,rows.length+1);
    rows.push({html:row.comment,date:labelDate(row.time||row.insertedAt),parent:String(row.pid||parent||'')});
    if(Array.isArray(row.children))for(const child of row.children)collect(child,key);
  }
  let total=1;
  for(let page=1;page<=total;page++) {
    const data=await commentRequest(server,{path,page,pageSize:50,sortBy:'insertedAt_asc'},transport,signal);
    if(!Array.isArray(data.data))throw Error('评论列表无效');
    if(page===1) {
      total=data.totalPages??1;
      if (!Number.isSafeInteger(total) || total<0 || total>10000) throw Error('评论页数无效');
    }
    for(const row of data.data)collect(row,'');
  }
  return rows.map(row=>({...row,parent:floors.get(row.parent)||0}));
}
export async function activeThreads(paths,server,request,signal){
  const active=new Set();
  for(let i=0;i<paths.length;i+=20){
    const batch=paths.slice(i,i+20);
    if(batch.length===1){active.add(batch[0]);continue;}
    try {
      const counts=await commentRequest(server,{type:'count',url:batch.join(',')},request,signal);
      if(!Array.isArray(counts)||counts.length!==batch.length)throw Error();
      // Only an explicit numeric zero proves this thread is empty.
      // Missing, malformed and positive counts all require a real read.
      batch.forEach((path,index)=>{if(counts[index]!==0) active.add(path);});
    } catch {
      if(signal.aborted)throw signal.reason;
      // A missing count is not evidence that a thread is empty.
      for(const path of batch)active.add(path);
    }
  }
  return active;
}

const offlineStyle=`
:root{color:#29231f;background:#faf6ee;font:17px/1.85 system-ui,"PingFang SC",sans-serif}
body{max-width:42rem;margin:auto;padding:2.25rem 5vw 4rem;overflow-wrap:anywhere}
h1,h2,h3,h4{font-family:"Songti SC","Noto Serif CJK SC",serif;line-height:1.45;color:#863c36}
h1{font-size:1.8rem}h2{font-size:1.35rem;margin-top:2em}
header,footer,aside{font-size:.88rem;color:#625951;padding:.9rem 0;border-bottom:1px solid #d7ccbf}
footer,aside{border:0;border-top:1px solid #d7ccbf;margin-top:2rem}
img{max-width:100%;height:auto;display:block;margin:1em auto}
figure{margin:1.25em 0}figcaption,small,time{font-size:.86em;color:#625951}
pre{white-space:pre-wrap}a{color:#863c36;text-underline-offset:.17em}
table{border-collapse:collapse;display:block;overflow-x:auto}th,td{border:1px solid #d7ccbf;padding:.4em}
blockquote{margin:1em 0;padding-left:1em;border-left:2px solid #863c36}
li{margin:.55em 0}.comment{white-space:pre-wrap;margin:0 0 1.25em}`;

function offlinePage(title,html,back=true) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' file:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} · 女议文库</title><style>${offlineStyle}</style></head><body>
<header>女议文库　${back?'<a href="../目录.html">返回目录</a>':'离线阅读'}</header>
<main><h1>${escape(title)}</h1>${html}</main></body></html>`;
}
function parse(html) {
  // A detached template never loads embedded resources or runs page scripts.
  const template=document.createElement('template');
  template.innerHTML=html;
  return template.content;
}
const drop='script,style,link,meta,base,form,button,input,iframe,object,embed,svg,math,canvas,video,audio,noscript,template,[hidden],.download-entry,.user-face,.reply-quote,.wl-at';
const tags=new Set('p div span article section aside h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tr td th tfoot caption pre code kbd hr br em strong u b i small s mark abbr sup sub ruby rt rp blockquote figure figcaption details summary del ins time'.split(' '));
function articleHtml(root,paths) {
  const output=[];
  function visit(node){
    if(node.nodeType===3){output.push(escape(node.textContent));return;}
    if(node.nodeType!==1 || node.matches(drop))return;
    const name=node.localName;
    if(name==='img'){
      output.push(node.dataset.offline?`<img src="../${node.dataset.offline}" alt="${escape(node.alt)}">`:'[图片未收录]');
      return;
    }
    const id=node.id ? ` id="${escape(node.id)}"` : '';
    let open='',close='';
    if(tags.has(name)){
      const span=['td','th'].includes(name)?` colspan="${node.colSpan}" rowspan="${node.rowSpan}"`:'';
      open=`<${name}${id}${span}>`;
      if(!['br','hr'].includes(name))close=`</${name}>`;
    }else if(name==='a'){
      const href=node.getAttribute('href')||'';
      const [pathname,anchor]=href.split('#');
      const dest=paths.get(pathname);
      if(dest || href.startsWith('#')){
        const path=dest?'../'+link(dest):'';
        open=`<a${id} href="${path}${anchor?'#'+encodeURIComponent(anchor):''}">`;
        close='</a>';
      }else if(id) {open=`<span${id}>`;close='</span>';}
    }
    output.push(open);
    node.childNodes.forEach(visit);
    output.push(close);
  }
  root.childNodes.forEach(visit);
  return output.join('');
}
function plainComment(root) {
  for(const nl of root.querySelectorAll('br,p,li,blockquote,div')) nl.after('\n');
  const text=displayComment(root.textContent).trim();
  const images=Array.from(root.querySelectorAll('img'),node=>node.dataset.offline ?
    `<img alt="评论图片" src="../${node.dataset.offline}">`:'[图片未收录]').join('');
  return escape(text)+images;
}

// Some early archive copies labelled WebP as application/octet-stream.
// Accept only known raster formats, using the bytes rather than the label.
function imageType(bytes){
  const signature=String.fromCharCode(...bytes.subarray(0,12));
  if(signature.startsWith('RIFF') && signature.endsWith('WEBP')) return 'webp';
  if(signature.startsWith('\xff\xd8\xff'))return 'jpg';
  if(signature.startsWith('\x89PNG\r\n\x1a\n'))return 'png';
  if(/^GIF8[79]a/.test(signature))return 'gif';
  if(signature.endsWith('ftypavif'))return 'avif';
  return '';
}

function archiveMedia(zip,request,origin,signal,limit) {
  const saved=new Map();
  let serial=0;
  async function save(source,raw,inline) {
    let bytes;
    if(inline){
      const decoded=atob(raw.slice(inline[0].length));
      bytes=new Uint8Array(decoded.length);
      for(let i=0;i<bytes.length;i++)bytes[i]=decoded.charCodeAt(i);
    }else{
      const response=await request(source);
      if(!response.ok || !/^image\/(jpeg|png|gif|webp|avif)(?:;|$)/i.test(response.headers.get('content-type')||''))throw Error();
      bytes=new Uint8Array(await response.arrayBuffer());
    }
    signal.throwIfAborted();
    const ext=imageType(bytes);
    if(!ext)throw Error();
    const name=`images/${++serial}.${ext}`;
    zip.add(name,bytes);
    return name;
  }
  return async (body,entry,notes,comment=false)=>{
    body.querySelectorAll(drop).forEach(node=>node.remove());
    const images=Array.from(body.querySelectorAll('img'));
    await eachLimited(images,limit,signal,async img=>{
      delete img.dataset.offline;
      const raw=img.getAttribute('src')||'';
      if(img.closest('.emoji,.wl-emoji') || img.classList.contains('wl-emoji')){img.replaceWith(img.alt||'');return;}
      const inline=entry.kind==='allsis' && /^data:(?:image\/(?:png|jpeg|gif|webp)|application\/octet-stream);base64,/i.exec(raw);
      const source=assetSource(raw,origin);
      try {
        if(!source&&!inline)throw Error();
        if(source&&!saved.has(source)){
          // Share in-flight reads, never keep a failed response or a page snapshot.
          saved.set(source,save(source).catch(error=>{saved.delete(source);throw error;}));
        }
        img.dataset.offline=await (source?saved.get(source):save(null,raw,inline));
      }catch{
        signal.throwIfAborted();
        notes.push(comment?'评论图片未收录':'正文图片未收录');
      }
    });
  };
}
async function renderReplies(rows,label,media,item,notes) {
  if(!rows.length)return '';
  const result=[`<h2>${label}（${rows.length}）</h2>`];
  for(const [i,row] of rows.entries()){
    const root=row.fragment || parse(row.html);
    await media(root,item,notes,true);
    const parent=row.parent?`　<a href="#comment-${row.parent}">回复第 ${row.parent} 楼</a>`:'';
    result.push(`<section id="comment-${i+1}"><small>第 ${i+1} 楼${parent}　${escape(row.date)}</small><div class="comment">${plainComment(root)}</div></section>`);
  }
  return result.join('');
}
function legacyReplies(doc){
  return Array.from(doc.querySelectorAll('#comments .comment-item'),node=>{
    const fragment=node.querySelector('.reply-content');
    const date=node.querySelector('.pubtime')?.textContent.trim().match(/\d{4}-\d\d-\d\d(?:\s+\d\d:\d\d(?::\d\d)?)?/)?.[0]||'';
    return {fragment,date};
  }).filter(row=>row.fragment);
}

async function entryDocument(item,ctx) {
  const {request,media,paths,comments,thread}=ctx;
  const notes=[];
  const read=async url=>{
    const response=await request(url);
    if(!response.ok)throw Error('页面读取失败');
    return parse(await response.text());
  };
  const doc=await read(item.url);
  const legacy=item.kind==='allsis' && item.url.includes('/topics/');
  const section=doc.querySelector(legacy ? '#link-report .topic-richtext' : 'article .article-content');
  if(!section)throw Error('未找到正文');
  const description=doc.querySelector('.article-hero__desc')?.textContent.trim();
  const info=doc.querySelector('.article-info-card .sidebar-meta');
  const parts=[];
  if(item.groups.length||item.date)parts.push(`<p><small>${escape([kinds[item.kind],...item.groups,item.date].filter(Boolean).join(' · '))}</small></p>`);
  const aliases=item.displayAliases ?? item.aliases;
  if(aliases?.length)parts.push(`<p>又称　${escape(aliases.join('、'))}</p>`);
  if(description)parts.push(`<p>${escape(description)}</p>`);
  await media(section,item,notes);
  parts.push(articleHtml(section,paths));
  if(info){
    await media(info,item,notes);
    parts.push(`<aside>${articleHtml(info,paths)}</aside>`);
  }
  if(comments){
    if(legacy){
      let rows=legacyReplies(doc);
      for(let part=2;part<=item.parts;part++){
        try{
          const next=await read(item.url.replace(/\/1\/$/,`/${part}/`));
          rows=rows.concat(legacyReplies(next));
        }catch{notes.push('存档回复第 '+part+' 页未收录');}
      }
      parts.push(await renderReplies(rows,'公开回复',media,item,notes));
    }else if(item.thread){
      const rows=await thread(item.thread,notes);
      parts.push(await renderReplies(rows,'公开评论',media,item,notes));
    }
  }
  if(notes.length)parts.push(`<footer>${escape([...new Set(notes)].join('、'))}</footer>`);
  return {html:offlinePage(item.title,parts.join('\n')),notes};
}

export async function createArchive(items,{comments=false,server,origin=location.origin,
  signal=new AbortController().signal,transport=fetch,progress=()=>{}}={}) {
  // Ignore stale links, duplicates, reports and non-article pages.
  const seen=new Set();
  items=items.filter(item=>{
    if(!publicPath(item.url)||!item.url.startsWith('/'+item.kind+'/')||seen.has(item.url))return false;
    seen.add(item.url);
    return true;
  });
  const zip=new Zip();
  const paths=new Map(items.map((item,i)=>[item.url,entryFile(item,i)]));
  const request=(url,options={})=>{
    signal.throwIfAborted();
    return transport(url,{...options,credentials:'omit',redirect:'error',cache:'no-store',
      referrerPolicy:'no-referrer',signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])});
  };
  // Public issue reports share the comment service but never belong in a download.
  const queries=comments ? items.map(item=>item.thread).filter(publicPath) : [];
  const active=await activeThreads([...new Set(queries)],server,request,signal);
  const thread=async (path,notes)=>{
    if(!active.has(path))return [];
    try{return await publicThread(server,path,request,signal);}
    catch {signal.throwIfAborted();notes.push('评论读取失败');return [];}
  };
  const media=archiveMedia(zip,request,origin,signal,items.length===1?concurrency:1);
  const ctx={request,media,paths,comments,thread};
  const records=[],pages=[];
  let done=0;
  await eachLimited(items,concurrency,signal,async (item,index)=>{
    let file=paths.get(item.url),notes=[];
    try {
      const page=await entryDocument(item,ctx);
      notes=page.notes;
      pages[index]=page.html;
    } catch {
      signal.throwIfAborted();
      file=null;notes.push('正文读取失败');
    }
    signal.throwIfAborted();
    records[index]={title:item.title,section:kinds[item.kind],groups:item.groups,date:item.date||'',file,notes};
    progress(++done,items.length);
  });
  signal.throwIfAborted();
  pages.forEach((html,i)=>zip.add(records[i].file,html));
  const count=records.filter(r=>r.file).length;
  if(!count)throw Error('未能读取正文，请检查网络后重试。');
  const retry=items.filter((item,i)=>records[i].notes.length);
  const incomplete=retry.length;
  let index=`<p>共 ${count} 项${incomplete?'，其中部分内容未能收录，详见各项说明':''}。</p>`;
  for(const section of Object.values(kinds)){
    const entries=records.filter(r=>r.section===section);
    if(!entries.length)continue;
    index+=`<h2>${section}</h2><ol>`;
    for(const r of entries) {
      const title=escape(r.title);
      const warning=r.notes.length ? '　<small>'+escape([...new Set(r.notes)].join('、'))+'</small>':'';
      index+=`<li>${r.file?`<a href="${link(r.file)}">${title}</a>`:title}${warning}</li>`;
    }
    index+='</ol>';
  }
  zip.add('目录.html',offlinePage('女议文库',index,false));
  zip.add('manifest.json',JSON.stringify({comments,items:records},null,2));
  return {blob:zip.finish(),count,incomplete,retry};
}
