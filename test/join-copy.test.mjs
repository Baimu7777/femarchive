import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read = name => readFileSync(new URL('../'+name, import.meta.url),'utf8');
const questions = read('content/rules.md').match(/{{< card copy="questions" >}}([\s\S]*?){{< \/card >}}/)?.[1];

test('only the five join questions are marked for copying',()=>{
  assert.ok(questions);
  assert.equal(questions.match(/^\d．/gm).length,5);
  assert.equal(questions.match(/^- [a-g]\./gm).length,7);
  assert.match(questions,/不少于500字/);
  assert.doesNotMatch(questions,/答案请通过|审批处置|请所有成员/);
  assert.match(read('layouts/shortcodes/card.html'),/data-join-questions/);
});

test('membership checks apply to any platform and the application instructions agree',()=>{
  const rules=read('content/rules.md');
  const section=rules.split('# 六、成员要求（需全部满足）')[1].split('# 七、入组申请')[0];
  const requirements=section.split('{{< detail ')[0];
  assert.match(requirements,/任一平台/);
  assert.match(requirements,/三个月/);
  assert.match(requirements,/5\s*条[^。\n]*两周/);
  assert.deepEqual([...requirements.matchAll(/^\s*- ([a-z])\. /gm)].map(m=>m[1]),['a','b','c','d']);
  assert.doesNotMatch(requirements,/豆瓣|禁组|Top\s*10/);
  const checks=[...section.matchAll(/{{< detail "([^"]+)" >}}([\s\S]*?){{< \/detail >}}/g)];
  assert.equal(checks.length,2);
  const douban=checks.find(([,name])=>name.includes('豆瓣'))[2];
  assert.match(douban,/四星或五星/);
  assert.match(douban,/Top\s*10/);
  assert.match(douban,/### 禁组/);
  assert.deepEqual([...douban.matchAll(/^\s*- ([a-z])\./gm)].map(m=>m[1]),[...'abcdefghijklm']);
  const others=checks.find(([,name])=>name.includes('其它平台'))[2];
  for(const term of ['可见范围','转发','收藏','社群'])assert.ok(others.includes(term),term);
  assert.doesNotMatch(others,/禁组|四星或五星|Top\s*10/);
  assert.doesNotMatch(rules,/在豆瓣私发/);
  assert.match(rules,/\[邮箱入口\]\(\/submission-guidelines\/\)/);
  assert.match(rules,/\/affairs\/#申请人/);
  const review=read('content/affairs.md').split('# 二、违规成员')[0];
  assert.doesNotMatch(review,/在豆瓣/);
  assert.match(review,/至少三位成员/);
  assert.match(review,/\/rules\/#七入组申请/);
  const contact=read('content/submission-guidelines.md');
  assert.doesNotMatch(contact,/豆瓣通道/);
  assert.match(contact,/mailto:/);
});

for (const mode of ['clipboard','legacy','denied']) {
  test('copy join questions as plain text with options and spacing, '+mode,async()=>{
    let reset, clicked, copied, selected=false, removed=false;
    const button={classList:{toggle(){},remove(){}},setAttribute(key,value){this[key]=value},addEventListener(event,fn){if(event==='click')clicked=fn}};
    const input={style:{},select(){},remove(){removed=true}};
    const body={innerText:'1．题目\n\n4．多选题\na. 选项\nb. 选项\n\n5．问题',before(){}};
    const document={
      addEventListener(e,fn){if(e==='DOMContentLoaded')fn()},
      querySelectorAll:s=>s.includes('[data-join-questions]')?[body]:[],
      createElement:n=>n==='button'?button:input,body:{appendChild(){}},
      execCommand(){if(mode==='denied')return false;copied=input.value;return true},
      createRange(){return {selectNodeContents(x){selected=x===body}}}
    };
    const window={setTimeout(fn){reset=fn},clearTimeout(){},getSelection(){return {removeAllRanges(){},addRange(){}}}};
    const navigator={clipboard:{async writeText(s){if(mode!=='clipboard')throw Error();copied=s}}};
    runInNewContext(read('static/js/code-copy.js'),{window,navigator,document});
    assert.equal(typeof clicked,'function');
    assert.equal(button.textContent||'','');
    assert.match(button['aria-label'],/复制全部入组题目/);
    assert.equal(button['data-copy-status'],'');
    const operation=clicked();
    assert.equal(button['data-copy-status'],'正在复制…');
    await operation;
    assert.equal(button['data-copy-status'],mode==='denied'?'请手动复制':'已复制');
    assert.equal(button.textContent||'','');
    if(mode!=='clipboard')assert.equal(removed,true);
    if(mode==='denied'){
      assert.equal(selected,true);
      assert.match(button["aria-label"],/手动复制/);
    }else{
      assert.equal(copied,body.innerText);
      assert.equal(button['aria-label'],'已复制');
    }
    reset();
    assert.equal(button['data-copy-status'],'');
  });
}
