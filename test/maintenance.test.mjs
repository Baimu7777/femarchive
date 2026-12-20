import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const page=readFileSync(new URL('../deploy/maintenance.html',import.meta.url),'utf8');
function preview(end,now) {
  const time = {dateTime:end,textContent:'--:--:--'};
  const label = {};
  const document={querySelector:sel=>sel==='time'?time:label};
  let next=null;
  const context={document,Date:{now:()=>now,parse:Date.parse},setTimeout(fn){next=fn;}};
  runInNewContext(page.match(/<script>([\s\S]*?)<\/script>/)[1],context);
  return {time,label,next};
}
test('the standalone page has no scheduled deadline, off-site requests, or book symbol',()=>{
  assert.match(page,/女权纲领/);
  assert.doesNotMatch(page,/https?:|<img|book|<time[^>]*datetime="[^"]+"/);
  assert.equal(preview('',0).next,null);
});
test('a shared maintenance deadline survives reloads and never opens the site on its own',()=>{
  const end='2026-01-01T12:00:00+08:00', deadline=Date.parse(end);
  assert.equal(preview(end,deadline-5400000).time.textContent,'01:30:00');
  assert.equal(preview(end,deadline-15999).time.textContent,'00:00:16');
  assert.equal(preview(end,deadline).time.textContent,'00:00:00');
  assert.equal(preview(end,deadline+1).next,null);
});

test('the maintenance page keeps the current twelve opening lines and authorizes only its own timer',async()=>{
  const {createHash}=await import('node:crypto');
  const opening=readFileSync(new URL('../layouts/index.html',import.meta.url),'utf8');
  const principles=[...opening.matchAll(/<strong class="home-hero__initial">([^<]+)<\/strong>([^<]+)<\/li>/g)];
  assert.equal(principles.length,12);
  for(const [,lead,line] of principles)assert.ok(page.includes('<b>'+lead+'</b>'+line));
  const script=page.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.ok(page.includes("script-src 'sha256-"+createHash('sha256').update(script).digest('base64')+"'"));
});
