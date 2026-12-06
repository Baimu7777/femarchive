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
