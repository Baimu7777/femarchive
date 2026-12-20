import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfiguredReceiver } from '../api/publishing.mjs';
import { createReceiver } from '../publishing/lib/receiver.mjs';
import { readFileSync } from 'node:fs';
import { catalog, request, gitService, memoryObjects, fixture } from './helpers.mjs';
import { createGitHubRepository } from '../publishing/lib/github.mjs';
import { createReceipts } from '../publishing/lib/receipts.mjs';
import { catalog as siteCatalog } from '../publishing/catalog.mjs';

const environment = {
  WEBSITE_PUBLISHING_ENABLED: 'true', WEBSITE_PUBLISHING_FORUM_ORIGINS: 'https://deny.example',
  WEBSITE_PUBLISHING_TOKEN: 'synthetic-service-token-0123456789abcdef',
  WEBSITE_GITHUB_TOKEN: 'synthetic', WEBSITE_GITHUB_OWNER: 'site-owner',
  WEBSITE_GITHUB_REPO: 'site-repo', WEBSITE_GITHUB_BRANCH: 'main',
  WEBSITE_PUBLIC_ORIGIN: 'https://website.example',
  WEBSITE_R2_ENDPOINT: 'https://synthetic.r2.cloudflarestorage.com',
  WEBSITE_R2_BUCKET: 'website-private', WEBSITE_R2_ACCESS_KEY_ID: 'synthetic',
  WEBSITE_R2_SECRET_ACCESS_KEY: 'synthetic',
};

// A widened token validator must fail these tests before any network or writes.
const invalid = [
  'A'.repeat(31), 'A'.repeat(257), 'A'.repeat(512),
  `${'A'.repeat(32)}+`, `${'A'.repeat(32)}/`, `${'A'.repeat(32)}=`,
  `${'A'.repeat(32)}!`, `${'A'.repeat(32)} `, `${'A'.repeat(32)}é`,
];
test('configured entry rejects service tokens outside the agreed URL-safe range without network', async () => {
  let calls = 0;
  const fetch = () => { calls++; throw new Error('synthetic network forbidden'); };
  for (const [index, token] of invalid.entries()) {
    const handler = createConfiguredReceiver({ ...environment, WEBSITE_PUBLISHING_TOKEN: token }, { fetch });
    assert.equal((await handler(request('catalog'))).status, 503, `invalid case ${index}`);
  }
  assert.equal(calls, 0);
});

test('direct receiver fails closed for invalid tokens before repository or receipt access', async () => {
  let calls = 0;
  const unavailable = new Proxy({}, { get() { calls++; throw new Error('synthetic storage forbidden'); } });
  for (const [index, token] of invalid.entries()) {
    const handler = createReceiver({ token, forumOrigins: ['https://deny.example'], catalog, repository: unavailable, receipts: unavailable });
    assert.equal((await handler(request('catalog'))).status, 503, `invalid case ${index}`);
  }
  assert.equal(calls, 0);
});

test('service token bounds accept 32 and 256 URL-safe characters with valid authentication', async () => {
  for (const token of ['A_0-'.repeat(8), 'a_Z-0'.repeat(51) + '_']) {
    const handler = createConfiguredReceiver({ ...environment, WEBSITE_PUBLISHING_TOKEN: token }, { fetch: gitService().fetch });
    const response = await handler(request('catalog', undefined, undefined, { authorization: `Bearer ${token}` }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { categories: siteCatalog.categories, sharedTags: siteCatalog.sharedTags });
  }
});

test('direct receiver also refuses a missing or empty list of private origins', async () => {
  const token=environment.WEBSITE_PUBLISHING_TOKEN;
  for(const forumOrigins of [undefined, [], [''], [environment.WEBSITE_PUBLIC_ORIGIN]]){
    const receive=createReceiver({token,catalog,repository:{publicOrigin:environment.WEBSITE_PUBLIC_ORIGIN},receipts:{},forumOrigins});
    const response=await receive(request('catalog',undefined,undefined,{authorization:'Bearer wrong'}));
    assert.equal(response.status,503);
  }
});

const publicOrigin = 'https://herarchive.feminism-nv.top';
const categories = JSON.parse(readFileSync(new URL('../data/reading_categories.json', import.meta.url), 'utf8')).map(row => row.name);

test('the library serves the five directory choices without a private environment entry', async () => {
  const env = { ...environment, WEBSITE_PUBLIC_ORIGIN: publicOrigin };
  delete env.WEBSITE_PUBLISHING_FORUM_ORIGINS;
  const handler = createConfiguredReceiver(env, { fetch: gitService().fetch });
  assert.equal((await handler(request('catalog', undefined, undefined, {authorization: ''}))).status, 401);
  const response = await handler(request('catalog'));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).categories, categories);
  for (const overrides of [
    { WEBSITE_PUBLIC_ORIGIN: 'https://website.example' },
    { WEBSITE_PUBLISHING_ENABLED: 'false' }, { WEBSITE_R2_BUCKET: '' },
    ...['', ' ', 'invalid', publicOrigin, 'https://deny.example\n'].map(WEBSITE_PUBLISHING_FORUM_ORIGINS => ({ WEBSITE_PUBLISHING_FORUM_ORIGINS })),
  ]) {
    const closed = createConfiguredReceiver({ ...env, ...overrides }, { fetch: gitService().fetch });
    assert.equal((await closed(request('catalog'))).status, 503);
  }
});

test('the configured library also offers only current categories', async () => {
  const handler = createConfiguredReceiver(environment, { fetch: gitService().fetch });
  assert.deepEqual((await (await handler(request('catalog'))).json()).categories, categories);
});

test('library host checks apply before single and batch writes, even with an extra private list', async () => {
  const disallowed = ['not-public', 'feminism-nv', 'top'].join('.');
  for (const forumOrigins of [undefined, ['https://deny.example']]) {
    const remote = gitService({slugs:true}), store = memoryObjects();
    const repository = createGitHubRepository({ token: 'synthetic', owner:'site-owner', repo:'site-repo', branch:'main', publicOrigin, fetch:remote.fetch });
    const handler = createReceiver({ token:environment.WEBSITE_PUBLISHING_TOKEN, forumOrigins, repository,
      receipts:createReceipts(store), catalog:siteCatalog });
    const post = { ...fixture(), section:'posts', categories:[categories[1]], comments:[] };
    for (const change of [
      {title:disallowed}, {author:disallowed}, {sourceUrl:'https://' + disallowed + '/'},
      {section:'group-affairs', categories:[], html:'<p>' + disallowed + '</p>'},
      {comments:[disallowed.replaceAll('.', '&#46;')]}, {html:disallowed.replaceAll('.', '%2e')},
      ...(forumOrigins ? [{title:'deny.example'}] : []),
    ]) {
      const item = {...post, ...change};
      assert.equal((await handler(request('publish',item))).status,400);
      assert.equal((await handler(request('publish-batch',{version:1,confirmed:true,items:[item]}))).status,400);
    }
    assert.equal(remote.calls.length,0);
    assert.equal(store.data.size,0);
    const sent = await handler(request('publish',{...post,html:'<p>' + publicOrigin + '</p>'}));
    assert.equal(sent.status,200);
    const {articleId,revision}=await sent.json();
    const updated = await handler(request('publish',{...post,articleId,expectedRevision:revision,replaceCategories:true,categories:[categories[2]]}));
    assert.equal(updated.status,200);
    assert.equal((await updated.json()).articleId,articleId);
  }
});
