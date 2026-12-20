import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import yaml from 'js-yaml';
import { createReceiver } from '../publishing/lib/receiver.mjs';
import { pageTermLinks } from '../publishing/lib/page-term-links.mjs';
import { createGitHubRepository } from '../publishing/lib/github.mjs';
import { createReceipts } from '../publishing/lib/receipts.mjs';
import { token, catalog, fixture, request, memoryObjects, gitService } from './helpers.mjs';

const registryPath = 'data/website-publication-terms.json';
const baselineId = '5142a97e-735c-4a14-8b3c-0baa73afdfaf';
function setup(terms = []) {
  const remote = gitService({ slugs: true }), objects = memoryObjects(), receipts = createReceipts(objects);
  const repository = createGitHubRepository({ token: 'synthetic', owner: 'site-owner', repo: 'site-repo', branch: 'main', publicOrigin: 'https://website.example', fetch: remote.fetch });
  const fresh = () => createReceiver({ token, forumOrigins: ['https://deny.example'], repository, receipts, catalog: { ...catalog, terms } });
  return { remote, objects, receipts, repository, receive: fresh(), fresh };
}
const publish = (s, value, key) => s.receive(request('publish', value, key));
const metadata = source => yaml.load(source.split('---')[1]);

test('the read-only term endpoint returns names and website URLs while catalog stays compatible', async () => {
  const s = setup([{ articleId: baselineId, title: '朔体', url: `/lexicon/${baselineId}/` }]);
  const response = await s.receive(request('terms')); assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { terms: [{ title: '朔体', url: `https://website.example/lexicon/${baselineId}/` }] });
  assert.deepEqual(await (await s.receive(request('catalog'))).json(), catalog);
  assert.equal((await s.receive(request('terms', fixture()))).status, 405);
  assert.equal((await s.receive(request('terms&path=private'))).status, 400);
  assert.equal(s.objects.data.size, 0); assert.equal(s.remote.calls.filter(call => call.method !== 'GET').length, 0);
});

test('posts remember pending related names as tags and relations without creating a lexicon entry', async () => {
  const s = setup(), name = '待发布词条';
  const created = await publish(s, { ...fixture(), section: 'posts', tags: [name], newTags: [name], relatedTerms: [name] });
  assert.equal(created.status, 200); const article = await created.json(), path = `content/posts/${article.articleId}.md`;
  assert.deepEqual(metadata(s.remote.text(path)).tags, [name]); assert.deepEqual(metadata(s.remote.text(path)).related_terms, [name]);
  assert.equal(s.remote.text(registryPath), null); assert.deepEqual(await (await s.receive(request('terms'))).json(), { terms: [] });
  assert.equal([...s.remote.files().keys()].some(name => name.startsWith('content/lexicon/')), false);
  const read = await (await s.receive(request(`article&articleId=${article.articleId}&section=posts`))).json();
  assert.deepEqual(read.relatedTerms, [name]);
  assert.equal((await publish(s, { ...fixture(), section: 'posts', articleId: article.articleId, expectedRevision: read.revision })).status, 200);
  assert.deepEqual(metadata(s.remote.text(path)).related_terms, [name], 'legacy callers preserve existing relations');
  const revision = s.remote.files().get(path).sha;
  assert.equal((await publish(s, { ...fixture(), section: 'posts', relatedTerms: [], articleId: article.articleId, expectedRevision: revision })).status, 200);
  assert.deepEqual(metadata(s.remote.text(path)).related_terms, []);
});

function unavailableTerm(s, id) {
  const get = s.objects.get;
  s.objects.get = key => {
    if (key.endsWith('/' + id)) throw new Error('unavailable term receipt');
    return get(key);
  };
}
const post = fields => ({ ...fixture(), section: 'posts', ...fields });
const sendPosts = (s, batch, article) => s.fresh()(batch
  ? request('publish-batch', { version: 1, confirmed: true, items: [article] }) : request('publish', article));

for (const batch of [false, true]) {
  test(`posting an article checks only term links it actually publishes (batch=${batch})`, async () => {
    const s = setup(), term = { articleId: baselineId, title: '目录里的名字', url: `https://website.example/lexicon/${baselineId}/` };
    s.remote.edit(registryPath, JSON.stringify([term]));
    unavailableTerm(s, baselineId);
    assert.equal((await sendPosts(s, batch, post({ html: '<p>独立文章</p>' }))).status, 200);
    const head = s.remote.head;
    assert.equal((await sendPosts(s, batch, post({ html: '<p>目录里的名字</p>' }))).status, 503);
    assert.equal(s.remote.head, head);
  });

  for (const [field, fields] of [
    ['tag alias', { tags: ['oldspelling'], newTags: ['oldspelling'] }],
    ['linked heading', { html: '<h2>目录里的名字</h2>' }],
    ['typographic comment', { comments: ['等...再看。'] }],
    ['comment', { comments: ['读过 OldSpelling。'], presentation: 'cards' }],
    ['baseline-only body term', { html: '<p>读过目录里的名字。</p>' }],
    ['caption', null],
    ['Markdown image caption', null],
  ]) {
    test(`a ${field} link needs a verified destination before its post is committed (batch=${batch})`, async () => {
      const term = { articleId: baselineId, title: '目录里的名字', aliases: ['OldSpelling', '等…再看'], url: '/lexicon/public-slug/' };
      const s = setup(field === 'baseline-only body term' ? [term] : []);
      if (field !== 'baseline-only body term') s.remote.edit(registryPath, JSON.stringify([{ ...term, url: 'https://website.example' + term.url }]));
      let article;
      if (!fields) {
        const receipt = randomUUID(), path = `/images/articles/${randomUUID()}.webp`;
        s.remote.edit('static' + path, 'image');
        await s.receipts.saveAsset(receipt, { path, revision: s.remote.files().get('static' + path).sha });
        const attribute = field === 'caption' ? 'data-caption' : 'alt';
        article = post({ assets: [receipt], html: `<p><img src="${path}" ${attribute}="OldSpelling"></p>` });
      } else {
        article = post(fields);
      }
      unavailableTerm(s, baselineId);
      const head = s.remote.head;
      assert.equal((await sendPosts(s, batch, article)).status, 503);
      assert.equal(s.remote.head, head);
    });
  }

  test(`retained tags on an update still have their destinations checked (batch=${batch})`, async () => {
    const s = setup();
    const created = await sendPosts(s, false, post({ tags: ['旧标签'], newTags: ['旧标签'] }));
    assert.equal(created.status, 200);
    const { articleId, revision } = await created.json();
    s.remote.edit(registryPath, JSON.stringify([{ articleId: baselineId, title: '旧标签', url: `https://website.example/lexicon/${baselineId}/` }]));
    unavailableTerm(s, baselineId);
    const head = s.remote.head;
    assert.equal((await sendPosts(s, batch, post({ articleId, expectedRevision: revision }))).status, 503);
    assert.equal(s.remote.head, head);
  });
}

test('figures and a post/figure batch read only the destinations their pages link', async () => {
  const s = setup(), term = { articleId: baselineId, title: 'Spelling', url: `https://website.example/lexicon/${baselineId}/` };
  s.remote.edit(registryPath, JSON.stringify([term]));
  unavailableTerm(s, baselineId);
  const figure = { ...fixture(), section: 'figures', categories: [], comments: [], publishDate: '2026-11-24' };
  const article = post({ html: '<p><code>Spelling</code> and Misspelling</p><a href="https://outside.example/Spelling">Spelling</a>' });
  assert.equal((await s.fresh()(request('publish', figure))).status, 200);
  const result = await s.fresh()(request('publish-batch', { version: 1, confirmed: true, items: [article, figure] }));
  assert.equal(result.status, 200);
  assert.equal((await result.json()).items.length, 2);
  const head = s.remote.head;
  assert.equal((await s.fresh()(request('publish-batch', { version: 1, confirmed: true, items: [article, fixture()] }))).status, 503);
  assert.equal(s.remote.head, head);
});

test('a rejected Latin boundary skips the whole match and resumes at the next word', async () => {
  const term = { articleId: baselineId, title: '词', url: `/lexicon/${baselineId}/` };
  const otherId = randomUUID(), longer = { articleId: otherId, title: 'A词', url: `/lexicon/${otherId}/` };
  const s = setup([term, longer]);
  unavailableTerm(s, baselineId);
  assert.equal((await sendPosts(s, false, post({ comments: ['XA词。'] }))).status, 200);
  assert.equal((await sendPosts(s, false, post({ comments: ['XA词，词。'] }))).status, 503);
});

test('a lexicon page skips its own name before matching other public terms', async () => {
  const s = setup([{ articleId: baselineId, title: '词尾', url: `/lexicon/${baselineId}/` }]);
  const created = await publish(s, { ...fixture(), title: '前词尾' });
  assert.equal(created.status, 200);
  const { articleId, revision } = await created.json();
  unavailableTerm(s, baselineId);
  const head = s.remote.head;
  assert.equal((await s.fresh()(request('publish', { ...fixture(), articleId, expectedRevision: revision, title: '前词尾', html: '<p>前词尾</p>' }))).status, 503);
  assert.equal(s.remote.head, head);
});

test('relative term links resolve against the published page address', () => {
  const origin = 'https://website.example', term = { articleId: baselineId, title: '词', url: origin + '/lexicon/entry/' };
  const links = pageTermLinks([term], origin);
  const document = { metadata: {}, body: '<a href="../entry/">其他页面</a>' };
  assert.deepEqual([...links(document, origin + '/lexicon/article/')], [term]);
});

test('a news name cannot hide a shorter browser-linked lexicon name', async () => {
  const s = setup([{ articleId: baselineId, title: '女权', url: `/lexicon/${baselineId}/` }]);
  const news = { articleId: randomUUID(), title: '女权新闻', url: 'https://website.example/news/262001/' };
  s.remote.edit(registryPath, JSON.stringify([news]));
  unavailableTerm(s, baselineId);
  const head = s.remote.head;
  assert.equal((await sendPosts(s, false, post({ comments: ['女权新闻'] }))).status, 503);
  assert.equal(s.remote.head, head);
});

test('news records are checked for explicit destinations while lexicon names drive tag and browser links', () => {
  const origin = 'https://website.example', news = { title: '新闻标题', url: origin + '/news/262001/' };
  const links = pageTermLinks([news], origin, undefined, () => 'news');
  const destinations = body => [...links({ metadata: { tags: [news.title] }, body }, origin + '/posts/test/')];
  assert.deepEqual(destinations(news.title), []);
  assert.deepEqual(destinations('[新闻](</news/262001/>)'), [news]);
});

test('custom permalinks with unknown section cannot mask a lexicon mention', () => {
  const origin = 'https://website.example';
  const term = { title: '词条', url: origin + '/lexicon/entry/' };
  const custom = { title: '词条与报道', url: origin + '/custom/' };
  const links = pageTermLinks([term, custom], origin);
  assert.deepEqual(links({ metadata: {}, body: '词条与报道' }, origin + '/posts/test/'), new Set([term, custom]));
});

test('a historical lexicon entry with a news permalink is checked by title and tag', async () => {
  const term = { articleId: baselineId, title: '特殊词条', url: 'https://website.example/news/old/' };
  for (const terms of [[term], []]) {
    const s = setup(terms);
    s.remote.edit(registryPath, JSON.stringify([term]));
    unavailableTerm(s, baselineId);
    for (const article of [post({ comments: [term.title] }), post({ tags: [term.title], newTags: [term.title] })]) {
      const head = s.remote.head;
      assert.equal((await sendPosts(s, false, article)).status, 503);
      assert.equal(s.remote.head, head);
    }
  }
});

test('existing anchors are checked inside headings while their plain text stays unlinked', () => {
  const origin = 'https://website.example', term = { title: '词', url: origin + '/lexicon/entry/' };
  const links = pageTermLinks([term], origin);
  for (const level of [1, 2, 3, 4]) {
    const prefix = '#'.repeat(level) + ' ';
    const matches = text => [...links({ metadata: {}, body: prefix + text }, origin + '/posts/test/')];
    assert.deepEqual(matches('词'), []);
    assert.deepEqual(matches('[内链](</lexicon/entry/>)'), [term]);
  }
});

test('browser names include punctuation rendered by the Hugo typographer', () => {
  const origin = 'https://website.example';
  for (const [name, source] of [['等…再看', '等...再看'], ['a—b', 'a---b'], ['a–b', 'a--b'], ['it’s', "it's"], ['“hello”', '"hello"'], ['‘hello’', "'hello'"]]) {
    const term = { title: name, url: origin + '/lexicon/entry/' };
    const links = pageTermLinks([term], origin);
    assert.deepEqual([...links({ metadata: {}, body: source }, origin + '/posts/test/')], [term], source);
  }
});

test('tag matching can read public titles without fetching private receipts for unrelated links', async () => {
  const s = setup();
  const term = { articleId: baselineId, title: '配套词条', url: `https://website.example/lexicon/${baselineId}/` };
  s.remote.edit(registryPath, JSON.stringify([term]));
  const get = s.objects.get;
  s.objects.get = key => { if (key.endsWith('/' + baselineId)) throw new Error(); return get(key); };
  const titles = () => s.fresh()(request('term-titles'));
  assert.deepEqual(await (await titles()).json(), { titles: [term.title] });
  const secret = randomUUID();
  s.objects.data.set('requests/publish/' + secret, {});
  s.remote.edit(registryPath, JSON.stringify([{ ...term, title: secret }]));
  assert.equal((await titles()).status, 400);
});

test('confirmed lexicon publication atomically registers and renames its one public term', async () => {
  const s = setup();
  const response = await publish(s, { ...fixture(), title: '待发布词条' }); assert.equal(response.status, 200);
  const article = await response.json(), path = `content/lexicon/${article.articleId}.md`;
  assert.deepEqual(JSON.parse(s.remote.text(registryPath)), [{ articleId: article.articleId, title: '待发布词条', url: article.url }]);
  const tree = s.remote.calls.find(call => call.method === 'POST' && call.url.endsWith('/git/trees')).body.tree;
  assert.deepEqual(tree.map(file => file.path).sort(), [path, registryPath].sort());
  assert.deepEqual(await (await s.fresh()(request('terms'))).json(), { terms: [{ title: '待发布词条', url: article.url }] });
  const update = await publish(s, { ...fixture(), title: '词条新名称', articleId: article.articleId, expectedRevision: article.revision });
  assert.equal(update.status, 200); assert.equal((await update.json()).articleId, article.articleId);
  assert.deepEqual(await (await s.receive(request('terms'))).json(), { terms: [{ title: '词条新名称', url: article.url }] });
  assert.equal([...s.remote.files().keys()].filter(name => name.startsWith('content/lexicon/')).length, 1);
});

test('a dynamic term record overrides the old baseline name by public article ID', async () => {
  const s = setup([{ articleId: baselineId, title: 'Old title', url: `/lexicon/${baselineId}/` }]);
  s.remote.edit(registryPath, JSON.stringify([{ articleId: baselineId, title: 'New title', url: 'https://website.example/custom/' }]));
  assert.deepEqual(await (await s.receive(request('terms'))).json(), { terms: [{ title: 'New title', url: 'https://website.example/custom/' }] });
});

test('related names must be bounded selected tags and cannot leak a private request key', async () => {
  const s = setup();
  for (const relatedTerms of [['not-selected'], ['duplicate', 'duplicate'], ['x'.repeat(101)], [123], Array(51).fill('x')]) {
    assert.equal((await publish(s, { ...fixture(), section: 'posts', relatedTerms })).status, 400);
  }
  const key = randomUUID();
  assert.equal((await publish(s, { ...fixture(), section: 'posts', tags: [key], newTags: [key], relatedTerms: [key] }, key)).status, 400);
  assert.equal(s.objects.data.size, 0); assert.equal(s.remote.calls.filter(call => call.method !== 'GET').length, 0);
});

test('term registration recovers a lost acknowledgement without another article or candidate', async () => {
  const s = setup(), key = randomUUID(); s.remote.failAfterPatch = true;
  assert.equal((await publish(s, fixture(), key)).status, 503);
  const head = s.remote.head;
  assert.equal((await publish(s, fixture(), key)).status, 200); assert.equal(s.remote.head, head);
  assert.equal(JSON.parse(s.remote.text(registryPath)).length, 1);
  assert.equal(s.remote.calls.filter(call => call.method === 'PATCH').length, 1);
  assert.equal((await publish(s, { ...fixture(), relatedTerms: [] }, key)).status, 409);
});

test('a racing term registry edit survives and the same pending plan never rebases', async () => {
  const s = setup(), key = randomUUID(), other = { articleId: baselineId, title: 'Other term', url: `https://website.example/lexicon/${baselineId}/` };
  s.remote.beforePatch = () => s.remote.edit(registryPath, JSON.stringify([other]));
  assert.equal((await publish(s, fixture(), key)).status, 409);
  assert.deepEqual(JSON.parse(s.remote.text(registryPath)), [other]);
  assert.equal((await publish(s, fixture(), key)).status, 409);
  assert.equal((await publish(s, fixture())).status, 200);
  assert.equal(JSON.parse(s.remote.text(registryPath)).length, 2);
});

test('malformed term registries fail closed and only the exact data path is writable', async () => {
  const record = { articleId: baselineId, title: 'Term', url: `https://website.example/lexicon/${baselineId}/` };
  for (const source of ['{}', JSON.stringify([record, record]), JSON.stringify([{ ...record, url: 'https://elsewhere.example/' }]), JSON.stringify([{ ...record, extra: 'private' }])]) {
    const s = setup(); s.remote.edit(registryPath, source); const head = s.remote.head;
    assert.equal((await s.receive(request('terms'))).status, 409);
    assert.equal((await publish(s, fixture())).status, 409); assert.equal(s.remote.head, head);
  }
  const s = setup(), base = await s.repository.snapshot();
  await assert.rejects(s.repository.prepare(base, [{ path: 'data/website-publication-terms/other.json', bytes: Buffer.from('[]') }]), { status: 503 });
  assert.equal(s.remote.calls.filter(call => call.method !== 'GET').length, 0);
});

test('the shipped baseline contains the current published lexicon titles and public paths', async () => {
  const { catalog: shipped } = await import('../publishing/catalog.mjs');
  assert.equal(shipped.terms?.length, 18);
  assert.deepEqual(shipped.terms.map(term => term.title).sort(), ['屌', '姃友', '三争三反', '朔体', '10bt', '爱女', '卵腺', 'moonlight', '33F（争反准则）', '女本位', '中国 #MeToo 运动', '弦子诉朱军性骚扰案', '乌衣事件', '丰县生育八孩女子事件', '西安地铁男保安拖拽乘客事件', '占领男厕所行动', '女权五姐妹', '姐妹战疫安心行动'].sort());
  const s = setup(shipped.terms), response = await s.receive(request('terms'));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.ok(result.terms.some(term => term.title === '朔体' && term.url === `https://website.example/lexicon/${baselineId}/`));
});

test('a hundred-character pending forum term remains an explicitly selected related tag', async () => {
  const s = setup(), name = 'n'.repeat(100);
  const response = await publish(s, { ...fixture(), section: 'posts', tags: [name], newTags: [name], relatedTerms: [name] });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(metadata(s.remote.text(`content/posts/${result.articleId}.md`)).related_terms, [name]);
});

test('term registry responses and later lexicon commits refuse encoded earlier private keys', async () => {
  for (const field of ['title', 'url', 'articleId']) {
    const s = setup(), key = randomUUID();
    assert.equal((await publish(s, fixture(), key)).status, 200);
    const encoded = Buffer.from(key).toString('base64');
    const record = { articleId: baselineId, title: 'Public name', url: `https://website.example/lexicon/${baselineId}/` };
    record[field] = field === 'url' ? `https://website.example/${encoded}/` : field === 'articleId' ? key : encoded;
    s.remote.edit(registryPath, JSON.stringify([record]));
    const head = s.remote.head;
    assert.equal((await s.receive(request('terms'))).status, 400);
    assert.equal((await publish(s, fixture())).status, 400);
    assert.equal(s.remote.head, head);
  }
});

test('10bt is the canonical name and 6b4t still resolves to the same entry', async () => {
  const id = '520e7078-c22b-448b-932b-b0793fd7a3a0';
  const path = '/lexicon/' + id + '/';
  const { catalog: shipped } = await import('../publishing/catalog.mjs');
  const saved = JSON.parse(await readFile(new URL('../' + registryPath, import.meta.url), 'utf8'));
  const source = await readFile(new URL('../content/lexicon/' + id + '.md', import.meta.url), 'utf8');
  for (const record of [metadata(source), ...[saved, shipped.terms].map(entries => entries.find(t => t.articleId === id))]) {
    assert.equal(record.title, '10bt');
    assert.deepEqual(record.aliases, ['6b4t']);
    assert.equal(new URL(record.url, 'https://example.test').pathname, path);
  }
});

test('the hidden lexicon entry keeps its source but is absent from both publication catalogs', async () => {
  const id = '54871aa8-8640-4373-8649-129fb7750686';
  const { catalog: shipped } = await import('../publishing/catalog.mjs');
  const registry = JSON.parse(await readFile(new URL('../' + registryPath, import.meta.url), 'utf8'));
  const source = await readFile(new URL('../content/lexicon/' + id + '.md', import.meta.url), 'utf8');
  assert.equal(metadata(source).draft, true);
  assert.equal(metadata(source).title, '14bt');
  for (const terms of [registry, shipped.terms]) {
    assert.ok(!terms.some(term => term.articleId === id || term.title === '14bt'));
  }
});
