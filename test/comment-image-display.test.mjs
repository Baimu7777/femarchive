import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import handler from '../api/comment-images.mjs';
import {mountCommentControls} from '../static/js/comment-ui.js';

const path='/library/image/upload/v1784010020/comment-attachments/fe9e578c-6b18-4431-a907-9c057977218f.webp';
const imageURL='https://res.cloudinary.com'+path;
const fallback='/api/comment-images?attachment='+encodeURIComponent(path);
const site='https://archive.test';

function environment(t) {
  const prev=process.env;
  process.env={...prev,COMMENT_IMAGES_ENABLED:'true',COMMENT_IMAGES_CLOUD_NAME:'library',
    COMMENT_IMAGES_TURNSTILE_SECRET:'unused',COMMENT_IMAGES_API_KEY:'unused',
    COMMENT_IMAGES_API_SECRET:'unused'};
  t.after(()=>{process.env=prev;});
}

async function readImage(url) {
  const req={method:'GET',url,headers:{host:'archive.test',referer:site+'/posts/1/',cookie:'never forward'}};
  const res={headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v;},end(body){this.body=body;}};
  await handler(req,res);
  return res;
}

test('the fallback reads a single uploaded image, strips visitor headers and returns a decodable JPEG',async t=>{
  environment(t);
  const image=await sharp({create:{width:4,height:5,channels:3,background:'white'}}).webp().toBuffer();
  const urls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    urls.push([String(url),options.redirect,options.headers]);
    return new Response(image,{headers:{'content-type':'image/webp'}});
  });
  const res=await readImage(fallback);
  assert.equal(res.statusCode,200);
  assert.deepEqual(urls,[[imageURL,'error',undefined]]);
  assert.equal(res.headers['content-type'],'image/jpeg');
  const meta=await sharp(res.body).metadata();
  assert.deepEqual([meta.format,meta.width,meta.height],['jpeg',4,5]);
  assert.equal(res.headers['cross-origin-resource-policy'],'same-origin');
});

test('the fallback never fetches a supplied host, path traversal, transformations or another account',async t=>{
  environment(t);
  let requests=0;
  t.mock.method(globalThis,'fetch',async()=>{requests++;throw Error('unexpected external request');});
  for(const other of ['https://example.org/x.webp',path.replace('/library/','/elsewhere/'),
      path.replace('/v1784010020/','/w_800/'),path.replace('comment-attachments','../comment-attachments'),
      path+'?redirect=1',path.replace('.webp','.svg'),path.replace('fe9e578c','not-an-id'),path+'\n']){
    const res=await readImage('/api/comment-images?attachment='+encodeURIComponent(other));
    assert.equal(res.statusCode,404);
  }
  assert.equal(requests,0);
});

test('failed deliveries and unexpected formats are not cached as images',async t=>{
  environment(t);
  const replies=[Response.redirect('https://other.test/'),new Response('<html>no</html>'),
    new Response('not a WebP',{headers:{'content-type':'image/webp'}}),
    new Response('too big',{headers:{'content-type':'image/webp','content-length':'100000000'}})];
  t.mock.method(globalThis,'fetch',async()=>replies.shift());
  for(let i=0;i<4;i++) {
    const res=await readImage(fallback);
    assert.equal(res.statusCode,502);
    assert.ok(!res.headers['content-type']?.startsWith('image/'));
    assert.match(res.headers['cache-control'],/no-store/);
  }
});

test('a broken comment image tries the library once, offers manual retry and keeps working images untouched',t=>{
  const root=new EventTarget();
  const mockImage=(src,loaded)=>Object.assign(new EventTarget(),{
    src,complete:true,naturalWidth:loaded?10:0,
    getAttribute(k){return this[k]},matches(sel){return sel.includes('img');},
    after(node){this.button=node;},
  });
  const bad=mockImage(imageURL,false),good=mockImage(imageURL,true),other=mockImage('https://example.org/other.webp',false);
  root.querySelector=()=>null;
  root.querySelectorAll=sel=>sel.includes('img')?[bad,good,other]:[];
  const callbacks={};
  root.addEventListener=(event,listener)=>{callbacks[event]=listener;};
  globalThis.MutationObserver=class {observe(){}disconnect(){}};
  globalThis.document={createElement:()=>({remove(){this.detached=true;}})};
  t.after(()=>{delete globalThis.document;delete globalThis.MutationObserver;});
  const unmount=mountCommentControls(root);
  assert.equal(bad.src,fallback);
  assert.equal(good.src,imageURL);
  assert.equal(other.src,'https://example.org/other.webp');
  callbacks.error({target:bad});
  assert.ok(bad.hidden);
  assert.match(bad.button.textContent,/重试/);
  bad.button.onclick({preventDefault(){},stopPropagation(){}});
  assert.equal(bad.src,imageURL);
  assert.ok(!bad.hidden);
  callbacks.error({target:good});
  assert.equal(good.src,fallback);
  unmount();
});
