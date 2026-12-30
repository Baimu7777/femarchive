import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommentBridge} from '../notifications/comments.mjs';
import {visibleRows} from '../notifications/comment-moderation.mjs';
import {configuredNotifications} from '../notifications/config.mjs';

function fixture(){
  const records=new Map(),posts=[];
  let time=0,version=0;
  const store={
    read:async k=>structuredClone(records.get(k)),
    write:async(k,v,etag)=>{
      if((records.get(k)?.etag??null)!==etag)return false;
      records.set(k,{value:structuredClone(v),etag:String(++version)});
      return true;
    },
  };
  const origin='https://example.test';
  const send=(comment,i,{owner='visitor',ip='192.0.2.1',path='/posts/1/',token='proof-'+i}={})=>{
    const bridge=createCommentBridge({
      origin,waline:'https://comments.test',secret:'s'.repeat(64),store,
      now:()=>time,guardSubmissions:true,service:{identity:()=>owner,bind:async()=>{}},
      fetch:async(url,options)=>{
        posts.push(JSON.parse(options.body));
        return Response.json({errno:0,data:{objectId:posts.length,status:'approved'}});
      }
    });
    return bridge(new Request(origin+'/api/community',{method:'POST',
      headers:{origin,'content-type':'application/json'},
      body:JSON.stringify({comment,url:path,nick:'读者',turnstile:token,status:'approved',user_id:12,sticky:true}),
    }),ip).then(r=>r.status);
  };
  return {send,posts,records,advance:ms=>{time+=ms;}};
}

test('production submission config always enables the guard',()=>{
  const env={NOTIFICATIONS_ENABLED:'true',NOTIFICATIONS_WALINE_ORIGIN:'https://comments.test',NOTIFICATIONS_SECRET:'s'.repeat(64),
    NOTIFICATIONS_EVENT_SECRET:'e'.repeat(64),NOTIFICATIONS_ORIGIN:'https://example.test',
    NOTIFICATIONS_R2_ENDPOINT:'https://example.r2.cloudflarestorage.com',
    NOTIFICATIONS_R2_BUCKET:'test',NOTIFICATIONS_R2_ACCESS_KEY_ID:'test',
    NOTIFICATIONS_R2_SECRET_ACCESS_KEY:'test'};
  assert.equal(configuredNotifications(env).guardSubmissions,true);
});
test('fifty concurrent copies in different discussions forward only once',async()=>{
  const f=fixture();
  const codes=await Promise.all(Array.from({length:50},(_,i)=>f.send('这是一段合成的跨页面重复留言内容',i,
    {owner:'visitor'+i,ip:'192.0.2.'+(i+1),path:'/posts/'+(i+1)+'/'})));
  assert.equal(codes.filter(s=>s===200).length,1);
  assert.equal(codes.filter(s=>s===429).length,49);
  assert.equal(f.posts.length,1);
  assert.deepEqual(Object.keys(f.posts[0]).sort(),['comment','nick','turnstile','url']);
  assert.doesNotMatch(JSON.stringify([...f.records]),/192\.0\.2\.|visitor|proof-|重复留言/);
});
test('IP and browser limits apply independently across instances and minute boundaries',async()=>{
  for(const same of ['owner','ip']){
    const f=fixture();
    f.advance(59800);
    const send=i=>f.send('内容'+i,i,same==='ip'?{owner:'reader'+i}:{ip:'192.0.2.'+(i+1)});
    for(let i=0;i<3;i++)assert.equal(await send(i),200);
    f.advance(300);
    assert.equal(await send(3),429);
    f.advance(60000);
    assert.equal(await send(4),200);
  }
});
test('hourly ceiling and expiry',async()=>{
  const f=fixture();
  for(let i=0;i<15;i++){
    assert.equal(await f.send('分开提交'+i,i),200);
    f.advance(65000);
  }
  assert.equal(await f.send('达到上限',16),429);
  f.advance(3600000);
  assert.equal(await f.send('恢复正常',17),200);
});
test('blank and reused challenges are denied before forwarding',async()=>{
  const f=fixture();
  assert.equal(await f.send('测试',0,{token:' '}),400);
  assert.equal(await f.send('测试',1),200);
  assert.equal(await f.send('另一条',1,{owner:'another',ip:null}),429);
  assert.equal(f.posts.length,1);
});
test('short replies from different readers remain independent and attachments are deduplicated',async()=>{
  const f=fixture();
  assert.equal(await f.send('谢谢',1),200);
  assert.equal(await f.send('谢谢',2,{owner:'other'}),200);
  f.advance(60000);
  const img='![图片](https://res.cloudinary.com/example/image/upload/test.webp)';
  assert.equal(await f.send('一'+img,3),200);
  assert.equal(await f.send('二'+img,4,{owner:'other'}),429);
  f.advance(60001);
  assert.equal(await f.send('二'+img,5,{owner:'other'}),200);
});
test('unrelated content is retained including normal nested replies and edited comments',()=>{
  const rows=[{objectId:289,comment:'正常评论',children:[{comment:'正常回复'}]}];
  assert.deepEqual(visibleRows(rows),rows);
});
