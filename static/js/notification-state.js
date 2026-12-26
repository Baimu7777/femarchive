// The browser asks for its notification identity (a year-long cookie and a
// server-side inbox) only once the visitor has opened the bell or sent a
// comment. Someone who only reads is never given one.
export const SESSION_FLAG='archive-notice-session';
export function sessionWanted(storage){try{return storage.getItem(SESSION_FLAG)==='1';}catch{return false;}}
export function wantSession(storage){try{storage.setItem(SESSION_FLAG,'1');}catch{}}
export function safeNoticeURL(value){if(typeof value!=='string'||value.startsWith('//')||value.includes('..')||value.length>500)return null;if(value==='/submission-guidelines/'||value==='/submission-guidelines/#comments')return value;if(/^\/group-affairs\/[a-zA-Z0-9-]+\/(?:#comments)?$/u.test(value))return value;return /^\/(?:posts\/|news\/|figures\/|lexicon\/|#feedback|#report-)/.test(value)?value:null;}
const labels={posts:'新文章',news:'新新闻',lexicon:'新词条',figures:'新人物'};
const KINDS=Object.keys(labels);
export function updatePublicState(previous,items,now=Date.now()){
 // Reconcile only against a complete, valid catalog. Never purge on an error page.
 if(!Array.isArray(items)||!items.length||items.some(x=>!x||typeof x.id!=='string'||!x.id||
   typeof x.title!=='string'||!x.title.trim()||!KINDS.includes(x.kind)||!safeNoticeURL(x.url)||
   !x.url.startsWith('/'+x.kind+'/')))return previous;
 const valid=items, current=new Map(items.map(item=>[item.id,item]));
 if(current.size!==items.length)return previous;
 if(!previous||!Array.isArray(previous.known)||!Array.isArray(previous.items))return {known:valid.map(x=>x.id),kinds:KINDS,items:[],checked:now};
 // A kind this browser has never tracked starts from a baseline as well:
 // everything already published in it is known, not a pile of new notices.
 const tracked=Array.isArray(previous.kinds)?previous.kinds:['posts','news','lexicon'];
 const known=new Set(previous.known);
 const notices=previous.items.flatMap(entry=>{
  const live=current.get(entry?.id);
  return live && known.has(live.id) && safeNoticeURL(entry.href)
   ? [{...entry,title:live.title,kind:live.kind,message:labels[live.kind],href:live.url}] : [];
 });
 for(const item of valid)if(!known.has(item.id)){if(!tracked.includes(item.kind)){known.add(item.id);continue;}notices.unshift({id:item.id,kind:item.kind,title:item.title,message:labels[item.kind],href:item.url,time:Date.parse(item.publishedAt)||now,read:false});known.add(item.id);}
 return {known:[...current.keys()],kinds:KINDS,items:notices.sort((a,b)=>b.time-a.time).slice(0,500),checked:now};
}

// A previously empty inbox can skip a round trip only for a known edition.
// Always revalidate real entries before exposing a title or destination.
export function canReuseBaseline(state, version, now = Date.now()) {
  return Boolean(version && state?.version === version &&
    Array.isArray(state.items) && state.items.length === 0 &&
    Array.isArray(state.known) && state.known.length &&
    Number.isFinite(state.checked) && state.checked <= now && now - state.checked < 600000);
}
