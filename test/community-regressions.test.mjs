import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommentBridge} from '../notifications/comments.mjs';
import {updatePublicState} from '../static/js/notification-state.js';
import {activeThreads} from '../static/js/download-archive.js';
import {packReport} from '../static/js/correction-anchor.js';

const origin='https://archive.example';
const path='/posts/261001/';
function fixture(data={objectId:1,status:'approved'}) {
 const records=new Map(), calls=[];
 const store={read:async key=>records.get(key),write:async(key,value)=>{records.set(key,{value});return true;}};
 const bridge=createCommentBridge({origin,waline:'https://comments.example',
  forumOrigins:['https://protected.invalid'],secret:'s'.repeat(64),reportEditToken:'test-only',store,now:()=>1000,
  service:{identity:()=> 'reader',bind:async()=>{},owns:async()=>true},
  fetch:async (url,options)=>{calls.push({url,options});return Response.json({errno:0,data});}});
 const send=(body,op='',method='POST')=>bridge(new Request(origin+'/api/community'+op,{
  method,headers:{origin,'content-type':'application/json',authorization:'Bearer test-key'},
  ...(body?{body:JSON.stringify(body)}:{})}),'192.0.2.1');
 return {records,calls,send};
}

test('checking a report edit button is bounded independently of both posting limits',async()=>{
 const {send,calls}=fixture();
 const read=()=>send([{id:'1',path:'/feedback/'}],'?operation=report-ownership');
 for(let i=0;i<20;i++)assert.equal((await read()).status,200);
 for(let i=0;i<20;i++)assert.equal((await send({url:path,comment:'短评'})).status,200);
 assert.equal((await send({url:path,comment:'额外'})).status,429);
 assert.equal(calls.length,20);
 assert.equal((await read()).status,429);
});

test('hidden entries and renamed titles reconcile after a successful complete catalog refresh',()=>{
 const post=(id,title=id)=>({id,kind:'posts',title,url:'/posts/'+id+'/'});
 let s=updatePublicState(null,[post('1')],1);
 s=updatePublicState(s,[post('1'),post('2'),post('3')],2);
 s.items.find(x=>x.id==='2').read=true;
 const fresh=updatePublicState(s,[post('1'),post('2','改名')],3);
 assert.deepEqual(fresh.items.map(x=>[x.title,x.read]),[['改名',true]]);
 assert.deepEqual(updatePublicState(s,[post('1'),null],4),s);
 assert.deepEqual(updatePublicState(s,[post('1'),post('1')],5),s);
 assert.deepEqual(updatePublicState(s,[],6),s);
});

test('invalid per-article counts trigger a real comment read without fetching confirmed empty threads',async()=>{
 for(const bad of [null,'',false,-1,0.1,'garbage']){
  const paths=['/posts/1/','/posts/2/'];
  const transport=async url=>{
   assert.equal(new URL(url).searchParams.get('type'),'count');
   return Response.json({errno:0,data:[bad,0]});
  };
  const result=await activeThreads(paths,'https://comments.example',transport,new AbortController().signal);
  assert.deepEqual([...result],[paths[0]]);
 }
});

test('block private destinations in comments, reports, quotes, edits and nicknames before forwarding',async()=>{
 const {calls,send}=fixture();
 const text='https://protected.invalid/';
 const quote={text,before:'',after:''};
 for(const comment of [text,'PROTECTED%2EINVALID','protected&#46;invalid','protected。invalid','protec\u200bted.invalid',
   'https://unlisted.feminism-nv.top/test',packReport('勘误',quote)]){
  for(const url of [path,'/feedback/']){
   const r=await send({url,comment});
   assert.equal(r.status,400);
   assert.doesNotMatch(await r.text(),/protected\.invalid/);
  }
 }
 assert.equal((await send({url:path,comment:'好',nick:text})).status,400);
 assert.equal((await send({url:'/feedback/',id:'1',comment:text},'?operation=report-edit','PATCH')).status,400);
 assert.equal((await send({url:path,comment:text},'?operation=comment-edit&id=1','PUT')).status,400);
 assert.equal(calls.length,0);
 assert.equal((await send({url:path,comment:'公开资料 https://example.org/'})).status,200);
 assert.equal(calls.length,1);
});
test('public reads remove hidden addresses including old quoted replies and keep public content',async()=>{
 const {send,calls}=fixture({totalPages:1,data:[{objectId:1,comment:'正常评论',children:[
  {objectId:2,comment:'<a href="https://protected.invalid/">数据</a>',orig:'https://protected.invalid/',link:'https://protected.invalid/'}
 ]}]});
 const r=await send(null,'?operation=comments&path=%2Ffeedback%2F&page=1&pageSize=10','GET');
 assert.equal(r.status,200);
 const data=await r.json();
 assert.equal(data.data.data[0].comment,'正常评论');
 assert.doesNotMatch(JSON.stringify(data),/protected\.invalid/);
 assert.match(data.data.data[0].children[0].comment,/隐藏/);
 assert.equal(calls.length,1);
 assert.equal(new URL(calls[0].url).origin,'https://comments.example');
 assert.equal(new URL(calls[0].url).searchParams.get('operation'),null);
});

test('a reply outside the configured list still cannot disclose an unknown site in the shared domain',async()=>{
 const {send}=fixture({totalPages:1,data:[{objectId:4,orig:'旧回复',comment:'https://unlisted.feminism-nv.top'},
   {objectId:5,comment:'<p>普通链接 https://example.org/</p>'}]});
 const response=await send(null,'?operation=comments&path=%2Fposts%2F261001%2F&pageSize=50','GET');
 const body=await response.json();
 assert.equal(response.status,200);
 assert.match(body.data.data[0].orig,/隐藏/);
 assert.match(body.data.data[1].comment,/example\.org/);
 assert.doesNotMatch(JSON.stringify(body),/unlisted/);
});
test('retired account operations cannot edit comments or forward credentials, while likes stay available',async()=>{
 const {send,calls}=fixture();
 for(const op of ['login','login-status','logout','comment-edit','comment-delete']){
  const rejected=await send({url:path,comment:'修正内容'},'?operation='+op+'&id=17',op==='login'?'POST':'PUT');
  assert.equal(rejected.status,400);
 }
 const like='?operation=comment-like&id=17';
 assert.equal((await send({comment:'编辑',like:true},like,'PUT')).status,400);
 const result=await send({like:true},like,'PUT');
 assert.equal(result.status,200);
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,'https://comments.example/api/comment/17?lang=zh-CN');
 assert.equal(calls[0].options.method,'PUT');
 assert.equal(calls[0].options.headers.authorization,undefined);
 assert.deepEqual(JSON.parse(calls[0].options.body),{like:true});
});
test('the public reader can never be pointed at an unrelated destination',async()=>{
 const {send,calls}=fixture({data:[]});
 for(const path of ['https://outside.example','/','/posts/','/posts/1/?debug=on']){
  const result=await send(null,'?operation=comments&path='+encodeURIComponent(path),'GET');
  assert.equal(result.status,400);
 }
 assert.equal(calls.length,0);
});

test('reading public comments stays filtered and independent of private inbox storage', async t=>{
 const {default:community}=await import('../api/community.mjs');
 const original=process.env;
 t.after(()=>{process.env=original;});
 process.env={NOTIFICATIONS_ENABLED:'false',NOTIFICATIONS_ORIGIN:origin,NOTIFICATIONS_WALINE_ORIGIN:'https://comments.example',
  WEBSITE_PUBLISHING_FORUM_ORIGINS:'https://protected.invalid'};
 const upstream=t.mock.method(globalThis,'fetch',async url=>{
  assert.equal(new URL(url).origin,'https://comments.example');
  return Response.json({errno:0,data:{totalPages:1,data:[{objectId:1,comment:'https://protected.invalid/'}]}});
 });
 const req={method:'GET',headers:{host:'archive.example'},url:'/api/community?operation=comments&path='+encodeURIComponent(path),body:''};
 const res={setHeader(){},end(v){this.body=v;}};
 await community(req,res);
 assert.equal(res.statusCode,200);
 assert.match(res.body,/隐藏/);
 assert.doesNotMatch(res.body,/protected\.invalid/);
 process.env.WEBSITE_PUBLISHING_FORUM_ORIGINS='invalid';
 await community(req,res);
 assert.equal(res.statusCode,503);
 assert.equal(upstream.mock.callCount(),1);
});

test('successful replies and likes do not return legacy nicknames or restricted links',async()=>{
 const alias='匿名·0123456789ab';
 const {send}=fixture({objectId:17,pid:9,nick:alias,reply_user:{nick:alias},comment:'https://protected.invalid/',children:[{objectId:18,nick:alias}]});
 for(const [body,query,method] of [[{url:path,pid:9,comment:'回复'},'','POST'],[{like:true},'?operation=comment-like&id=17','PUT']]){
  const response=await send(body,query,method);
  assert.equal(response.status,200);
  const result=await response.json();
  assert.doesNotMatch(JSON.stringify(result),/0123456789ab|protected\.invalid/);
  assert.equal(result.data.reply_user.nick,'匿名用户');
  assert.equal(result.data.nick,'匿名用户');
  assert.equal(result.data.objectId,17);
 }
});
