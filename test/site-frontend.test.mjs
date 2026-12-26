import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { webRequest } from '../notifications/config.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('a streamed comment body keeps a character that falls across two chunks', async () => {
  const bytes = Buffer.from(JSON.stringify({ comment: '姦如磐石' }));
  const cut = bytes.indexOf(Buffer.from('磐')) + 1;
  const req = { method: 'POST', url: '/api/community', headers: { host: 'archive.test', 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { yield bytes.subarray(0, cut); yield bytes.subarray(cut); } };
  assert.deepEqual(await (await webRequest(req)).json(), { comment: '姦如磐石' });
});

test('a streamed body over the limit is refused', async () => {
  const req = { method: 'POST', url: '/api/community', headers: { host: 'archive.test' },
    async *[Symbol.asyncIterator]() { yield Buffer.alloc(12000, 97); yield Buffer.alloc(12000, 97); } };
  await assert.rejects(webRequest(req), /body limit/);
});

test('an article page asks the comment service for its count once', () => {
  // site.js fills every .waline-comment-count; the comment client must not count again.
  assert.match(read('layouts/partials/waline.html'), /comment: false,/);
  assert.match(read('static/js/site.js'), /commentCountQueued/);
});

test('robots.txt names the sitemap and keeps crawlers off the functions', () => {
  const robots = read('layouts/robots.txt');
  assert.match(robots, /^Disallow: \/api\/$/m);
  assert.match(robots, /^Sitemap: \{\{ "sitemap\.xml" \| absURL \}\}$/m);
  // Entries are kept out of search results by their own noindex tag, which a
  // crawler can only read if it is allowed to fetch the page.
  assert.doesNotMatch(robots, /lexicon/);
});

test('the search index and the search page cover figures as well', () => {
  assert.match(read('layouts/index.json.json'), /slice "posts" "news" "figures"/);
  assert.match(read('layouts/search/list.html'), /data-search-scope="figures"/);
});

test('global search covers terms and public pages from both navigation bars', () => {
  const index = read('layouts/index.json.json');
  assert.match(index, /"lexicon"/);
  assert.match(index, /"aliases"/);
  assert.match(index, /"affairs"/);
  assert.match(read('layouts/search/list.html'), /data-search-scope="lexicon"/);
  for (const file of ['layouts/index.html','layouts/partials/reading-interior-nav.html']) {
    assert.match(read(file), /"search-link.html"/);
  }
});

test('home update notices open the matching article and wait for read state before appearing', () => {
  const meta = read('layouts/partials/publication-home-meta.html');
  assert.match(meta, /<a [^>]*href="{{ .page.RelPermalink }}"[^>]*data-update-path="{{ .page.RelPermalink }}"[^>]*>正文更新<\/a>/);
  for (const template of [meta, read('layouts/partials/card.html')]) {
    assert.match(template, /<[^>]*\bhidden\b[^>]*data-update-path=/);
  }
});

test('the home archive link follows the selected section and resets on 全部', () => {
  const more = { href: 'https://example.test/posts/', setAttribute() {} };
  const buttons = ['', '女思女论', 'Herstory'].map(value => ({
    value, closest() { return this; }, setAttribute() {}, getAttribute() { return value; },
  }));
  const filters = {
    querySelectorAll: () => buttons,
    closest: () => ({ querySelector: () => more }),
    addEventListener(event, handler) { this[event] = handler; },
  };
  const document = {
    documentElement: { classList: { contains: () => true } },
    querySelector: () => filters, getElementById: () => ({}),
    addEventListener() {},
  };
  runInNewContext(read('static/js/site.js'), { document, URL });
  for (const target of [buttons[1], buttons[2], buttons[0]]) {
    filters.click({ target });
    const url = new URL(more.href);
    assert.equal(url.pathname, '/posts/');
    assert.equal(url.searchParams.get('category'), target.value || null);
  }
});

test('news, figures and public group discussions search the full archive within their own section and retain pagination', () => {
  const body = read('layouts/partials/archive-list-body.html');
  for (const template of ['layouts/news/list.html', 'layouts/_default/list.html', 'layouts/group-affairs/list.html']) {
    assert.match(read(template), /partial "archive-list-body.html" \(dict "page" \. "paginator" \$paginator\)/);
  }
  assert.match(body, /if or \$isFigures \$isNews \$isGroupAffairs[\s\S]*data-index-url=.*index\.json/);
  assert.match(body, /data-filter-section="{{ .page.Section }}"/);
  assert.match(body, /data-pagination="#archivePagination"/);
  assert.match(body, /id="archivePagination".*pagination\.html/);
  assert.match(body, /partial "card\.html"/);
});

test('the current layout renders directly without an edition preference or switch', () => {
  const base = read('layouts/_default/baseof.html');
  const home = read('layouts/index.html');
  const footer = read('layouts/partials/footer.html');
  assert.match(base, /<html[^>]*class="{{ if .IsHome }}reading-edition{{ else }}reading-interior{{ end }}"/);
  assert.match(base, /"reading-interior-nav.html"/);
  assert.match(home, /"publication-home.html"/);
  assert.match(home, /女权纲领/);
  const menu = home.match(/<div class="publication-index-menu__links">([\s\S]*?)<\/div>/)[1];
  assert.equal((menu.match(/<a href="#/g) ?? []).length, 8);
  assert.match(menu, /<a href="{{ "downloads\/" \| relLangURL }}"><small aria-hidden="true">09<\/small>文库下载<\/a>/);
  assert.match(home, /indexMenu\.querySelectorAll\('a\[href\^="#"\]'\)/);
  const feedback = home.match(/<section id="feedback"[^>]*>([\s\S]*?)<\/section>/)[1];
  assert.match(feedback, /<details>\s*<summary>\s*<h2 id="feedback-title">[\s\S]*?问题申报\s*<\/h2>\s*<\/summary>/);
  assert.match(feedback, /<\/details>\s*<a class="library-download-link" href="{{ "downloads\/" \| relLangURL }}">[\s\S]*?文库下载/);
  assert.match(footer, /if and \(not \.IsHome\)[^{}]*"downloads"/);
  assert.match(footer, /<span class="footer-wordmark">/);
  assert.doesNotMatch(base+home+footer, /library-edition|edition-switch|publication-classic-grid|mobile-nav\.html|home-hero__classic/);
});

test('each reportable section has a dedicated in-page form, including figures',()=>{
  const article=read('layouts/_default/single.html');
  const sections=article.split('\n').find(line=>line.includes('partial "feedback-article.html"'));
  for(const name of ['posts','lexicon','news','figures'])assert.ok(sections.includes('"'+name+'"'),name);
  assert.ok(!sections.includes('"group-affairs"'));
});

test('the homepage cover has its own screen in the document even before scripts load', () => {
  const css = read('assets/css/main.css');
  const cover = css.match(/^\.home-hero\s*\{([^}]*)\}/m)[1];
  assert.doesNotMatch(cover, /position:\s*(?:fixed|absolute|sticky)/);
  assert.match(cover, /min-height:\s*100vh/);
  assert.match(css, /\.home-hero\s*\{[^}]*min-height:\s*100svh/);
  assert.doesNotMatch(css, /\.home-content\s*\{[^}]*margin-top:\s*100s?vh/);
  assert.match(css, /body\.home-hero-dismissed \.home-hero\s*\{[^}]*display:\s*none/);
});

test('a late homepage initialization leaves the reading position alone', () => {
  const scrolls = [];
  const classList = { contains: name => name === 'body-home' };
  const document = {
    body: { classList }, documentElement: { classList },
    querySelector: () => null, addEventListener() {},
  };
  runInNewContext(read('static/js/site.js'), {
    document, history: {}, location: { hash: '' },
    window: { scrollY: 1040, scrollTo: position => scrolls.push(position) },
  });
  assert.deepEqual(scrolls, []);
});
