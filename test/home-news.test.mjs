import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('the fourth editor pick follows the news section without changing when older news is edited', t=>{
  if(spawnSync('hugo',['version']).error?.code==='ENOENT')return t.skip('Hugo unavailable');
  const dir=mkdtempSync(join(tmpdir(),'library-news-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const put=(path,data)=>writeFileSync(join(dir,path),data);
  for(const path of ['layouts/partials','static/js','content/posts','content/news','content/lexicon']){
    mkdirSync(join(dir,path),{recursive:true});
  }
  put('hugo.toml','baseURL="https://example.test/"\n');
  put('layouts/index.html','{{ partial "publication-home.html" . }}');
  for(const name of ['publication-home','preview-text']){
    const path='layouts/partials/'+name+'.html';
    copyFileSync(path,join(dir,path));
  }
  for(const name of ['posts','lexicon','meta'])put('layouts/partials/publication-home-'+name+'.html','');
  put('static/js/home-tabs.js','');
  const front=(title,date,extra='')=>'---\ntitle: "'+title+'"\ndate: '+date+'\n'+extra+'\n---\n正文';
  for(const id of ['261024','261001','261052','261035','261029'])put('content/posts/'+id+'.md',front(id,'2024-01-01'));
  const term='49e230e7-4f40-406e-b16b-9d258cb1e047';
  put('content/lexicon/'+term+'.md',front('三争三反','2024-02-01'));
  put('content/news/a.md',front('首则','2024-03-01'));
  put('content/news/unpublished.md',front('草稿','2024-07-01','draft: true'));
  function check(news){
    execFileSync('hugo',['--logLevel','error','--buildDrafts'],{cwd:dir,encoding:'utf8'});
    const html=readFileSync(join(dir,'public/index.html'),'utf8');
    const list=html.split('id="publication-editors-list">')[1].split('</ul>')[0];
    assert.deepEqual([...list.matchAll(/<a href="([^"]+)"/g)].map(m=>m[1]),
      ['/posts/261024/','/posts/261001/','/posts/261052/',news,'/lexicon/'+term+'/']);
  }
  check('/news/a/');
  mkdirSync(join(dir,'data'));
  put('data/news_sync.json',JSON.stringify({'/news/a/':'2024-04-11T00:00:00Z'}));
  put('content/news/c.md',front('早前新闻刚入库','2023-01-01','synced_at: "2024-05-01T00:00:00Z"'));
  put('content/news/b.md',front('新稿','2024-04-01'));
  check('/news/b/');
  const latest=()=>readFileSync(join(dir,'public/index.html'),'utf8').split('id="publication-latest-list">')[1].split('</ul>')[0];
  assert.match(latest(),/早前新闻刚入库[\s\S]*首则[\s\S]*新稿/);
  put('content/news/a.md',front('旧稿修订','2024-03-01','lastmod: 2024-06-01'));
  check('/news/b/');
  assert.match(latest(),/旧稿修订[\s\S]*早前新闻刚入库/);
});
