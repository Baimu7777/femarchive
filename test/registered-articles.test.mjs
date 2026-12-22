import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {existingPosts} from '../publishing/existing-posts.mjs';
import {createReceiver} from '../publishing/lib/receiver.mjs';
import {libraryOrigin} from '../publishing/lib/public-hosts.mjs';
import {request, catalog, token} from './helpers.mjs';

function file(path) {
  const bytes = Buffer.from(readFileSync(new URL('../' + path, import.meta.url), 'utf8').replace(/\r\n/g, '\n'));
  const revision = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  return {bytes, revision};
}

test('each reviewed article still matches the Git version accepted on first association', () => {
  const posts = Object.values(existingPosts);
  assert.ok(posts.length);
  assert.deepEqual(posts.filter(p => file(p.path).revision !== p.revision).map(p => p.slug), []);
});

test('reading a reviewed file does not register it or approve a later change', async () => {
  const [id, post] = Object.entries(existingPosts).find(([,p]) => p.slug === '261052');
  const saved = [];
  const repository = {publicOrigin:libraryOrigin, readHead:async()=>'a'.repeat(40), read:async path=>file(path)};
  const receipts = {getArticle:async()=>null, saveArticle:async (id,row)=>{saved.push(row.path);return row;}};
  const receiver = createReceiver({token,catalog,repository,receipts,importedPosts:existingPosts});
  const read = () => receiver(request('article&section=posts&articleId=' + id));
  assert.equal((await read()).status, 200);
  assert.deepEqual(saved,[]);
  repository.read = async path => ({...file(path),revision:'b'.repeat(40)});
  const changed = await read();
  assert.equal(changed.status,409);
  assert.equal((await changed.json()).reason,'IMPORTED_POST_CHANGED');
  assert.deepEqual(saved,[]);
});

test('every registered manuscript opens on first association without rewriting the source', async () => {
  const repository = {publicOrigin:libraryOrigin, readHead:async()=>'a'.repeat(40), read:async path=>file(path)};
  const receipts = {getArticle:async()=>null, saveArticle:async (id,row)=>row};
  const read = createReceiver({token,catalog,repository,receipts,importedPosts:existingPosts});
  const failures = [], html = {};
  for (const [id,post] of Object.entries(existingPosts)) {
    const response = await read(request('article&articleId='+id+'&section='+post.section));
    const result = await response.json();
    if (!response.ok) { failures.push([post.slug,result.reason ?? result.error]); continue; }
    assert.equal(result.revision,post.revision);
    assert.ok(result.html.trim(),post.slug);
    assert.doesNotMatch(result.html,/\{\{[<%]|<script\b|\bonclick=|\bstyle=/i);
    html[post.slug] = result.html;
  }
  assert.deepEqual(failures, []);
  assert.equal((html['261002'].match(/<mark\b/g) ?? []).length,9);
  assert.equal((html['261007'].match(/data-publication-layout="quote"/g) ?? []).length,5);
  assert.equal((html['261009'].match(/data-publication-layout="centered"/g) ?? []).length,4);
  assert.match(html['261009'],/政府來當青年家庭的後盾/);
  assert.match(html['261009'],/筆者|笔者向来认为/);
  assert.match(html['261011'],/data-color="red"/);
  assert.match(html['261023'],/Redstockings/);
  assert.match(html['261024'],/术语与逻辑改动说明/);
  assert.match(html['261025'],/February 1969/);
  assert.match(html['261026'],/Third printing/);
  assert.match(html['261027'],/Q6可以保留/);
  assert.equal((html['261030'].match(/<mark\b/g) ?? []).length,5);
  assert.equal((html['261030'].match(/<strong><mark>/g) ?? []).length,5);
  assert.doesNotMatch(html['261030'],/\*\*/u);
  assert.equal((html['261033'].match(/data-publication-layout="highlight"/g) ?? []).length,3);
  const words = html['261035'];
  assert.equal((words.match(/data-publication-layout="grouped"/g) ?? []).length,33);
  assert.equal((words.match(/data-heading="none"/g) ?? []).length,33);
  assert.match(words,/回复内容已删除/);
  assert.match(words,/妙——玅/);
  assert.match(words,/关于“妥”/);
  assert.match(words,/<h3>讨论区<\/h3>/);
  assert.equal((words.slice(words.indexOf("<h3>讨论区</h3>")).match(/<img /g) ?? []).length,3);
  assert.doesNotMatch(words,/\{#|<section|class="mycard/);
  for (const [slug,count] of Object.entries({261003:2,261009:1,261029:1,261035:25})) {
    assert.equal((html[slug].match(/<img /g) ?? []).length,count,slug);
  }
});

test('changing a registered legacy body or layout does not authorize a new conversion', async () => {
  const { legacyPostFields } = await import('../publishing/lib/legacy-post.mjs');
  const { readDocument } = await import('../publishing/lib/document.mjs');
  const post = Object.values(existingPosts).find(p => p.slug === '261035');
  const original = readDocument(file(post.path).bytes);
  const altered = { ...original, body: original.body + '\n<section>未审核排版</section>' };
  assert.throws(() => legacyPostFields(altered,'posts',post,post.revision,libraryOrigin), {status:409,reason:'LEGACY_MARKUP'});
  assert.equal(legacyPostFields(original,'posts',post,'0'.repeat(40),libraryOrigin),null);
});
