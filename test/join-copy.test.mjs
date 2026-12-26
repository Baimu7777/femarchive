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
  assert.doesNotMatch(questions,/答案请通过|答案请直接私发|已将答案发送至|审批处置|请所有成员/);
  assert.match(read('layouts/shortcodes/card.html'),/data-join-questions/);
});

test('the 14bt rules keep the Douban checks and direct-message application outside the copy area',()=>{
  const rules=read('content/rules.md');
  assert.match(rules,/^type: rules$/m);
  assert.equal(rules.match(/^# /gm)?.length,7);
  assert.match(rules,/本组所有成员均认可并践行14bt，包括反性缘部分。/);
  assert.match(rules,/组内外禁止发表违反14bt的相关言论/);
  assert.match(rules,/所有小组成员应当认可并践行14bt，包括反性缘部分/);
  assert.match(rules,/组内禁讨论/);
  const section=rules.split('# 六、成员要求（需全部满足）')[1].split('# 七、入组申请')[0];
  assert.match(section,/三个月/);
  assert.match(section,/5条[^。\n]*两周/);
  assert.match(section,/豆瓣书影音档案/);
  const [checks,banned]=section.split('### 禁组');
  assert.deepEqual([...checks.matchAll(/^\s*- ([a-z])\. /gm)].map(m=>m[1]),[...'abcde']);
  assert.match(checks,/四星或五星/);
  assert.match(checks,/Top10/);
  assert.match(checks,/违反14bt/);
  assert.match(banned,/禁组性质违反14bt/);
  assert.deepEqual([...banned.matchAll(/^\s*- ([a-z])\./gm)].map(m=>m[1]),[...'abcdefghijklm']);
  const application=rules.split('# 七、入组申请')[1];
  assert.match(application,/答案请直接私发至除组长外的任一活跃组成员/);
  assert.match(application,/近期是否在豆瓣活跃/);
  assert.match(application,/已将答案发送至 xx 组员/);
  assert.match(application,/\/affairs\/#申请人/);
  assert.match(questions,/详述你对14bt主张的看法/);
  assert.doesNotMatch(rules,/mailto:|邮箱入口|等待邮箱回信|其它平台账号自查/);
});

test('membership reviews record the Douban decision and explain returns to applicants',()=>{
  const [review,applicants]=read('content/affairs.md').split('# 二、违规成员');
  assert.match(review,/\/rules\/#七入组申请/);
  assert.match(review,/至少三位成员选择通过，且没有尚未解决的疑义或退回意见/);
  assert.match(review,/先在豆瓣通过申请，再回论坛确认结果/);
  assert.match(review,/在豆瓣退回申请并写明理由，再回论坛确认结果/);
  assert.doesNotMatch(review,/相应平台|其它平台账号自查|\*\*入组必看\*\*/);
  assert.match(applicants,/id="申请人"/);
  assert.match(applicants,/系统界面或由组员私聊告知疑问/);
});

test('contact email is for correspondence and submissions, with separate Douban application instructions',()=>{
  const contact=read('content/submission-guidelines.md');
  assert.match(contact,/联系或投稿[^\n]*mailto:/);
  assert.doesNotMatch(contact,/申请入组[^\n]*邮箱|邮件中提供|邮箱申请|豆瓣通道/);
  for(const name of ['apply','contribute']){
    assert.ok(contact.includes('href="#'+name+'"'));
    assert.equal(contact.split('id="'+name+'"').length,2);
  }
  const application=contact.split('id="apply"')[1].split('id="contribute"')[0];
  assert.match(application,/\/rules\/#六成员要求需全部满足/);
  assert.match(application,/\/rules\/#七入组申请/);
  assert.match(application,/豆瓣[^。]*私发给除组长外的任一活跃组成员/);
  assert.match(application,/已将答案发送至 xx 组员/);
  assert.doesNotMatch(application,/邮箱|邮件|mailto:|平台账号/);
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
