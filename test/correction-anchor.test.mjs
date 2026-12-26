import test from 'node:test';
import assert from 'node:assert/strict';
import {makeQuote, locateQuote, reportLink, packReport, unpackReport} from '../static/js/correction-anchor.js';

test('the created link locates the intended occurrence after text is inserted', () => {
  const body = '上半部分有同一句话。这里才是需要修改的同一句话，后面接着第二段。';
  const start = body.lastIndexOf('同一句话');
  const quote = makeQuote(body, start, start + 4);
  assert.equal(locateQuote('新增标题。' + body, quote), start + '新增标题。'.length);
  assert.match(reportLink('/posts/123/', quote), /^\/posts\/123\/#report-quote=/);
});

test('a figure correction links to the selected paragraph without a page override', () => {
  const quote = makeQuote('人物介绍中的原文。', 6, 8);
  const path = '/figures/263001/';
  assert.equal(reportLink(path, quote), path + '#report-quote=' + encodeURIComponent(JSON.stringify(quote)));
  assert.equal(reportLink(path), path);
  assert.equal(reportLink('/figures/../', quote), '/#feedback');
});

test('an ambiguous or removed quote has no unsafe location', () => {
  assert.equal(locateQuote('甲词乙词', {text:'词',before:'',after:'',offset:0}), -1);
  assert.equal(locateQuote('改后的文字', {text:'旧字',before:'',after:'',offset:0}), -1);
  assert.equal(reportLink('//example.com/', {text:'关键词',before:'',after:'',offset:0}), '/#feedback');
});

test('a report preserves its selected quote without changing older report text', () => {
  const quote = makeQuote('中文和文字', 2, 5);
  assert.deepEqual(unpackReport(packReport('改成「词语」', quote)), {text:'改成「词语」', quote});
  assert.deepEqual(unpackReport('以前的申报'), {text:'以前的申报', quote:null});
});

test('an old correction follows the unique edited passage even if the old spelling survives elsewhere', () => {
  const quote = makeQuote('我不化妆，我不追星。', 2, 4);
  const body = '她化妆。原文说我不化粧，我不追星。';
  assert.equal(locateQuote(body, quote), body.indexOf('化粧'));
  assert.deepEqual(unpackReport(packReport('改字', quote)).quote, quote);
  assert.equal(locateQuote('她化妆。', quote), -1);
  assert.equal(locateQuote('这里是化妆，后面不同。', quote), -1);
});

test('a changed quote needs unique context and a nonempty, bounded replacement', async () => {
  const {locateQuoteRange} = await import('../static/js/correction-anchor.js');
  const quote = {text:'旧字',before:'前文',after:'后文'};
  assert.deepEqual(locateQuoteRange('前文新写法后文', quote), {start:2,length:3});
  for (const body of ['前文后文', '前文    后文', '前文甲后文前文乙后文', '前文旧字后文前文旧字后文',
    '前文' + '字'.repeat(241) + '后文', '更换了开头新字也换了结尾']) {
    assert.equal(locateQuoteRange(body, quote), null);
  }
});

test('title and edge quotes keep their exact matches without an arbitrary first hit', () => {
  const title = {...makeQuote('词条标题',0,4),area:'title'};
  assert.equal(locateQuote('词条标题',title),0);
  assert.equal(locateQuote('词条标题词条标题',title),-1);
  assert.equal(locateQuote('新的前文原词后文',makeQuote('原词后文',0,2)),4);
  assert.equal(locateQuote('前文原词后文',makeQuote('前文原词',2,4)),2);
});

test('a second copy of the same context is ambiguous even if the old spelling survives there', () => {
  const start='原句开头'.repeat(8), end='原句结尾'.repeat(8);
  const original=start+'旧词'+end;
  const quote=makeQuote(original+original,32,34);
  assert.equal(locateQuote(start+'新词'+end+original,quote),-1);
});

test('a legacy dialog quote may include the related section as context but cannot select it', async () => {
  const {locateQuoteRange} = await import('../static/js/correction-anchor.js');
  const body='词条末尾的原文。', related='关联文章及其它资料';
  const quote=makeQuote(body+related,5,7);
  assert.deepEqual(locateQuoteRange(body,quote,related),{start:5,length:2});
  assert.deepEqual(locateQuoteRange('词条末尾的新释义。',quote,related),{start:5,length:3});
  assert.equal(locateQuoteRange(body,makeQuote(body+related,8,12),related),null);
});

test('join question quotes survive all copy button states',async()=>{
 const {locateQuestionQuote}=await import('../static/js/correction-anchor.js');
 const prefix='申请说明',question='1．详述你对bt主张的看法。你是否已践行这些主张？';
 for(const label of ['','一键复制','已复制','请手动复制']){
   const old=prefix+label+question, start=old.indexOf('详述');
   const q=makeQuote(old,start,start+2);
   assert.deepEqual(locateQuestionQuote(prefix+question,q,prefix.length),{start:prefix.length+2,length:2});
 }
});

test('a correction opens its platform notes before positioning the highlighted passage', async () => {
  const {revealQuote} = await import('../static/js/correction-anchor.js');
  const notes = {tagName:'DETAILS', open:false};
  const list = {tagName:'UL', parentElement:notes};
  let centered = false;
  const entry = {tagName:'LI', parentElement:list, scrollIntoView(options) {
    assert.equal(notes.open, true);
    centered = options.block === 'center';
  }};
  revealQuote(entry);
  assert.equal(centered, true);
  assert.equal(list.open, undefined);
});
