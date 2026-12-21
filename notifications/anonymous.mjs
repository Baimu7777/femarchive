import {collectHistory,threadGroups} from '../static/js/comment-names.js';
export {automaticName,labelRows,labelThread} from '../static/js/comment-names.js';

// Query only this public discussion. Never forward browser credentials.
export async function readHistory({origin,waline,transport},path){
 const signal=AbortSignal.timeout(7000);
 return collectHistory(async page=>{
  const params=new URLSearchParams({path,page:String(page),pageSize:'50',sortBy:'insertedAt_asc',lang:'zh-CN'});
  const result=await transport(waline+'/api/comment?'+params,{
   headers:{origin},cache:'no-store',redirect:'error',signal,
  });
  if(!result.ok)throw Error('History unavailable');
  return result.json();
 });
}

// The same per-discussion record serves public reads and authenticated writes.
// Never persist raw aliases or browser identifiers. Reuse the original member
// keys so existing numbered readers retain their assignments after an upgrade.
export function createNumberDirectory({store,digest,scope}){
 // Preserve prior evidence across moderation. An absent browser binding is
 // inconclusive; a conflict between two verified browsers is permanent.
 function recordOwner(entry,member){
  if(entry.owner===undefined)entry.owner=member;
  else if(entry.owner!==member)entry.owner=null;
 }

 async function inspect(path,groups,legacy){
  const candidates=[];
  for(const [key,ids] of groups){
   if(!key.startsWith('alias:'))continue;
   const entry=legacy[scope('legacy',path,key)];
   for(const id of ids){
    const proof=scope('observed',path,id);
    if(!entry?.seen?.[proof])candidates.push({key,id,proof});
   }
  }
  // Bound concurrency. Never store original message IDs or old names.
  const evidence=new Map();
  for(let offset=0;offset<candidates.length;offset+=6){
   await Promise.all(candidates.slice(offset,offset+6).map(async({key,id,proof})=>{
    const binding=(await store.read('bindings/'+digest(id)))?.value;
    if(!evidence.has(key))evidence.set(key,{seen:{}});
    const row=evidence.get(key);
    row.seen[proof]=true;
    if(binding?.path===path&&binding.owner)recordOwner(row,scope('anonymous',path,binding.owner));
   }));
  }
  return evidence;
 }

 async function resolve(path,{rows,history,owner}){
  const key='anonymous/'+digest(path);
  const member=owner&&scope('anonymous',path,owner);
  const slot=legacy=>scope('legacy',path,legacy);
  const visible=rows?threadGroups(rows).groups:new Map();
  let seed;
  for(let attempt=0;attempt<8;attempt++){
   const record=await store.read(key);
   const state=structuredClone(record?.value??{next:0,members:{}});
   const initial=!state.legacy;
   state.legacy??={};
   let changed=initial;

   // The same alias can reappear with an additional, newly approved reply.
   // Unknown bindings must be checked before passing its number to a writer.
   const unseen=[...visible].some(([legacy,ids])=>{
    const entry=state.legacy[slot(legacy)];
    return !entry || (legacy.startsWith('alias:') && ids.some(id=>!entry.seen?.[scope('observed',path,id)]));
   });
   const firstClaim=member&&!state.members[member]&&Object.values(state.legacy).some(entry=>entry.seen);
   if(initial||unseen||firstClaim){
    if(!seed){
     const {groups,reserved}=threadGroups(await history());
     seed={groups,reserved,evidence:await inspect(path,groups,state.legacy)};
    }
    for(const legacy of seed.groups.keys()){
     const id=slot(legacy),proof=seed.evidence.get(legacy);
     let entry=state.legacy[id];
     if(!entry){
      let number=proof?.owner&&state.members[proof.owner];
      if(!number){
       do { state.next++; } while(seed.reserved.has(state.next));
       number=state.next;
      }
      entry=state.legacy[id]={number};
      changed=true;
     }
     if(proof){
      entry.seen={...entry.seen,...proof.seen};
      if(proof.owner!==undefined)recordOwner(entry,proof.owner);
      changed=true;
     }
    }
    for(const n of seed.reserved)if(n>state.next){state.next=n;changed=true;}
   }
   if(member&&!state.members[member]){
    // Reading an alias never reserves its number for a browser. Wait for
    // the first authenticated submission so restored bindings are considered.
    const inherited=Object.values(state.legacy).find(entry=>entry.owner===member);
    state.members[member]=inherited?.number??++state.next;
    changed=true;
   }
   if(changed&&!await store.write(key,state,record?.etag??null))continue;
   if(member)return '匿名用户'+state.members[member];
   return legacy=>state.legacy[slot(legacy)]?.number;
  }
  throw Error('anonymous number conflict');
 }
 return resolve;
}
