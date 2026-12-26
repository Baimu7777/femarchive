import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pageTitle, bareLinks, publicAddress, publicUrl, fetchTitle, buildTitles } from '../scripts/link-titles.mjs';
test('extracts metadata title, decodes entities and falls back to title', () => {
  assert.equal(pageTitle('<title>Other</title><meta content=" A &amp; B " property="og:title">'), 'A & B');
  assert.equal(pageTitle('<title> A\n B </title>'), 'A B');
  assert.equal(pageTitle('<title>Just a moment...</title>'), null);
  assert.equal(pageTitle('<p>No title</p>'), null);
});
test('only discovers bare URL labels, preserving authored labels', () => {
  assert.deepEqual(bareLinks('[https://example.org/a](<https://example.org/a>) [Custom](https://other.org/)'), ['https://example.org/a']);
  assert.deepEqual(bareLinks('[https://example.org/a\\_b](<https://example.org/a_b>)'), ['https://example.org/a_b']);
});
test('blocks private and special networks and credentialed URLs', () => {
  for (const address of ['127.0.0.1','10.1.1.1','169.254.169.254','192.168.1.1','172.16.0.1','100.64.0.1','::1','198.18.0.1']) assert.equal(publicAddress(address),false);
  assert.equal(publicAddress('8.8.8.8'),true);
  for (const url of ['http://example.org','https://user:pass@example.org','https://127.0.0.1','https://example.org:8443']) assert.throws(()=>publicUrl(url));
});
test('failed or cancelled fetches gracefully retain URL labels', async () => {
  assert.equal(await fetchTitle('http://localhost/'),null);
  assert.equal(await fetchTitle('https://example.org/',AbortSignal.abort()),null);
});

test('valid local titles are reused, failed lookups expire and deleted links leave the output', async t => {
  const token = process.env.WEBSITE_PUBLISHING_TOKEN;
  const root = await mkdtemp(join(tmpdir(),'library-titles-'));
  t.after(async () => {
    if (token===undefined) delete process.env.WEBSITE_PUBLISHING_TOKEN;
    else process.env.WEBSITE_PUBLISHING_TOKEN = token;
    await rm(root,{recursive:true,force:true});
  });
  process.env.WEBSITE_PUBLISHING_TOKEN = 'test-only-'.repeat(4);
  const target = join(root,'data/link_titles.json');
  const md = join(root,'content/lexicon/term.md');
  const known = 'https://example.org/known', fresh = 'https://example.org/fresh', missing = 'https://example.org/missing';
  const authored = {[known]:'已有标题',[missing]:'Access Denied',[fresh]:5,'https://example.org/deleted':'已移除'};
  await mkdir(join(root,'content/lexicon'),{recursive:true});
  await mkdir(join(root,'data'));
  await writeFile(md,[known,fresh,missing].map(url=>'['+url+']('+url+')').join(' '));
  const requests=[];
  const resolveTitle = async url => { requests.push(url); return url===missing ? null : '新标题'; };
  const build = async options => {
    requests.length = 0;
    await writeFile(target,JSON.stringify(authored));
    await buildTitles(root,{resolveTitle,...options});
    return JSON.parse(await readFile(target,'utf8'));
  };
  const titles = {[known]:'已有标题',[fresh]:'新标题'};
  assert.deepEqual(await build(),titles);
  assert.deepEqual(requests.sort(),[fresh,missing]);
  assert.deepEqual(await build(),titles);
  assert.deepEqual(requests,[]);
  const now = Date.now();
  t.mock.method(Date,'now',()=>now+7*3600000);
  assert.deepEqual(await build(),titles);
  assert.deepEqual(requests,[missing]);
  assert.deepEqual(await build({refresh:true}),{[known]:'新标题',[fresh]:'新标题'});
  assert.deepEqual(requests.sort(),[fresh,known,missing]);
});
