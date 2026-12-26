import test from 'node:test';import assert from 'node:assert/strict';
import {createNotificationService,signEvent} from '../notifications/service.mjs';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const origin='https://example.test',secret='s'.repeat(64),eventSecret='e'.repeat(64);
function fixture(){const objects=new Map();let revision=0;const store={async read(k){return objects.has(k)?structuredClone(objects.get(k)):null},async write(k,value,etag){if((objects.get(k)?.etag??null)!==etag)return false;objects.set(k,{value:structuredClone(value),etag:String(++revision)});return true;}};return {store,objects,service:createNotificationService({store,secret,eventSecret,origin})};}
async function session(service){const r=await service(new Request(origin+'/api/notifications?operation=session'));assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0];}
const req=(cookie,method='GET',body)=>new Request(origin+'/api/notifications',{method,headers:{cookie,origin,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
async function event(f,payload){const timestamp=String(Date.now());return f.service(new Request(origin+'/api/notifications?operation=event',{method:'POST',headers:{'content-type':'application/json','x-notification-time':timestamp,'x-notification-signature':signEvent(eventSecret,timestamp,payload)},body:JSON.stringify(payload)}));}
test('disabled configuration performs no writes',async()=>{let writes=0;const s=createNotificationService({store:{write(){writes++}},secret:'',eventSecret,origin});assert.equal((await s(new Request(origin+'/api/notifications'))).status,503);assert.equal(writes,0)});
test('forged cookie is rejected',async()=>{const f=fixture();assert.equal((await f.service(req('archive_notice=forged'))).status,401)});
test('cross origin marking rejected',async()=>{const f=fixture(),cookie=await session(f.service);const r=await f.service(new Request(origin+'/api/notifications',{method:'PATCH',headers:{cookie,origin:'https://evil.test','content-type':'application/json'},body:'{"through":1}'}));assert.equal(r.status,403)});
test('signed events use parent owner and are deduplicated and isolated',async()=>{const f=fixture(),cookie=await session(f.service),other=await session(f.service);await f.service.bind(cookie,{id:'10',path:'/posts/261041/'});const payload={id:'reply-20',commentId:'20',parentId:'10',path:'/posts/261041/',text:'合成回复',title:'评论收到回复'};assert.equal((await event(f,payload)).status,200);assert.equal((await event(f,payload)).status,200);const box=await(await f.service(req(cookie))).json();assert.equal(box.unread,1);assert.equal(box.items.length,1);assert.equal((await(await f.service(req(other))).json()).unread,0);assert.equal(box.items[0].message,'合成回复');assert.equal((await f.service(req(cookie,'PATCH',{through:box.through}))).status,200);assert.equal((await(await f.service(req(cookie))).json()).unread,0)});
test('untrusted, expired and mismatched events rejected',async()=>{const f=fixture();for(const time of [String(Date.now()),'1']){const r=await f.service(new Request(origin+'/api/notifications?operation=event',{method:'POST',headers:{'content-type':'application/json','x-notification-time':time,'x-notification-signature':'0'.repeat(64)},body:'{}'}));assert.equal(r.status,401)}});
test('binding cannot overwrite a different recipient',async()=>{const f=fixture(),a=await session(f.service),b=await session(f.service);await f.service.bind(a,{id:'1',path:'/posts/261041/'});await assert.rejects(()=>f.service.bind(b,{id:'1',path:'/posts/261041/'}))});
test('storage failure returns unavailable not empty inbox',async()=>{const f=fixture(),cookie=await session(f.service);f.store.read=async()=>{throw Error('private diagnostic')};const r=await f.service(req(cookie));assert.equal(r.status,503);assert.ok(!(await r.text()).includes('private diagnostic'))});
test('unsafe paths rejected',async()=>{const f=fixture(),c=await session(f.service);for(const path of ['//evil.test/','/posts/a/?token=bad','/admin/','/posts/../private/'])await assert.rejects(()=>f.service.bind(c,{id:'1',path}))});
test('read-through does not mark arrivals after displayed upper bound',async()=>{const f=fixture(),cookie=await session(f.service);await f.service.bind(cookie,{id:'p',path:'/posts/261041/'});const e=n=>({id:'event'+n,commentId:'reply'+n,parentId:'p',path:'/posts/261041/',text:'合成消息'});await event(f,e(1));const before=await(await f.service(req(cookie))).json();await event(f,e(2));await f.service(req(cookie,'PATCH',{through:before.through}));const after=await(await f.service(req(cookie))).json();assert.equal(after.unread,1);assert.equal(after.items[0].read,false)});
test('validly signed old events are still rejected',async()=>{const f=fixture(),time=String(Date.now()-600000),payload={id:'old'};const r=await f.service(new Request(origin+'/api/notifications?operation=event',{method:'POST',headers:{'x-notification-time':time,'x-notification-signature':signEvent(eventSecret,time,payload)},body:JSON.stringify(payload)}));assert.equal(r.status,401)});
test('parallel duplicate events yield a single inbox message',async()=>{const f=fixture(),cookie=await session(f.service);await f.service.bind(cookie,{id:'p',path:'/feedback/posts/261041/'});const payload={id:'reply-one',commentId:'r',parentId:'p',path:'/feedback/posts/261041/',text:'合成申报回应'};const results=await Promise.all([event(f,payload),event(f,payload),event(f,payload)]);assert.ok(results.every(r=>r.status===200));const box=await(await f.service(req(cookie))).json();assert.equal(box.items.length,1);assert.equal(box.items[0].kind,'report-reply');assert.equal(box.items[0].href,'/#report-'+encodeURIComponent(JSON.stringify(['/posts/261041/','r'])))});
test('event for different parent path cannot route a message',async()=>{const f=fixture(),cookie=await session(f.service);await f.service.bind(cookie,{id:'p',path:'/posts/261041/'});await event(f,{id:'wrong-path',commentId:'r',parentId:'p',path:'/news/262007/',text:'合成'});assert.equal((await(await f.service(req(cookie))).json()).unread,0)});

test('one address is issued a bounded number of identities and figure pages are valid comment paths',async()=>{
  const f=fixture();
  const ask=()=>f.service(new Request(origin+'/api/notifications?operation=session'),'1.2.3.4');
  for(let i=0;i<10;i++)assert.equal((await ask()).status,200);
  const refused=await ask();assert.equal(refused.status,429);assert.equal(refused.headers.get('set-cookie'),null);
  assert.ok([...f.objects.keys()].every(key=>!key.includes('1.2.3.4')));
  // An existing identity is still recognised, and another address is unaffected.
  const cookie=await session(f.service);
  assert.equal((await f.service(new Request(origin+'/api/notifications?operation=session',{headers:{cookie}}),'1.2.3.4')).status,200);
  assert.equal((await f.service(new Request(origin+'/api/notifications?operation=session'),'5.6.7.8')).status,200);
  const {validPath}=await import('../notifications/service.mjs');
  assert.equal(validPath('/figures/263001/'),true);assert.equal(validPath('/figures/../posts/1/'),false);assert.equal(validPath('/admin/'),false);
});
test('reads from one address are bounded per instance without touching storage',async()=>{
  const f=fixture(),cookie=await session(f.service);let reads=0;const read=f.store.read;f.store.read=async key=>{reads++;return read(key);};
  let limited=0;for(let i=0;i<70;i++)if((await f.service(req(cookie),'9.9.9.9')).status===429)limited++;
  assert.equal(limited,10);assert.equal(reads,60);
});

test('report editing requires the original browser and exact report path', async()=>{
  const {createCommentBridge}=await import('../notifications/comments.mjs');
  const f=fixture(),owner=await session(f.service),other=await session(f.service);
  const path='/feedback/posts/261041/';
  await f.service.bind(owner,{id:'report-1',path});
  await f.service.bind(owner,{id:'comment-2',path:'/posts/261041/'});
  let calls=0;
  const bridge=createCommentBridge({...f,origin,waline:'https://waline.example/',reportEditToken:'test-upstream-token',fetch:async(url,options)=>{
    calls++;
    assert.equal(url,'https://waline.example/api/comment/report-1?lang=zh-CN');
    assert.equal(options.method,'PUT');
    assert.equal(options.headers.authorization,'Bearer test-upstream-token');
    assert.deepEqual(JSON.parse(options.body),{comment:'修正后的说明',turnstile:'challenge'});
    return Response.json({errno:0,data:{objectId:'report-1'}});
  }});
  const change=(cookie,id,url,source=origin)=>bridge(new Request(origin+'/api/community?operation=report-edit',{
    method:'PATCH',headers:{cookie,origin:source,'content-type':'application/json'},
    body:JSON.stringify({id,url,comment:'修正后的说明',turnstile:'challenge',nick:'忽略昵称'}),
  }));
  assert.equal((await change(other,'report-1',path)).status,403);
  assert.equal((await change(owner,'report-1','/feedback/')).status,403);
  assert.equal((await change(owner,'comment-2','/posts/261041/')).status,400);
  assert.equal((await change(owner,'report-1',path,'https://other.example')).status,403);
  assert.equal(calls,0);
  const ownership=await bridge(new Request(origin+'/api/community?operation=report-ownership',{
    method:'POST',headers:{cookie:owner,origin,'content-type':'application/json'},
    body:JSON.stringify([{id:'report-1',path},{id:'unknown',path}]),
  }));
  assert.deepEqual((await ownership.json()).data,[true,false]);
  const edited=await change(owner,'report-1',path);
  assert.equal(edited.status,200);
  assert.equal(calls,1);
  assert.deepEqual(await edited.json(),{errno:0});
});

test('reply binding and approved callback can arrive in either order without self notices', async () => {
  for (const order of ['event', 'bind', 'race']) {
    const f=fixture(), cookie=await session(f.service), other=await session(f.service), path='/posts/261041/';
    await f.service.bind(cookie,{id:'10',path});
    for (const [id,author] of [['20',cookie],['30',other]]) {
      const send=()=>event(f,{id:'reply-'+id,commentId:id,parentId:'10',path,text:'回复'});
      const bind=()=>f.service.bind(author,{id,path});
      if(order==='event'){await send();await bind();}
      if(order==='bind'){await bind();await send();}
      if(order==='race')await Promise.all([bind(),send()]);
      await send();
      const box=await (await f.service(req(cookie))).json();
      assert.equal(box.unread,author===cookie?0:1,order);
      assert.equal(box.items.length,box.unread);
      assert.ok(box.items.every(item=>!('childKey' in item)));
    }
  }
});

test('a full inbox of long Chinese messages remains readable, including legacy data over 1 MB',async()=>{
  const {createNotificationStore}=await import('../notifications/storage.mjs');
  const objects=new Map();
  const store=createNotificationStore({async send({input:{Key,Body}}){
    if(Body!==undefined){objects.set(Key,Body);return {};}
    if(!objects.has(Key))throw Object.assign(Error(),{name:'NoSuchKey'});
    const text=objects.get(Key);
    return {ContentLength:Buffer.byteLength(text),ETag:'v1',Body:{transformToString:async()=>text}};
  }},'test');
  const service=createNotificationService({store,origin,secret,eventSecret});
  const cookie=await session(service),key='inboxes/'+service.identity(cookie),path='/posts/261040/';
  await service.bind(cookie,{id:'p',path});
  const items=Array.from({length:499},(_,i)=>({id:i+1,message:'文'.repeat(600),read:false,
    kind:'comment-reply',time:Date.now(),eventId:'x'.repeat(64),childKey:'y'.repeat(64),title:'你的评论有新回复',href:path+'#comments'}));
  const legacy=JSON.stringify({seq:499,items});
  assert.ok(Buffer.byteLength(legacy)>1000000);
  objects.set('notifications/v1/'+key,legacy);
  await service.event({id:'reply-500',parentId:'p',commentId:'500',path,text:'字'.repeat(600)});
  const box=await (await service(req(cookie))).json();
  assert.equal(box.unread,500);
  assert.equal(box.items[0].message,'字'.repeat(600));
  assert.equal((await service(req(cookie,'PATCH',{through:500}))).status,200);
  assert.equal((await (await service(req(cookie))).json()).unread,0);
  await assert.rejects(store.write(key,{message:'文'.repeat(1500000)},null),/too large/);
  assert.equal((await store.read(key)).value.seq,500);
  await assert.rejects(store.write('bindings/1',{message:'文'.repeat(400000)},null),/too large/);
});

test('refresh retains the opened history through its oldest ID even after a large new page arrives',async()=>{
  const f=fixture(),cookie=await session(f.service);
  const fill=seq=>f.objects.set('inboxes/'+f.service.identity(cookie),{etag:'v1',value:{
    seq,items:Array.from({length:seq},(_,i)=>({id:i+1,message:'收到',read:false}))}});
  const get=async q=>f.service(new Request(origin+'/api/notifications'+q,{headers:{cookie}}));
  fill(65);
  const first=await (await get('')).json();
  const more=await (await get('?before='+first.nextCursor)).json();
  assert.equal(more.nextCursor,26);
  fill(92);
  const refreshed=await (await get('?since='+more.nextCursor)).json();
  assert.deepEqual(refreshed.items.map(item=>item.id),Array.from({length:67},(_,i)=>92-i));
  assert.equal(refreshed.nextCursor,26);
  assert.equal((await (await get('?before=26')).json()).items[0].id,25);
  assert.equal((await get('?since=0')).status,400);
  assert.equal((await get('?since=1&before=2')).status,400);
});

test('loading older notifications never marks an unseen new reply as read',async()=>{
  const f=fixture(),cookie=await session(f.service);
  const key='inboxes/'+f.service.identity(cookie);
  const fill=seq=>f.objects.set(key,{etag:'v1',value:{
    seq,items:Array.from({length:seq},(_,i)=>({id:i+1,message:'收到',read:false}))}});
  const api=async query=>(await f.service(new Request(origin+'/api/notifications'+query,{headers:{cookie}}))).json();
  const source=await readFile(new URL('../static/js/notifications.js',import.meta.url),'utf8');
  const inbox=source.slice(source.indexOf('let historyOpen='),source.indexOf('async function refresh('));
  const browser={api,personal:{items:[]},scope:'',nextCursor:null,personalReady:false};
  const readInbox=runInNewContext(inbox+'\nreadInbox',browser);
  fill(40);
  await readInbox();
  fill(41);
  await readInbox(browser.nextCursor);
  assert.equal(browser.personal.items[0].id,40);
  assert.equal(browser.personal.items.at(-1).id,1);
  await f.service(req(cookie,'PATCH',{through:browser.personal.through}));
  await readInbox();
  assert.equal(browser.personal.through,41);
  assert.equal(browser.personal.items[0].id,41);
  assert.equal(browser.personal.items[0].read,false);
  assert.equal(browser.personal.unread,1);
});
