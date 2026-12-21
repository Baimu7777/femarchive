// Number only automatic names. A plain historical "匿名" has no reliable
// author identifier, so each of those messages gets its own place in order.
const old=/^(?:匿名|anonymous)·[0-9a-f]{12}$/i;
const numbered=/^匿名用户([1-9]\d{0,8})$/;
const name=row=>typeof row?.nick==='string'?row.nick.trim():'';
const plain=s=>!s||/^(?:匿名|匿名用户|anonymous)$/i.test(s);
const needsNumber=s=>plain(s)||old.test(s);
export const automaticName=nick=>needsNumber(name({nick}))||/^匿名用户\s*\d+$/.test(name({nick}));

function flatten(rows){
 const all=[];
 for(const row of rows){
  if(!row||typeof row!=='object')continue;
  all.push(row);
  if(Array.isArray(row.children))all.push(...flatten(row.children));
 }
 return all;
}
const legacyKey=row=>old.test(name(row))?'alias:'+name(row).toLowerCase():'row:'+String(row.objectId);
function time(row){
 return Number(row.time)||Date.parse(row.insertedAt||row.createdAt||'')||0;
}
// Each group is one old pseudonym, or one individual message if there
// was no pseudonym. Keep every id so that later replies can prove ownership.
export function threadGroups(rows,skipPlaceholders=false){
 const entries=flatten(rows).sort((a,b)=>time(a)-time(b)||String(a.objectId).localeCompare(String(b.objectId),'en',{numeric:true}));
 const groups=new Map(),reserved=new Set();
 for(const row of entries){
  const nick=name(row),match=numbered.exec(nick);
  if(match)reserved.add(Number(match[1]));
  if(row.objectId==null||!needsNumber(nick)||(skipPlaceholders&&nick==='匿名用户'))continue;
  const key=legacyKey(row);
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(String(row.objectId));
 }
 return {groups,reserved};
}

// Static previews of an older service may lack the server's numbering index.
function previewNumbers(rows){
 const {groups,reserved}=threadGroups(rows,true);
 const byId=new Map(),numbers=new Map();
 let next=0;
 for(const [key,ids] of groups){
  do { next++; } while(reserved.has(next));
  numbers.set(key,next);
  for(const id of ids)byId.set(id,next);
 }
 return (key,id)=>byId.get(id)??numbers.get(key);
}

export function labelRows(rows,lookup){
 const apply=(row,id)=>{
  if(!row||typeof row!=='object'||!needsNumber(name(row)))return;
  const key=old.test(name(row))?legacyKey(row):'row:'+String(id);
  const n=lookup?.(key,String(id));
  row.nick=n?'匿名用户'+n:'匿名用户';
 };
 for(const row of flatten(rows)){
  if(row.objectId!=null||typeof row.nick==='string')apply(row,row.objectId);
  apply(row.reply_user,row.pid??row.reply_user?.objectId);
 }
}

export async function labelThread(data,historyForPath,resolveIndex){
 const displayed=flatten(data.data);
 const needsLabel=row=>needsNumber(name(row))&&(resolveIndex||name(row)!=='匿名用户');
 if(!displayed.some(row=>((row.objectId!=null||typeof row.nick==='string')&&needsLabel(row))||
    (row.reply_user&&needsLabel(row.reply_user))))return;
 const history=()=>data.totalPages>1?historyForPath():data.data;
 let lookup;
 try{
  lookup=resolveIndex?await resolveIndex(data.data,history):previewNumbers(await history());
 }catch{
  // An unknown number is preferable to re-numbering a partial page.
 }
 labelRows(data.data,lookup);
 return true;
}

export async function collectHistory(loadPage){
 const rows=[];
 let pages;
 for(let page=1;;page++){
  const reply=await loadPage(page),data=reply?.data;
  if(reply?.errno||!Array.isArray(data?.data))throw Error('Invalid discussion history');
  const total=Number(data.totalPages??1);
  if(!Number.isSafeInteger(total)||total<0||(pages!=null&&pages!==total)||
    (data.page!=null&&Number(data.page)!==page))throw Error('Inconsistent discussion history');
  if(!data.data.length){
   if(page===1&&total<=1&&!Number(data.count))return [];
   throw Error('Incomplete discussion history');
  }
  if(page>total)throw Error('Inconsistent discussion history');
  pages=total;
  rows.push(...data.data);
  if(page===total)return rows;
 }
}
