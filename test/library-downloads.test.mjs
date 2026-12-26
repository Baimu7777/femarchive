import test from 'node:test';
import assert from 'node:assert/strict';
import {Zip} from '../static/js/download-zip.js';
import {filterItems,changeSelection,publicThread,displayComment,assetSource,entryFile,createArchive} from '../static/js/download-archive.js';

const list=[
  {url:'/posts/1/',kind:'posts',title:'诗与歌',groups:['娴聊','诗歌']},
  {url:'/posts/2/',kind:'posts',title:'ABC',groups:['随笔']},
  {url:'/lexicon/abc/',kind:'lexicon',title:'新词',groups:['X'],aliases:['新语']},
];
test('download selection respects sections, groups and aliases and keeps other groups selected',()=>{
  const selected=new Set();
  const first=filterItems(list,'posts','诗歌','诗');
  assert.deepEqual(first,[list[0]]);
  assert.deepEqual(filterItems(list,'posts','','ａＢＣ'),[list[1]]);
  changeSelection(selected,first,true);
  changeSelection(selected,filterItems(list,'lexicon','X','新语'),true);
  assert.deepEqual([...selected],[list[0].url,list[2].url]);
  changeSelection(selected,first,false);
  assert.deepEqual([...selected],[list[2].url]);
  assert.deepEqual(filterItems(list,'lexicon','X','无关'),[]);
});
test('only public comment text, time and local floor references survive pagination',async()=>{
  const pages=[];
  const replies=await publicThread('https://example.test','/posts/1/',async (url,options)=>{
    assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
    const requestURL=new URL(url,'https://archive.example');
    assert.equal(requestURL.pathname,'/api/community');
    assert.equal(requestURL.searchParams.get('operation'),'comments');
    const page=Number(requestURL.searchParams.get('page'));
    pages.push(page);
    return Response.json({errno:0,data:{totalPages:2,data:page===1?[
      {objectId:10,nick:'private-user',mail:'private-mail',status:'approved',comment:'真好',children:[
        {objectId:11,pid:10,comment:'回复',ip:'private-ip',status:'approved'},
        {objectId:12,pid:10,comment:'private-wait',status:'waiting'},
      ]}]:[{objectId:10,comment:'真好'},{objectId:13,comment:'另一条',status:'approved'}]}});
  });
  assert.deepEqual(pages,[1,2]);assert.equal(replies.length,3);
  assert.equal(replies[1].parent,1);
  assert.doesNotMatch(JSON.stringify(replies),/private-|objectId|pid/);
  assert.doesNotMatch(displayComment('这是 https://private.example/test 以及 post@example.com'),/private|example|@/);
  await assert.rejects(publicThread('https://example.test','/posts/1/',async()=>Response.json({errno:1})));
});
test('only local content images and validated comment attachments are eligible for offline storage',()=>{
  const site='https://archive.example';
  assert.equal(assetSource('/images/a.jpg',site),'/images/a.jpg');
  assert.equal(assetSource('/allsis/media/a.webp',site),'/allsis/media/a.webp');
  for (const url of ['//external.test/img.png','/api/user','/images/../api/action.png','javascript:alert(1)','/images/inject.svg'])assert.equal(assetSource(url,site),null);
  assert.doesNotMatch(entryFile({title:'../evil:/\\',kind:'posts'},1).split('/').at(-1),/[\\/:]|^\./);
});
test('the UTF-8 ZIP has a directory, intact payload and rejects path escapes and duplicates',async()=>{
  const zip=new Zip();
  zip.add('文章/测试.html','测试内容');
  assert.throws(()=>zip.add('文章/测试.html','重复'));
  assert.throws(()=>zip.add('../a','禁止'));
  const data=new Uint8Array(await zip.finish().arrayBuffer());
  const view=new DataView(data.buffer);
  assert.equal(view.getUint32(0,true),0x04034b50);
  assert.equal(view.getUint32(data.length-22,true),0x06054b50);
  assert.equal(view.getUint16(data.length-12,true),1);
  assert.match(new TextDecoder().decode(data),/测试内容/);
});

test('the archive filters private states and never includes the reader’s session in page requests',async()=>{
  const seen=[];
  const {createArchive}=await import('../static/js/download-archive.js');
  const controller=new AbortController();
  await assert.rejects(createArchive(list,{signal:controller.signal,origin:'https://example.org',transport:async(url,opt)=>{
    seen.push(url);
    assert.equal(opt.credentials,'omit');
    controller.abort();
    throw controller.signal.reason;
  }}),{name:'AbortError'});
  assert.deepEqual(seen,['/posts/1/']);
});

test('the download links, dialog and catalog share the same destination and public scopes',async()=>{
  const {readFile}=await import('node:fs/promises');
  const template=name=>readFile(new URL('../layouts/'+name+'.html',import.meta.url),'utf8');
  for (const page of ['partials/download-entry','partials/footer','partials/release-notice','lexicon/list','allsis/list']) {
    assert.match(await template(page),/"downloads\/" \| relLangURL/);
  }
  const catalog=await template('partials/download-catalog');
  assert.match(catalog,/not \.Draft/);
  assert.match(catalog,/reading-categories\.html/);
  assert.match(catalog,/fileExists/);
  const docs=/site\.Home|文库简介|submission-guidelines|["/]rules["/]|["/]posting["/]|["/]affairs["/]/;
  assert.doesNotMatch(catalog,docs);
  assert.doesNotMatch(await template('partials/download-entry'),docs);
  assert.doesNotMatch(await template('rules/single'),/download-entry/);
  assert.doesNotMatch(catalog,/originalLink|\.RawContent|\.File\.Path/);
  const page=await template('downloads/list');
  assert.match(page,/name="comments"/);
  assert.doesNotMatch(page,/name="comments"[^>]*checked|name="reports"|申报|网站建议/);
  assert.match(page,/下载全部/);
});

test('downloads never query the feedback board even with an old selection or a misassigned thread',async()=>{
  const {createArchive}=await import('../static/js/download-archive.js');
  const items=[{...list[0],thread:'/posts/1/'},{...list[1],thread:'/feedback/posts/2/'},
    {...list[2],thread:'/lexicon/abc/'},
    ...['/','/rules/','/affairs/','/posting/','/submission-guidelines/'].map(url=>
      ({kind:'pages',title:'说明页',groups:[],url,thread:url}))];
  for(const comments of [false,true]){
    const queries=[],fetched=[];
    const transport=async url=>{
      if(url.startsWith('https:')){
        queries.push(new URL(url).searchParams.get('url'));
        return Response.json({errno:0,data:[0,0]});
      }
      fetched.push(url);
      return new Response(null,{status:404});
    };
    await assert.rejects(createArchive(items,{origin:'https://example.test',server:'https://comments.test',
      comments,reports:true,transport}),/未能读取正文/);
    assert.deepEqual(fetched,list.map(item=>item.url));
    assert.deepEqual(queries,comments?['/posts/1/,/lexicon/abc/']:[]);
  }
});

test('search-only names can find a download without being shown as an alias', async()=>{
  const {readFile}=await import('node:fs/promises');
  const template=await readFile(new URL('../layouts/partials/download-catalog.html',import.meta.url),'utf8');
  assert.match(template,/\.Params\.search_only_aliases/);
  assert.match(template,/"displayAliases"/);
  const entry={...list[2],aliases:['新语','相关事件'],displayAliases:['新语']};
  assert.deepEqual(filterItems([entry],'lexicon','','相关事件'),[entry]);
});

// A detached document with just the public body and its images, for Node.
function installPages(t) {
  const original=globalThis.document;
  t.after(()=>{if(original)globalThis.document=original;else delete globalThis.document;});
  globalThis.document={createElement:()=>({
    set innerHTML(payload) {
      const images=JSON.parse(payload).map(src=>({
        nodeType:1,localName:'img',alt:'配图',dataset:{},getAttribute:()=>src,
        closest:()=>null,classList:{contains:()=>false},matches:()=>false,
      }));
      const body={childNodes:images,querySelectorAll:selector=>selector==='img'?images:[]};
      this.content={querySelector:selector=>selector==='article .article-content'?body:null};
    },
  })};
}
const pageResponse=(...images)=>new Response(JSON.stringify(images),{headers:{'content-type':'text/html'}});
const pngResponse=()=>new Response(Uint8Array.of(137,80,78,71,13,10,26,10),{headers:{'content-type':'image/png'}});
const origin='https://archive.example';

test('parallel archive reads are bounded and preserve catalogue order despite slow pages and repeated inputs',async t=>{
  installPages(t);
  const seen=[],progress=[];
  const items=Array.from({length:7},(_,i)=>({...list[0],url:'/posts/'+i+'/',title:'文章'+i}));
  let running=0,peak=0;
  const result=await createArchive([...items,items[0]],{origin,progress:n=>progress.push(n),
    transport:async (url,options)=>{
      seen.push([url,options.cache]);
      peak=Math.max(peak,++running);
      await new Promise(resolve=>setTimeout(resolve,url===items[0].url?25:3));
      running--;
      return url.includes('/images/')?pngResponse():pageResponse('/images/shared.png');
    }});
  assert.ok(peak>=2 && peak<=3,'expected two or three concurrent requests, saw '+peak);
  assert.equal(result.count,items.length);
  assert.equal(result.incomplete,0);
  assert.equal(seen.length,items.length+1);
  assert.ok(seen.every(([,cache])=>cache==='no-store'));
  assert.deepEqual(progress,[1,2,3,4,5,6,7]);
  const text=await result.blob.text();
  assert.deepEqual([...text.matchAll(/"title": "([^"]+)"/g)].map(match=>match[1]),items.map(item=>item.title));
  assert.equal(text.match(/<img src="\.\.\/images\/1.png"/g)?.length,items.length);
});

test('a single article can fetch images in parallel and reuses only validated images during this export',async t=>{
  installPages(t);
  const images=Array.from({length:9},(_,i)=>'/images/'+i+'.png');
  let running=0,peak=0,loads=0;
  const result=await createArchive(list.slice(0,1),{origin,transport:async url=>{
    if(url===list[0].url)return pageResponse(...images,...images);
    loads++;
    peak=Math.max(peak,++running);
    await new Promise(resolve=>setImmediate(resolve));
    running--;
    return pngResponse();
  }});
  assert.ok(peak>=2 && peak<=3,'expected two or three concurrent images, saw '+peak);
  assert.equal(loads,9);
  assert.equal(result.incomplete,0);
});

test('only missing and partial entries are retried, without reusing invalid media or withdrawn pages',async t=>{
  installPages(t);
  const first=await createArchive(list,{origin,transport:async url=>{
    if(url===list[1].url)return new Response(null,{status:404});
    if(url===list[2].url)return pageResponse('/images/a.png');
    if(url==='/images/a.png')return new Response('invalid',{headers:{'content-type':'image/png'}});
    return pageResponse();
  }});
  assert.equal(first.count,2);
  assert.equal(first.incomplete,2);
  assert.deepEqual(first.retry,list.slice(1));
  const seen=[];
  const second=await createArchive(first.retry,{origin,transport:async url=>{
    seen.push(url);
    return url==='/images/a.png'?pngResponse():url===list[2].url?pageResponse('/images/a.png'):pageResponse();
  }});
  assert.deepEqual(seen,[list[1].url,list[2].url,'/images/a.png']);
  assert.deepEqual(second.retry,[]);
  await assert.rejects(createArchive([list[2]],{origin,transport:async()=>new Response(null,{status:410})}),/未能读取正文/);
});

test('canceling a parallel export stops queued work and does not generate a partial ZIP',async t=>{
  installPages(t);
  const controller=new AbortController();
  const started=[];
  const rows=Array.from({length:12},(_,i)=>({...list[0],url:'/posts/'+i+'/'}));
  await assert.rejects(createArchive(rows,{origin,signal:controller.signal,transport:async url=>{
    started.push(url);
    await new Promise(resolve=>setImmediate(resolve));
    controller.abort();
    return pageResponse('/images/shared.png');
  }}),{name:'AbortError'});
  assert.ok(started.length>=2 && started.length<=3);
  assert.ok(started.every(url=>url.startsWith('/posts/')));
});

test('the chooser estimates the current selection and avoids claiming unknown sizes',async()=>{
  const {estimateSize}=await import('../static/js/download-archive.js');
  assert.equal(typeof estimateSize,'function');
  assert.match(estimateSize([{bytes:1024},{bytes:2048}]),/3 KiB/);
  assert.match(estimateSize([{bytes:1048576},{bytes:524288}]),/1\.5 MiB/);
  assert.match(estimateSize([{bytes:2097152},{bytes:168820736}]),/163 MiB/);
  assert.doesNotMatch(estimateSize([{bytes:1024},{}]),/KiB|MiB/);
  assert.equal(estimateSize([]),'');
});

test('stale catalog entries cannot send non-public pages or report threads to the archive',async t=>{
  installPages(t);
  const seen=[];
  const rows=[{...list[0],thread:'/posts/../feedback/posts/1/'},
    ...['/feedback/posts/1/','/api/me/','https://example.test/posts/2/','/posts/%2e%2e/api/user/']
      .map(url=>({...list[0],url,thread:url}))];
  const result=await createArchive(rows,{origin,comments:true,server:'https://comments.test',transport:async url=>{
    seen.push(url);
    return pageResponse();
  }});
  assert.deepEqual(seen,[list[0].url]);
  assert.equal(result.count,1);
});

test('single-download previews are derived from the public catalogue and keep long button labels short',async()=>{
  const {singlePreview}=await import('../static/js/download-archive.js');
  assert.equal(typeof singlePreview,'function');
  const rows=[{...list[0],date:'2026-11-07',images:3},{...list[2],title:'很长的词条名'.repeat(12),images:0}];
  const preview=singlePreview(rows,'/posts/1/');
  assert.equal(preview.item,rows[0]);
  assert.match(preview.label,/下载《诗与歌》/);
  assert.match(preview.meta,/娴聊、诗歌.*2026\.11\.07.*3 张配图/);
  const long=singlePreview(rows,'/lexicon/abc/');
  assert.ok(long.label.length<16);
  assert.doesNotMatch(long.meta,/张配图/);
  assert.equal(singlePreview(rows,'/posts/2/'),null);
});

test('chooser preserves the current article and never retries an earlier package after a new export is canceled',async t=>{
  installPages(t);
  const {readFile}=await import('node:fs/promises');
  const template=await readFile(new URL('../layouts/downloads/list.html',import.meta.url),'utf8');
  function control(){
    const listeners={};
    return {
      value:'',options:[],children:[],classList:{toggle(){}},focus(){},
      add(option){this.options.push(option);},append(...nodes){this.children.push(...nodes);},
      replaceChildren(...nodes){this.options=nodes;this.children=nodes;},
      setAttribute(){},removeAttribute(){},addEventListener(event,handler){listeners[event]=handler;},
      fire(event){return listeners[event]({preventDefault(){}});},click(){},
    };
  }
  const nodes=Object.fromEntries([...template.matchAll(/\bdata-([\w-]+)/g)].map(m=>[m[1],control()]));
  const form=nodes['download-form'],fields=control();
  form.elements=Object.fromEntries(['kind','group','query','visible','comments'].map(key=>[key,control()]));
  form.querySelector=()=>fields;
  nodes.downloads.querySelector=selector=>nodes[selector.slice(6,-1)];
  nodes['download-catalog'].textContent=JSON.stringify(list);
  const makeTemplate=document.createElement;
  document.createElement=name=>name==='template'?makeTemplate():control();
  document.body={dataset:{}};
  document.querySelector=()=>nodes.downloads;
  globalThis.window=control();
  globalThis.location=new URL('/downloads/?page=/posts/1/',origin);
  globalThis.Option=class {constructor(text,value){this.value=value;}};
  t.after(()=>{
    window.fire('pagehide');
    delete globalThis.window;delete globalThis.location;delete globalThis.Option;
  });
  const seen=[];
  const broken=new Set([list[1].url]);
  t.mock.method(globalThis,'fetch',async url=>{
    seen.push(url);
    return broken.has(url)?new Response(null,{status:404}):pageResponse();
  });
  await import('../static/js/downloads.js');
  assert.equal(nodes.chooser.hidden,true);
  assert.equal(form.elements.comments.checked,false);
  nodes.expand.fire('click');
  assert.equal(nodes.chooser.hidden,false);
  assert.equal(nodes.choices.children[0].children[0].children[0].checked,true);
  assert.equal(form.elements.query.value,'');
  await nodes.all.fire('click');
  assert.equal(nodes.retry.hidden,false);
  seen.length=0;
  broken.clear();
  await nodes.retry.fire('click');
  assert.deepEqual(seen,[list[1].url]);
  assert.match(nodes.save.download,/补充包/);
  broken.add(list[1].url);
  await nodes.all.fire('click');
  form.fire('submit');
  nodes.cancel.fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(nodes.retry.hidden,true);
  broken.add(list[0].url);
  form.fire('submit');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(nodes.retry.hidden,false);
  broken.clear();
  await nodes.retry.fire('click');
  assert.match(nodes.save.download,/单篇/);
});
