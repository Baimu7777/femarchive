import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createCommentBridge} from '../notifications/comments.mjs';
import {submitComment} from '../static/js/notification-transport.js';
import community from '../api/community.mjs';

const origin = 'https://archive.test';
const path = '/lexicon/aa01-beef/';
function bridge() {
  return createCommentBridge({
    origin, waline:'https://waline.test',
    service:{identity:()=> 'test', bind:async()=>{}},
    store:{read:async()=>null, write:async()=>true},
    fetch:async()=>Response.json({errno:0,data:{objectId:1}}),
  });
}
function post(comment) {
  return new Request(origin+'/api/community', {
    method:'POST', headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({url:path,comment}),
  });
}

test('extending a full comment with an image reports size, not a format or verification failure',async()=>{
  const send=bridge();
  assert.equal((await send(post('a'.repeat(10000)))).status,200);
  const r=await send(post('a'.repeat(9999)+'\n\n![评论图片](https://example.org/a.png)'));
  assert.equal(r.status,413);
  const {errmsg}=await r.json();
  assert.doesNotMatch(errmsg,/字符|字节/);
  assert.match(errmsg,/分段/);
});

test('a large Chinese draft is refused before session allocation and never sent',async t=>{
  globalThis.document={body:{dataset:{notificationBridge:'true'}}};
  globalThis.localStorage={setItem(){}};
  t.after(()=>{delete globalThis.document;delete globalThis.localStorage;});
  let requests=0;
  t.mock.method(globalThis,'fetch',async()=>{requests++;return Response.json({errno:0});});
  await assert.rejects(submitComment('/api/comment',{method:'POST',body:JSON.stringify({
    comment:'女'.repeat(6500),turnstile:'x'.repeat(1000),url:path
  })}),/过长|太长|分段/);
  assert.equal(requests,0);
});

test('the live handler distinguishes the byte ceiling from a service outage',async t=>{
  const env={
    NOTIFICATIONS_ENABLED:'true', NOTIFICATIONS_SECRET:'a'.repeat(64),NOTIFICATIONS_EVENT_SECRET:'b'.repeat(64),
    NOTIFICATIONS_ORIGIN:origin,NOTIFICATIONS_R2_ENDPOINT:'https://test.r2.cloudflarestorage.com',
    NOTIFICATIONS_R2_BUCKET:'test-notifications',NOTIFICATIONS_R2_ACCESS_KEY_ID:'test-key',
    NOTIFICATIONS_R2_SECRET_ACCESS_KEY:'test-secret',NOTIFICATIONS_WALINE_ORIGIN:'https://waline.test',
  };
  const prev=process.env; process.env={...prev,...env};
  t.after(()=>{process.env=prev;});
  for(const raw of [true,false]){
    const body=JSON.stringify({comment:'中'.repeat(7000),url:path});
    const req={method:'POST',headers:{host:'archive.test',origin,'content-type':'application/json'},
      url:'/api/community',body:raw?undefined:JSON.parse(body),
      async *[Symbol.asyncIterator](){yield Buffer.from(body);}
    };
    const res={setHeader(){},end(bytes){this.body=JSON.parse(bytes)}};
    await community(req,res);
    assert.equal(res.statusCode,413);
    assert.match(res.body.errmsg,/过长|太长|分段/);
  }
});

async function challenge(sequence,action='social') {
  const removed=[];
  let retries=0;
  const api={
    render(node,opts){
      queueMicrotask(()=>{
        for (const message of sequence) {
          if(message==='ok') {opts.callback('new-token');break;}
          const stop=opts['error-callback'](message);
          if (opts.retry!=='auto'||stop) break;
          retries++;
        }
      });
      return 'id';
    },
    remove:id=>removed.push(id),
  };
  const ctx=vm.createContext({
    window:{turnstile:api},setTimeout,clearTimeout,
    document:{createElement:()=>({remove(){},setAttribute(){}}),body:{append(){}}}
  });
  const code=await readFile(new URL('../static/js/turnstile-loader.js',import.meta.url),'utf8');
  vm.runInContext(code.replaceAll('export ',''),ctx);
  try {return {token:await ctx.verifyTurnstile('key',action),retries,removed};}
  catch(e){return {message:e.message,retries,removed};}
}

test('a transient frame failure can recover with one challenge retry',async()=>{
  assert.deepEqual(await challenge(['200500','ok']),{token:'new-token',retries:1,removed:['id']});
});

test('repeated failure stops, identifies the operation and includes only a safe error code',async()=>{
  const result=await challenge(['200500','200500','ok'],'comment_image');
  assert.equal(result.retries,1);
  assert.match(result.message,/图片.*200500/);
  assert.deepEqual(result.removed,['id']);
  const broken=await challenge(['110200','ok']);
  assert.equal(broken.retries,0);
  assert.match(broken.message,/域名.*110200/);
  assert.doesNotMatch((await challenge(['not-a-public-code'])).message,/not-a-public-code/);
});

test('short comments distinguish upstream validation from a length error, preserving the reference code',async()=>{
  const send=createCommentBridge({
    origin,waline:'https://waline.test',
    service:{identity:()=> 'test'},store:{read:async()=>null,write:async()=>true},
    fetch:async()=>Response.json({errno:1001,errmsg:'验证不通过'}),
  });
  const res=await send(post('谢谢分享'));
  const {errmsg}=await res.json();
  assert.match(errmsg,/评论服务.*1001/);
  assert.doesNotMatch(errmsg,/过长|分段|人机验证/);
});

test('validation widget failures tell readers which action failed and how to retry',async()=>{
  const r=await challenge(['110620']);
  assert.match(r.message,/评论.*超时.*110620/);
  const upload=await challenge(['600010','600010'],'comment_image');
  assert.match(upload.message,/图片.*验证.*600010/);
});

test('word-count reminders are advisory, with a separate warning when a draft cannot fit',async()=>{
  const {draftHint,LENGTH_HINT}=await import('../static/js/comment-limits.js');
  assert.match(LENGTH_HINT,/建议.*5500 字/);
  assert.equal(draftHint('谢谢',2),LENGTH_HINT);
  assert.match(draftHint('好'.repeat(5000),5000),/接近/);
  assert.match(draftHint('好'.repeat(5600),5600),/超过建议/);
  assert.match(draftHint('，'.repeat(6700),0),/太长/);
  assert.doesNotMatch(draftHint('嗯'.repeat(10500),10500),/字符|字节/);
});

test('the service can reject a comment for other reasons without exposing the upstream response',async()=>{
  for(const [text,status,pattern] of [
    ['Captcha failed private-test',200,/人机验证/],
    ['Comment too fast!',429,/频繁/],
    ['unexpected private-test',403,/评论服务.*拒绝/],
    ['<html>private-test</html>',502,/未确认/],
  ]){
    const send=createCommentBridge({
      origin,waline:'https://waline.test',
      service:{identity:()=> 'test'},store:{read:async()=>null,write:async()=>true},
      fetch:async()=>new Response(text.startsWith('<')?text:JSON.stringify({errno:1001,errmsg:text}),{status}),
    });
    const res=await send(post('这是一条短评'));
    assert.equal(res.status,status);
    const {errmsg}=await res.json();
    assert.match(errmsg,pattern);
    assert.doesNotMatch(errmsg,/private-test|字符|字节|分段/);
  }
});

test('a confirmed comment or report with a missed notification shows a fixed warning once and stays successful', async t=>{
  const warnings=[];
  globalThis.window={alert:message=>warnings.push(message)};
  globalThis.document={body:{dataset:{notificationBridge:'true'}}};
  globalThis.localStorage={setItem(){}};
  t.after(()=>{delete globalThis.window;delete globalThis.document;delete globalThis.localStorage;});
  let writes=0, warn=true;
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.includes('session'))return Response.json({ok:true});
    writes++;
    return Response.json({errno:0,data:{objectId:writes},...(warn?{notificationWarning:'internal diagnostic'}:{})});
  });
  const send=async url=>(await submitComment('/api/comment',{method:'POST',body:JSON.stringify({comment:'内容',url})})).json();
  assert.equal((await send(path)).data.objectId,1);
  assert.equal((await send('/feedback/')).data.objectId,2);
  warn=false;
  assert.equal((await send(path)).data.objectId,3);
  assert.equal(writes,3);
  assert.equal(warnings.length,2);
  assert.match(warnings[0],/评论已.*通知.*请勿重复/);
  assert.match(warnings[1],/申报已.*通知.*请勿重复/);
  assert.doesNotMatch(warnings.join(''),/diagnostic/);
});
