import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');

test('article and lexicon discussions have no library login entry or account popup',async()=>{
 for(const path of ['layouts/partials/waline.html','static/js/lexicon.js']){
  const code=await read(path);
  assert.match(code,/login:\s*['"]disable['"]/);
  assert.doesNotMatch(code,/data-lexicon-login|comment-header-login|notification-account/);
 }
 assert.doesNotMatch(await read('layouts/lexicon/list.html'),/data-lexicon-login/);
 assert.doesNotMatch(await read('static/vendor/waline.js'),/WALINE_USER[`'"]|\/ui\/login|\/ui\/profile|\.postMessage\(|archiveLogin|notification-account|getUserList|wl-login-info|location\.search\)\.get\([`'"]token/);
});

test('guest inbox retains the existing browser identity and local library updates',async()=>{
 const ui=await read('static/js/notifications.js');
 assert.match(ui,/archive-notice-updates:v1/);
 assert.match(ui,/archive-notice-inbox:v2:/);
 assert.match(ui,/operation=session/);
 assert.match(ui,/\/notifications\.json/);
 assert.doesNotMatch(ui,/notification-account|x-archive-view|inbox=account|WALINE_USER/);
 const notes=await read('layouts/partials/notification-center.html');
 assert.match(notes,/data-notice-help="personal"[^>]*>[^<]*服务器[^<]*浏览器/);
 assert.match(notes,/data-notice-help="updates"[^>]*>[^<]*当前浏览器/);
 assert.doesNotMatch(notes,/登录|账号同步/);
});

test('article and lexicon widgets disable the unfiltered upstream comment feeds',async()=>{
 const {runInNewContext}=await import('node:vm');
 for(const path of ['layouts/partials/waline.html','static/js/lexicon.js']){
  const code=await read(path);
  const options=code.match(/\binit\((\{[\s\S]*?\n\s*\})\);/)[1]
   .replace(/\{\{ with \.Params.comment_path \}\}.*?\{\{ end \}\}/g,"'/posts/1/'")
   .replace(/\{\{.*?\}\}/g,'null');
  const args=runInNewContext('('+options+')',{
   walineRoot:{},walineHost:{getAttribute:()=>''},isLocal:true,enablePageview:false,
   commentPath:'/lexicon/a/',emoji:[]
  },{timeout:1000});
  assert.equal(args.noRss,true,path);
 }
});
