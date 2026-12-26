import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('package estimates follow published pages, count local media once and exclude archived replies', t=>{
  if(spawnSync('hugo',['version']).error?.code==='ENOENT')return t.skip('Hugo unavailable');
  const dir=mkdtempSync(join(tmpdir(),'download-catalog-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const put=(path,data)=>writeFileSync(join(dir,path),data);
  for(const path of ['layouts/partials','static/images','static/allsis/topics/123/1','content/posts','data']){
    mkdirSync(join(dir,path),{recursive:true});
  }
  put('hugo.toml','baseURL="https://example.test/"\n');
  put('layouts/index.html','<script>{{ partial "download-catalog.html" . | jsonify | safeJS }}</script>');
  for(const name of ['download-catalog','reading-categories']){
    const path='layouts/partials/'+name+'.html';
    copyFileSync(path,join(dir,path));
  }
  put('data/reading_categories.json','[]');
  put('content/posts/one.md','---\ntitle: 公开\n---\n正文甲\n\n![图](/images/item.jpg)\n\n![重复](/images/item.jpg)');
  put('content/posts/draft.md','---\ntitle: 草稿\ndraft: true\n---\n草稿正文');
  put('static/images/item.jpg',Buffer.alloc(128*1024));
  const topic='/allsis/topics/123/1/';
  put('data/allsis.json',JSON.stringify({items:[{title:'存档',series:'作品',localUrl:topic,createdAtDisplay:'2024.01.05'}]}));
  const embedded='<img src="data:image/png;base64,'+'A'.repeat(2*1024*1024)+'">';
  put('static'+topic+'index.html','<div id="link-report"><div class="rich-content topic-richtext">'+embedded+
    '</div></div><ul id="comments"><li>评论乙'+embedded+'</li></ul>');
  function build(){
    execFileSync('hugo',['--logLevel','error','--buildDrafts'],{cwd:dir});
    const raw=readFileSync(join(dir,'public/index.html'),'utf8');
    assert.doesNotMatch(raw,/草稿|正文甲|评论乙|item\.jpg|data:image/);
    return JSON.parse(raw.match(/<script>(.*?)<\/script>/s)[1]);
  }
  const rows=build();
  assert.equal(rows.length,2);
  assert.equal(rows[0].images,1);
  assert.ok(rows[0].bytes>=128*1024 && rows[0].bytes<140*1024);
  assert.equal(rows[1].images,1);
  assert.ok(rows[1].bytes>=1.5*1024*1024 && rows[1].bytes<1.6*1024*1024);
  put('content/posts/one.md','---\ntitle: 公开\ndraft: true\n---\n撤回');
  assert.deepEqual(build().map(row=>row.url),[topic]);
});
