import test from 'node:test';
import assert from 'node:assert/strict';
import {Zip} from '../static/js/download-zip.js';
import {filterItems,changeSelection,publicThread,displayComment,assetSource,entryFile} from '../static/js/download-archive.js';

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
