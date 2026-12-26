import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createSearch } from '../static/js/search-tools.js';

test('exact titles come before title or alias matches, metadata and body, keeping index order for ties', () => {
  const items = [
    { title: '甲', content: '爱女' }, { title: '乙', tags: ['爱女'] },
    { title: '丙', summary: '文'.repeat(150) + '爱女' }, { title: '关于“爱女”运用' },
    { title: '爱女', section: 'lexicon' }, { title: '丁', aliases: ['爱女'] },
    { title: '戊', description: '爱女' }, { title: '己' },
  ];
  assert.deepEqual(createSearch('爱女').rank(items).map(i => i.title), ['爱女', '关于“爱女”运用', '丁', '乙', '戊', '甲', '丙']);
  assert.equal(items[0].title, '甲');
  assert.deepEqual(createSearch('  ').rank(items), items);
});

test('multiword queries include aliases, authors, categories and full-width Latin spellings', () => {
  const items = [
    { title: '甲', author: '乙', readingCategories: ['Herstory'] },
    { title: '乙', aliases: ['ＨＥＲＳＴＯＲＹ'] }, { title: '乙' },
  ];
  assert.deepEqual(createSearch(' herstory  乙 ').rank(items), [items[1], items[0]]);
  assert.equal(createSearch('１０ＢＴ').rank([{ title: '10bt 在此' }, { title: '10bt' }])[0].title, '10bt');
});

test('excerpt finds the matching passage, preserves spelling, escapes HTML and treats punctuation literally', () => {
  const html = createSearch('bt [x]').excerpt({content: '文'.repeat(280) + '<img>ＢＴ & [x]' + '文'.repeat(180)});
  assert.match(html, /^….{0,30}&lt;img&gt;<mark>ＢＴ<\/mark> &amp; <mark>\[x\]<\/mark>.*…$/);
  assert.ok(html.length < 200);
  assert.equal(createSearch('abc').excerpt({description:'<b>&', content:'全文'}), '&lt;b&gt;&amp;');
  assert.equal(createSearch('fi').excerpt({content:'ﬃle'}), '<mark>ﬃ</mark>le');
});

test('title-only matches use clean previews, while body matches show the original passage', () => {
  const post = {
    title: '文库文章', preview: '首段 & 下文', summary: '链接：图注 文库文章',
    content: '图注 ' + '读'.repeat(240) + '藏在正文的词句',
  };
  assert.equal(createSearch('文库文章').excerpt(post), '首段 &amp; 下文');
  const body = createSearch('藏在正文');
  assert.deepEqual(body.rank([post]), [post]);
  assert.match(body.excerpt(post), /<mark>藏在正文<\/mark>/);
});

const source = readFileSync(new URL('../static/js/browse-history.js', import.meta.url), 'utf8');

function visit(history, href = 'https://example.test/posts/') {
  const listeners = {};
  const listen = (name, handler) => { listeners[name] = handler; };
  const document = { addEventListener: listen, links: [] };
  const location = new URL(href);
  const window = {
    history, location, document, addEventListener: listen, scrollY: 750,
    scrollTo({top}) { this.scrollY = top; },
    requestAnimationFrame(callback) { callback(); },
  };
  runInNewContext(source, { window, history, location, document, URL, requestAnimationFrame: window.requestAnimationFrame });
  return { browse: window.libraryBrowse, listeners, window };
}

test('return state belongs to one history entry, respects other state and stops repositioning on interaction', () => {
  const history = {state: {other: 7}, replaceState(state) { this.state = state; }};
  const list = visit(history);
  list.browse.register('archive', () => ({query: '女', page: 2}));
  list.listeners.pagehide();
  assert.equal(history.state.other, 7);
  const back = visit(history);
  assert.equal(back.browse.saved.archive.page, 2);
  assert.equal(back.browse.saved.archive.query, '女');
  back.window.scrollY = 0;
  back.browse.restore();
  assert.equal(back.window.scrollY, 750);
  back.listeners.wheel();
  back.window.scrollY = 90;
  back.browse.restore();
  assert.equal(back.window.scrollY, 90);
  assert.equal(visit(history, 'https://example.test/posts/?category=A').browse.saved.archive, undefined);
  assert.equal(visit({state: null}).browse.saved.archive, undefined);
});

test('return follows the same link when an earlier item changes height or order', () => {
  const history = {state: null, replaceState(state) { this.state = state; }};
  const from = visit(history);
  from.browse.register('homeCategory', () => 'Herstory');
  let top = 125;
  const link = {
    href: 'https://example.test/posts/1/',
    getAttribute: () => '/posts/1/',
    hasAttribute: () => false,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({top}),
    closest: selector => selector === '[id]' ? {id: 'home-posts-5'} : link,
  };
  from.listeners.click({target: link});
  const back = visit(history);
  back.window.document.getElementById = id => {
    assert.equal(id, 'home-posts-5');
    return {querySelectorAll: () => [link]};
  };
  top = 270;
  back.browse.restore();
  assert.equal(back.browse.saved.homeCategory, 'Herstory');
  assert.equal(back.window.scrollY, 750 + 270 - 125);
});

test('sticky navigation uses the saved scroll offset, including a retry after interaction', () => {
  const history = {state: null, replaceState(state) { this.state = state; }};
  const list = visit(history);
  list.browse.register('archive', () => ({query: '女权', page: 2}));
  const nav = {
    href: 'https://example.test/search/', hasAttribute: () => false,
    closest: selector => selector === 'a[href]' ? nav : null,
    getAttribute: () => '/search/', getBoundingClientRect: () => ({top: 6}),
  };
  list.listeners.click({target: nav});
  const back = visit(history);
  assert.equal(back.browse.saved.anchor, undefined);
  back.window.scrollY = 0;
  back.listeners.pointerdown();
  back.browse.resumeRestore();
  back.browse.restore();
  assert.equal(back.window.scrollY,750);
  back.listeners.wheel();
  back.window.scrollY = 112;
  back.browse.restore();
  assert.equal(back.window.scrollY,112);
});

test('global search retries both loading failures and restores the expanded list only on success', async () => {
  const code = readFileSync(new URL('../static/js/search.js', import.meta.url), 'utf8');
  for (const cause of ['tools', 'index']) {
    const history = {state: null, replaceState(state) { this.state = state; }};
    const url = 'https://example.test/search/?q=test';
    const first = visit(history, url);
    first.browse.register('search', () => ({shown: 40}));
    first.listeners.pagehide();
    const {window, listeners} = visit(history, url);
    window.scrollY = 0;
    const nodes = {};
    const element = id => nodes[id] ??= {
      dataset: {}, addEventListener(name, fn) { this[name] = fn; },
      replaceChildren() { this.html = ''; },
      insertAdjacentHTML(_, s) { this.html += s; },
    };
    const document = {querySelector: element, getElementById: element, querySelectorAll: () => []};
    let fail = true;
    window.loadLibrarySearch = async () => {
      if (fail && cause === 'tools') throw Object.assign(new Error(), {name: 'SearchToolsError'});
      return {createSearch};
    };
    const fetch = async () => ({
      ok: !fail || cause !== 'index',
      json: () => Array.from({length: 46}, (_, i) => ({title: 'test ' + i, url: '/posts/' + i + '/'})),
    });
    runInNewContext(code, {window, document, location: window.location, URLSearchParams, AbortSignal, fetch});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nodes.searchRetry.hidden, false);
    assert.match(nodes.searchMeta.textContent, cause === 'tools' ? /搜索功能/ : /搜索数据/);
    assert.equal(window.scrollY, 0);
    listeners.pointerdown();
    fail = false;
    nodes.searchRetry.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nodes.searchRetry.hidden, true);
    assert.equal(nodes.searchResults.html.match(/<article /g).length, 40);
    assert.equal(window.scrollY, 750);
  }
});

test('a missing home section or ambiguous link restores the saved offset instead of a duplicate', () => {
  const link = {getAttribute: () => '/news/1/', getClientRects: () => [{}], getBoundingClientRect: () => ({top: 280})};
  for (const id of ['home-catalog-news', undefined]) {
    const anchor = {href: '/news/1/', id, top: 95};
    const back = visit({state: {libraryBrowse: {url:'https://example.test/posts/', y: 1400, anchor}}});
    back.window.document.links = id ? [link] : [link, link];
    back.window.document.getElementById = () => null;
    back.browse.restore();
    assert.equal(back.window.scrollY, 1400);
  }
});

// Exercise the directory's own handlers with a scroll range that grows when
// a picture loads, without requiring a network service or a browser in CI.
function directory(saved = {}) {
  function node(children = {}) {
    const props = new Map();
    return {
      on: {}, addEventListener(name, handler) { this.on[name] = handler; },
      querySelector: key => children[key] || null, querySelectorAll: () => [],
      setAttribute: key => props.set(key, true), hasAttribute: key => props.has(key),
      removeAttribute: key => props.delete(key), focus() {},
    };
  }
  const title = node(), content = node(), image = node(), back = node(), pager = node();
  content.querySelectorAll = key => key === 'img' ? [image] : [];
  const body = {max: 900, set scrollTop(n) { this.top = Math.min(this.max, n); }, get scrollTop() { return this.top; }};
  const dialog = node({
    '[data-lexicon-title]': title, '[data-lexicon-content]': content, '[data-lexicon-mark]': node(),
    '[data-lexicon-back]': back, '[data-lexicon-close]': node(), '.lexicon-dialog__body': body,
  });
  dialog.showModal = () => { dialog.open = true; };
  const root = node({
    '[data-lexicon-data]': {textContent: JSON.stringify(['A','B'].map(title => ({title, url:'/lexicon/'+title+'/'})))},
    '.lexicon-dialog': dialog, '.lexicon-pager': pager,
    '.lexicon-summary': {getBoundingClientRect: () => ({top: -176})},
    '.lexicon-letters': {getBoundingClientRect: () => ({top: 0}), classList: {contains: () => false}},
  });
  const rows = Array.from({length:31}, () => node());
  const group = {querySelectorAll: () => rows, querySelector: () => rows.find(row => !row.hidden)};
  root.querySelectorAll = key => key === '.lexicon-group' ? [group] : [];
  const document = node({
    '.lexicon-directory': root,
    '.publication-interior-nav': {getBoundingClientRect: () => ({bottom:63})},
  });
  let snapshot;
  const window = {
    libraryBrowse: {saved, register(name, read) { snapshot = read; }},
    scrollBy({top}) { this.delta = top; },
  };
  const code = readFileSync(new URL('../static/js/lexicon.js', import.meta.url), 'utf8');
  runInNewContext(code.replace(/^import .*$/m, ''), {
    window, document, commentMark: () => '', requestAnimationFrame: fn => fn(),
    fetch: async () => ({ok:true, text: async () => ''}),
    DOMParser: class { parseFromString() { return node({'.article-content': {innerHTML: '释义'}}); } },
  });
  const open = name => root.on.click({
    target: {closest: () => ({getAttribute: () => '/lexicon/'+name+'/'})}, preventDefault() {},
  });
  return {body, title, dialog, image, snapshot, open, back, pager, rows, window};
}

test('nested terms survive a page return, late images, user scroll and closing the dialog', async () => {
  const loaded = () => new Promise(resolve => setImmediate(resolve));
  const from = directory();
  from.open('A'); await loaded();
  from.body.scrollTop = 670;
  from.open('B'); await loaded();
  assert.equal(from.body.scrollTop, 0);
  from.body.scrollTop = 410;
  const state = {lexicon: structuredClone(from.snapshot())};
  const resumed = directory(state);
  resumed.body.max = 100;
  await loaded();
  assert.equal(resumed.title.textContent, 'B');
  assert.equal(resumed.body.scrollTop, 100);
  resumed.body.max = 900;
  resumed.image.on.load();
  assert.equal(resumed.body.scrollTop, 410);
  resumed.back.on.click(); await loaded();
  assert.equal(resumed.title.textContent, 'A');
  assert.equal(resumed.body.scrollTop, 670);
  resumed.dialog.on.wheel();
  resumed.body.scrollTop = 200;
  resumed.image.on.load();
  assert.equal(resumed.body.scrollTop, 200);
  resumed.dialog.open = false;
  resumed.dialog.on.close();
  assert.equal(resumed.snapshot().stack.length, 0);
  resumed.open('A'); await loaded();
  assert.equal(resumed.body.scrollTop, 0);
  state.lexicon.stack[0].url = '/lexicon/removed/';
  assert.ok(!directory(state).dialog.open);
});

test('paging with a collapsed alphabet brings the results below the sticky header', () => {
  const view = directory();
  const turn = name => view.pager.on.click({target: {closest: () => ({hasAttribute: key => key === 'data-lexicon-'+name})}});
  turn('next');
  assert.equal(view.rows[30].hidden, false);
  assert.equal(view.window.delta, -176 - 63 - 8);
  turn('prev');
  assert.equal(view.rows[0].hidden, false);
  assert.equal(view.rows[30].hidden, true);
});

test('a complete English phrase in the body takes precedence over an isolated common word in the preview', () => {
  const passage = 'The Establishment went right-wing';
  const article = {
    title: '演讲', preview: 'The introduction came first.',
    content: 'The opening text. ' + '中文译文。'.repeat(80) + passage + ', and the backlash came.',
  };
  const search = createSearch('the   Establishment went RIGHT-wing');
  assert.deepEqual(search.rank([article]), [article]);
  const excerpt = search.excerpt(article);
  assert.ok(excerpt.replace(/<\/?mark>/g, '').includes(passage));
  assert.match(excerpt, /<mark>[^<]*Establishment/);
  assert.doesNotMatch(excerpt, /introduction/);
});

const linksFor = (query, item) => {
  const html = createSearch(query).excerpt({url:'/posts/123/', ...item});
  return [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*><mark>(.*?)<\/mark><\/a>/g)]
    .map(([,href, text]) => ({link: new URL(href,'https://archive.example'), text}));
};

test('each highlighted occurrence links to its own passage, including repeated sentences', async () => {
  const item = {content:'第一章。' + '相同'.repeat(70)};
  const hits = linksFor('相同', item);
  assert.ok(hits.length >= 40);
  const {locateSearchHit} = await import('../static/js/search-hit.js');
  assert.equal(hits[30].link.pathname, '/posts/123/');
  assert.notEqual(hits[30].link.hash, hits[31].link.hash);
  const text = '\n  第一章。\n  ' + '相同'.repeat(70);
  assert.deepEqual(locateSearchHit(text, hits[30].link.hash), {start:70, end:72});
  assert.deepEqual(locateSearchHit(text, hits[31].link.hash), {start:72, end:74});
});

test('the original English match survives split lines and a matching phrase in the introduction', async () => {
  const phrase = 'The Establishment went right-wing';
  const hits = linksFor('the  establishment went RIGHT-wing', {
    preview:'the introduction', content:'English. ' + phrase + '.',
  });
  assert.deepEqual(hits.map(v=>v.text), [phrase]);
  const {locateSearchHit} = await import('../static/js/search-hit.js');
  const source = phrase+'. English.\nThe Establishment\n   went right-wing.';
  const result = locateSearchHit(source,hits[0].link.hash);
  assert.equal(source.slice(result.start,result.end),'The Establishment\n   went right-wing');
  assert.equal(locateSearchHit('This passage was removed.',hits[0].link.hash),null);
});

test('multiple terms use original spelling and safely encode punctuation in links', async () => {
  const hits = linksFor('bt [x]',{content:'“ＢＴ” <img> 和 [x] " & 100% 🚀'});
  assert.deepEqual(hits.map(v=>v.text), ['ＢＴ','[x]']);
  const {locateSearchHit} = await import('../static/js/search-hit.js');
  const text = '“ＢＴ” <img> 和 [x] " & 100% 🚀';
  assert.deepEqual(locateSearchHit(text,hits[1].link.hash),{start:13,end:16});
  assert.equal(locateSearchHit(text,'#comments'),null);
  assert.equal(locateSearchHit(text,'#search-hit=%FF'),null);
  assert.deepEqual(linksFor('作者',{author:'作者',content:'文章'}),[]);
});


test('a title match does not hide the only link into the matching body passage', async () => {
  const hits = linksFor('女性研究', {
    title:'女性研究还是女性解放研究', preview:'导言', content:'导言。正文谈到女性研究。',
  });
  assert.equal(hits.length,1);
  const {locateSearchHit} = await import('../static/js/search-hit.js');
  assert.deepEqual(locateSearchHit('导言。正文谈到女性研究。',hits[0].link.hash),{start:7,end:11});
});

test('archive hits target their own numbered page and keep duplicate replies distinct', async () => {
  const {locateSearchHit} = await import('../static/js/search-hit.js');
  const pages = ['出让话语权。', '🤣🤝重新掌握话语权。女创组的回复。女创组也有提问。'];
  const item = {section:'allsis', url:'/allsis/topics/123/1/', content:pages.join(' '),
    pageStarts:[0, pages[0].length + 1]};
  const both = linksFor('话语权',item);
  assert.equal(both[0].link.pathname, item.url);
  const hits = linksFor('女创组',item);
  assert.equal(hits.length,2);
  for (const [i,hit] of hits.entries()) {
    assert.equal(hit.link.pathname,'/allsis/topics/123/2/');
    assert.equal(locateSearchHit(pages[1],hit.link.hash).start,
      i ? pages[1].lastIndexOf('女创组') : pages[1].indexOf('女创组'));
  }
  assert.equal(linksFor('重新掌握',item)[0].link.pathname,'/allsis/topics/123/2/');
});

test('a removed or ambiguous passage must not select an unrelated occurrence', async () => {
  const {locateSearchHit} = await import('../static/js/search-hit.js');
  const passage = '她与其它学者一起讨论女性解放。';
  const hash = linksFor('其它',{content:passage})[0].link.hash;
  assert.equal(locateSearchHit('她与别的学者一起讨论女性解放。在其它压迫结构中。',hash),null);
  assert.equal(locateSearchHit('序言。'+passage+passage,hash),null);
  assert.equal(locateSearchHit('序言。'+passage,hash).start,5);
});

test('context from the indexed original is used even if a shortened preview has the same word', async () => {
  const item = {title:'学习', preview:'学习。',content:'第一节学习理论，第二节学习。'};
  const hit = linksFor('学习',item)[0];
  const {locateSearchHit} = await import('../static/js/search-hit.js');
  assert.equal(locateSearchHit(item.content,hit.link.hash).start,3);
  const escaped = {summary:'Women&#39;s',content:"Women's"};
  assert.deepEqual(createSearch('39').rank([escaped]),[]);
  assert.deepEqual(linksFor('39',escaped),[]);
  const inIntro = {summary:'本文谈学习',content:'正文开头。本文谈学习'};
  const inBody = {summary:'正文开头',content:'正文开头。本文谈学习'};
  assert.deepEqual(createSearch('学习').rank([inBody,inIntro]),[inIntro,inBody]);
});

test('the entire long match fits in an excerpt and remains a valid destination', async () => {
  const {locateSearchHit} = await import('../static/js/search-hit.js');
  for (const size of [108,130,300]) {
    const text = '前'.repeat(50) + '句'.repeat(size) + '后文';
    const hits = linksFor('句'.repeat(size),{content:text});
    assert.equal(hits.length,1);
    assert.equal(hits[0].text.length,size);
    assert.deepEqual(locateSearchHit(text,hits[0].link.hash),{start:50,end:50+size});
  }
});

test('repeated searches reuse normalized body text and preserve spelling and order', () => {
  let reads = 0;
  const item = {title:'原文', url:'/posts/1/', get content() { reads++; return '第一段 ＡＢＣ 女权'; }};
  assert.deepEqual(createSearch('abc').rank([item]), [item]);
  const before = reads;
  assert.deepEqual(createSearch('女权').rank([item]), [item]);
  assert.equal(reads, before);
  assert.match(createSearch('abc').excerpt(item), /<mark>ＡＢＣ<\/mark>/);
});
