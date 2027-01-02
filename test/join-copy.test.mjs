import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read = name => readFileSync(new URL('../'+name, import.meta.url),'utf8');
const questions = read('content/rules.md').match(/{{< card copy="questions" >}}([\s\S]*?){{< \/card >}}/)?.[1];

test('only the five join questions are marked for copying',()=>{
  const html=read('content/rules.md').match(/<div class="mycard__content" data-join-questions="true">([\s\S]*?)<\/div>/)?.[1];
  if (html) {
    const plain=html.replace(/<[^>]*>/g,'');
    assert.deepEqual([...plain.matchAll(/([1-5])[．.、]/gu)].map(m=>m[1]),[...'12345']);
    assert.deepEqual([...plain.matchAll(/([a-g])[.．]/gu)].map(m=>m[1]),[...'abcdefg']);
    assert.doesNotMatch(plain,/请在申请前|邮箱入口|发送入组申请答案/);
    return;
  }
  assert.ok(questions);
  assert.equal(questions.match(/^\d．/gm).length,5);
  assert.equal(questions.match(/^- [a-g]\./gm).length,7);
  assert.match(questions,/不少于500字/);
  assert.doesNotMatch(questions,/邮箱入口|发送除第三题外|答案请通过|答案请直接私发|已将答案发送至|审批处置|请所有成员/);
  assert.match(read('layouts/shortcodes/card.html'),/data-join-questions/);
});

test('rules describe member checks and keep email submission instructions outside the copied questions',()=>{
  const rules=read('content/rules.md');
  assert.match(rules,/^type: rules$/m);
  if (rules.includes('data-join-questions="true"')) {
    assert.match(rules,/id="六成员要求需全部满足"/);
    assert.match(rules,/id="七入组申请"/);
    assert.match(rules,/id="禁组"/);
    assert.doesNotMatch(rules,/<(?:s|del|mark)\b|data-color="orange"|绿色高亮是修改后的部分/);
    return;
  }
  assert.equal(rules.match(/^# /gm)?.length,7);
  assert.match(rules,/本组所有成员均认可并践行bt纲领和三争三反/);
  assert.match(rules,/组内外禁止发表违反bt纲领和三争三反的相关言论/);
  assert.match(rules,/所有小组成员应当认可并践行bt和三争三反/);
  const [section,application]=rules.split('# 六、成员要求（需全部满足）')[1].split('# 七、入组申请');
  const [checks,banned]=section.split('### 禁组');
  assert.match(checks,/认同并践行radfem主张/);
  assert.match(checks,/任一平台的个人账号.*注册时间不少于三个月/);
  assert.match(checks,/至少\s*5\s*条.*不集中在两周以内/);
  assert.match(checks,/豆瓣书影音档案.*4\\?~5星/);
  assert.deepEqual([...checks.matchAll(/^\s*- ([a-z])\. /gm)].map(m=>m[1]),[...'abcd']);
  assert.match(checks.replaceAll('**',''),/违反rf立场/);
  assert.match(banned,/禁组性质违反14bt/);
  assert.deepEqual([...banned.matchAll(/^\s*- ([a-z])\./gm)].map(m=>m[1]),[...'abcdefghijklm']);
  const instructions=application.split('{{< card copy="questions" >}}')[0];
  assert.match(instructions,/发送除第三题外.*选择题答案.*邮箱回信说明第三题/);
  assert.match(instructions,/《组内事务》.*申请人/);
  assert.match(questions,/详述你对bt纲领的看法/);
  assert.match(questions,/简述你对反性缘的看法/);
  assert.match(questions,/3．.*等待邮箱回信.*二次作答/);
  assert.doesNotMatch(application,/私发至除组长外|已将答案发送至 xx 组员/);
});

test('membership reviews record the Douban decision and explain returns to applicants',()=>{
  const document=read('content/affairs.md');
  if (document.includes('<h1 id="一成员审核">')) {
    assert.match(document,/id="二违规成员"/);
    assert.match(document,/id="申请人"/);
    assert.match(document,/linkcard/);
    return;
  }
  const [review,applicants]=document.split('# 二、违规成员');
  assert.match(review,/至少三位成员选择通过，且没有尚未解决的疑义或退回意见/);
  assert.match(review,/先在豆瓣通过申请，再回论坛确认结果/);
  assert.match(review,/在豆瓣退回申请并写明理由，再回论坛确认结果/);
  assert.doesNotMatch(review,/相应平台|其它平台账号自查|\*\*入组必看\*\*/);
  assert.match(applicants,/id="申请人"/);
  assert.match(applicants,/系统界面或由组员私聊告知疑问/);
});

function checkContactLinks(body){
  const targets=new Set();
  for(const [,id] of body.matchAll(/\sid="([^"]+)"/gu)){
    assert.ok(!targets.has(id),'重复的跳转位置 '+id);
    targets.add(id);
  }
  for(const [,id] of body.matchAll(/\shref="#([^"]*)"/gu)){
    assert.ok(targets.has(decodeURIComponent(id)),'找不到跳转位置 '+id);
  }
}

test('contact links are optional and remaining buttons have a unique destination',()=>{
  const body=read('content/submission-guidelines.md').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,'').trim();
  assert.ok(body.replace(/<[^>]*>/g,'').trim());
  checkContactLinks(body);
  // Forum HTML can be freely edited. The original Markdown still describes email applications.
  if(!body.startsWith('<')){
    assert.match(body,/联系或投稿[^\n]*邮箱/);
    assert.match(body,/入组申请.*答案发送至上述邮箱.*等待审核/);
    assert.doesNotMatch(body,/私发给除组长外|已将答案发送至 xx 组员/);
  }
});

test('deleting one or both contact links needs no placeholder',()=>{
  const target='<p><span id="apply"></span>申请说明</p>';
  const link='<a href="#apply">我要入组</a>';
  checkContactLinks('<p>只有说明</p>');
  checkContactLinks(link+target);
  const custom='<nav class="contact-actions"><a href="#自定义栏目">自定义栏目</a></nav>';
  checkContactLinks(custom+'<h2 id="自定义栏目">自定义栏目</h2>');
  assert.throws(()=>checkContactLinks(custom),/找不到跳转位置/);
  assert.throws(()=>checkContactLinks(link),/找不到跳转位置/);
  assert.throws(()=>checkContactLinks(link+target+target),/重复的跳转位置/);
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
