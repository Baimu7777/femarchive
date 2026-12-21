import assert from 'node:assert/strict';
import test from 'node:test';
import {createNotificationService} from '../notifications/service.mjs';
import {createCommentBridge} from '../notifications/comments.mjs';
import {prepareAnonymousIdentity} from '../static/js/comment-avatars.js';

const origin='https://library.test',waline='https://comments.test';
const first='/posts/261052/',second='/lexicon/aa-bb/';
const comment=(objectId,nick,extra={})=>({objectId,nick,time:1000+objectId,...extra});
const legacy='匿名·0123456789ab';
function fixture() {
 const docs=new Map(),posts=[],requests=[],threads=new Map();
 let revision=0,serial=100;
 const store={
  async read(key){return structuredClone(docs.get(key)??null);},
  async write(key,value,tag){
   if((docs.get(key)?.etag??null)!==tag)return false;
   docs.set(key,{value:structuredClone(value),etag:String(++revision)});return true;
  }
 };
 const secret='a'.repeat(64);
 const service=createNotificationService({store,origin,secret,eventSecret:'e'.repeat(64)});
 const bridge=createCommentBridge({origin,waline,store,service,secret,fetch:async(url,options)=>{
  requests.push({url,options});
  assert.equal(options.headers.authorization,undefined);
  assert.equal(options.headers.cookie,undefined);
  if(options.method==='POST'){
   const row=JSON.parse(options.body);
   posts.push(row);
   return Response.json({errno:0,data:{...row,objectId:++serial,status:'approved'}});
  }
  const q=new URL(url).searchParams,rows=threads.get(q.get('path'))||[];
  const page=Number(q.get('page')),size=Number(q.get('pageSize'));
  const sorted=q.get('sortBy')==='insertedAt_desc'?[...rows].reverse():rows;
  return Response.json({errno:0,data:{page,totalPages:Math.ceil(rows.length/size),count:rows.length,data:sorted.slice((page-1)*size,page*size)}});
 }});
 const session=async()=>(await service(new Request(origin+'/api/notifications?operation=session'))).headers.get('set-cookie').split(';')[0];
 async function submit(cookie,url,nick,pid){
  const data=await bridge(new Request(origin+'/api/community',{method:'POST',headers:{origin,cookie,'content-type':'application/json'},
    body:JSON.stringify({url,nick,pid,comment:'一条评论',mail:'omit',link:'omit',user_id:42})}));
  assert.equal(data.status,200);
  return (await data.json()).data.nick;
 }
 async function read(path,sortBy='insertedAt_desc',page=1,size=10){
  const query=new URLSearchParams({operation:'comments',path,page,pageSize:size,sortBy});
  const reply=await bridge(new Request(origin+'/api/community?'+query));
  assert.equal(reply.status,200);
  return (await reply.json()).data.data;
 }
 return {threads,posts,service,session,submit,read,requests,docs};
}
test('anonymous numbering belongs to the discussion and browser, including replies, never to the display name',async()=>{
 const f=fixture(),a=await f.session(),b=await f.session();
 assert.equal(await f.submit(a,first,'匿名'),'匿名用户1');
 assert.equal(await f.submit(a,first,'小禾'),'小禾');
 assert.equal(await f.submit(b,first,''),'匿名用户2');
 assert.equal(await f.submit(a,first,legacy,101),'匿名用户1');
 assert.equal(await f.submit(b,second,'Anonymous'),'匿名用户1');
 assert.equal(await f.submit(a,second,undefined),'匿名用户2');
 assert.equal(await f.submit(b,'/feedback/','匿名用户9'),'匿名用户1');
 assert.ok(f.posts.every(row=>!row.mail&&!row.link&&!row.user_id));
 assert.equal(f.requests.filter(x=>x.options.method!=='POST').length,3);
 assert.doesNotMatch(JSON.stringify([...f.docs]),/archive_notice|0123456789ab/);
});
test('concurrent first comments reserve distinct, stable numbers',async()=>{
 const f=fixture(),a=await f.session(),b=await f.session();
 const results=await Promise.all([a,b,a].map(c=>f.submit(c,first,'匿名')));
 assert.equal(results[0],results[2]);
 assert.deepEqual(new Set(results),new Set(['匿名用户1','匿名用户2']));
});
test('old comments, nested replies, and reply targets use the same numbers across sorting and paging',async()=>{
 const f=fixture(),a=await f.session(),b=await f.session();
 const rows=[comment(1,legacy,{children:[comment(4,legacy,{pid:1,reply_user:{nick:legacy}}),
   comment(5,'匿名',{pid:4,reply_user:{nick:legacy}})]}),comment(2,'小禾'),comment(3,'匿名'),comment(6,'匿名用户4')];
 f.threads.set(first,rows);
 await f.service.bind(a,{path:first,id:'1'});
 const all=await f.read(first);
 assert.deepEqual(all.map(c=>c.nick),['匿名用户4','匿名用户2','小禾','匿名用户1']);
 const children=all.at(-1).children;
 assert.deepEqual(children.map(c=>c.nick),['匿名用户1','匿名用户3']);
 assert.equal(children[1].reply_user.nick,'匿名用户1');
 assert.equal((await f.read(first,'insertedAt_asc',2,2))[0].nick,'匿名用户2');
 assert.equal((await f.read(first,'insertedAt_desc',2,2))[1].nick,'匿名用户1');
 assert.equal(await f.submit(a,first,''),'匿名用户1');
 assert.equal(await f.submit(b,first,''),'匿名用户5');
 rows.push(comment(7,'匿名用户1'),comment(8,'匿名用户5'));
 const refreshed=await f.read(first,'insertedAt_asc');
 assert.equal(refreshed[0].nick,'匿名用户1');
 assert.equal(refreshed.at(-2).nick,refreshed[0].nick);
 assert.equal(rows[0].nick,legacy);
});
test('old anonymous aliases and account details do not prefill the nickname input',()=>{
 const store=new Map();
 const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)};
 for(const nick of [legacy,'匿名用户2','匿名','小禾']){
  store.set('WALINE_USER_META',JSON.stringify({nick,mail:'',link:''}));
  prepareAnonymousIdentity(storage);
  const meta=JSON.parse(store.get('WALINE_USER_META'));
  assert.equal(meta.nick,nick==='小禾'?nick:'');
 }
});

test('the read-only preview normalizes a paginated legacy service without rewriting its records',async t=>{
 const {readComments}=await import('../static/js/comment-read.js');
 const rows=[comment(100,'匿名'),comment(102,legacy)];
 const requests=[];
 t.mock.method(globalThis,'fetch',async route=>{
  assert.match(route,/^\/api\/community\?/);
  const history=route.includes('pageSize=50');
  requests.push(route);
  return Response.json({errno:0,data:{totalPages:history?1:2,data:history?rows:[rows[1]]}});
 });
 const data=await (await readComments(waline+'/api/comment?path=%2Fposts%2F261052%2F&pageSize=1&page=2')).json();
 assert.equal(data.data.data[0].nick,'匿名用户2');
 assert.equal(rows[1].nick,legacy);
 assert.equal(requests.length,2);
});

test('an unavailable history leaves comments readable and never exposes an old pseudonym',async()=>{
 const {labelThread}=await import('../static/js/comment-names.js');
 const data={totalPages:2,data:[comment(2,legacy),comment(3,'保留的称呼')]};
 await labelThread(data,async()=>{throw Error('unavailable')});
 assert.equal(data.data[0].nick,'匿名用户');
 assert.equal(data.data[1].nick,'保留的称呼');
});

const otherLegacy='匿名·fedcba987654';

test('hiding or restoring an early comment never renumbers another author or the target of a reply',async()=>{
 const f=fixture(),a=await f.session(),b=await f.session();
 const rows=[comment(1,legacy),comment(2,otherLegacy)];
 f.threads.set(first,rows);
 await f.service.bind(a,{path:first,id:'1'});
 await f.service.bind(b,{path:first,id:'2'});
 const page=()=>f.read(first,'insertedAt_asc');
 assert.deepEqual((await page()).map(r=>r.nick),['匿名用户1','匿名用户2']);
 const hidden=rows.shift();
 assert.equal((await page())[0].nick,'匿名用户2');
 assert.equal(await f.submit(b,first,''),'匿名用户2');
 assert.equal(await f.submit(a,first,''),'匿名用户1');
 rows.push(comment(3,'匿名用户2',{pid:1,reply_user:{nick:legacy}}));
 assert.equal((await page())[1].reply_user.nick,'匿名用户1');
 rows.unshift(hidden);
 assert.deepEqual((await page()).map(r=>r.nick),['匿名用户1','匿名用户2','匿名用户2']);
 assert.doesNotMatch(JSON.stringify([...f.docs]),/0123456789ab|fedcba987654|archive_notice/);
});

test('first post persists old assignments even when the writer inherits a number',async()=>{
 const f=fixture(),a=await f.session();
 const rows=[comment(1,legacy),comment(2,otherLegacy),comment(3,'匿名')];
 f.threads.set(first,rows);
 await f.service.bind(a,{path:first,id:'2'});
 assert.equal(await f.submit(a,first,''),'匿名用户2');
 rows.shift();
 assert.deepEqual((await f.read(first,'insertedAt_asc')).map(r=>r.nick),['匿名用户2','匿名用户3']);
 rows.push(comment(4,'匿名'));
 assert.equal((await f.read(first))[0].nick,'匿名用户4');
});

test('inherit a legacy number from a later verified reply, never from a nickname shared by two browsers',async()=>{
 const f=fixture(),a=await f.session(),b=await f.session();
 const rows=[comment(1,legacy,{children:[comment(2,legacy)]})];
 f.threads.set(first,rows);
 await f.service.bind(a,{path:first,id:'2'});
 assert.equal(await f.submit(a,first,''),'匿名用户1');
 f.threads.set(second,[comment(3,legacy),comment(4,legacy)]);
 await f.service.bind(a,{path:second,id:'3'});
 await f.service.bind(b,{path:second,id:'4'});
 const names=await Promise.all([a,b].map(cookie=>f.submit(cookie,second,'')));
 assert.deepEqual(new Set(names),new Set(['匿名用户2','匿名用户3']));
});

test('an existing numbered nickname reserves its slot before the first legacy assignment',async()=>{
 const f=fixture(),a=await f.session();
 f.threads.set(first,[comment(1,legacy),comment(2,'匿名用户1')]);
 assert.deepEqual((await f.read(first,'insertedAt_asc')).map(r=>r.nick),['匿名用户2','匿名用户1']);
 assert.equal(await f.submit(a,first,''),'匿名用户3');
});

test('a failed history lookup stays unnumbered in the browser without a second history request',async t=>{
 const {readComments}=await import('../static/js/comment-read.js');
 const f=fixture();
 const upstream=[];
 const bridge=createCommentBridge({origin,waline,service:f.service,fetch:async url=>{
  upstream.push(url);
  if(upstream.length>1)throw Error('history unavailable');
  return Response.json({errno:0,data:{totalPages:2,data:[comment(1,legacy),comment(2,legacy)]}});
 }});
 let reads=0;
 t.mock.method(globalThis,'fetch',async route=>{
  reads++;
  if(reads>1)return Response.json({errno:0,data:{totalPages:1,data:[comment(1,'匿名用户'),comment(2,'匿名用户')]}});
  return bridge(new Request(origin+route));
 });
 const {data}=await (await readComments(waline+'/api/comment?path='+first+'&pageSize=2&page=1')).json();
 assert.deepEqual(data.data.map(c=>c.nick),['匿名用户','匿名用户']);
 assert.equal(reads,1);
 assert.equal(upstream.length,2);
});

test('the contact page accepts a comment, binds it, and links the reply notification back to the same page',async()=>{
 const {safeNoticeURL}=await import('../static/js/notification-state.js');
 const {validPath}=await import('../notifications/service.mjs');
 const f=fixture(),a=await f.session(),b=await f.session(),path='/submission-guidelines/';
 assert.equal(await f.submit(a,path,''),'匿名用户1');
 assert.equal(await f.service.owns(a,{path,id:'101'}),true);
 assert.equal(await f.submit(b,path,'',101),'匿名用户2');
 const inbox=await (await f.service(new Request(origin+'/api/notifications',{headers:{cookie:a}}))).json();
 assert.equal(inbox.unread,1);
 assert.equal(safeNoticeURL(inbox.items[0].href),path+'#comments');
 for(const invalid of [path+'nested/',path+'?x=1','/'+path,'/rules/','/submission-guidelines']){
  assert.equal(validPath(invalid),false);
  assert.equal(safeNoticeURL(invalid+'#comments'),null);
 }
});

test('a restored reply with the only verified owner can reclaim a previously unbound number',async()=>{
 const f=fixture(),a=await f.session();
 const rows=[comment(1,legacy)];
 f.threads.set(first,rows);
 assert.equal((await f.read(first))[0].nick,'匿名用户1');
 await f.service.bind(a,{path:first,id:'2'});
 rows[0].children=[comment(2,legacy)];
 assert.equal((await f.read(first))[0].children[0].nick,'匿名用户1');
 assert.equal(await f.submit(a,first,''),'匿名用户1');
});

test('restoring a different browser with the same old nickname cannot merge the two owners',async()=>{
 const f=fixture(),a=await f.session(),b=await f.session();
 const rows=[comment(1,legacy)];
 f.threads.set(first,rows);
 await f.service.bind(a,{path:first,id:'1'});
 await f.read(first);
 await f.service.bind(b,{path:first,id:'2'});
 rows.splice(0,1,comment(2,legacy));
 await f.read(first);
 assert.deepEqual(new Set(await Promise.all([a,b].map(c=>f.submit(c,first,'')))),
  new Set(['匿名用户2','匿名用户3']));
});

test('a partial history cannot become a permanent number directory',async()=>{
 const {collectHistory}=await import('../static/js/comment-names.js');
 for(const missing of [2,3]){
  await assert.rejects(collectHistory(async page=>({errno:0,data:{page,totalPages:3,
   data:page===missing?[]:[comment(page,legacy)]}})));
 }
 assert.deepEqual(await collectHistory(async()=>({errno:0,data:{totalPages:0,data:[]}})),[]);
});

test('a previous server without the response marker may already have returned anonymous placeholders',async t=>{
 const {readComments}=await import('../static/js/comment-read.js');
 const rows=[comment(100,'匿名用户'),comment(102,'匿名用户')];
 t.mock.method(globalThis,'fetch',async()=>Response.json({errno:0,data:{totalPages:1,data:rows}}));
 const {data}=await (await readComments(waline+'/api/comment?path='+first)).json();
 assert.deepEqual(data.data.map(c=>c.nick),['匿名用户','匿名用户']);
});
