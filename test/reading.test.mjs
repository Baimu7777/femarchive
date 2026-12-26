import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

test('display excerpts skip bare links, captions and imported replies and leave the searchable text intact', t => {
  if (spawnSync('hugo', ['version']).error?.code === 'ENOENT') return t.skip('Hugo unavailable');
  const dir = mkdtempSync(join(tmpdir(), 'reading-fixture-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  for (const folder of ['layouts/partials','layouts/_default','layouts/_markup','static/images','content/posts','content/lexicon','data']) {
    mkdirSync(join(dir,folder), {recursive:true});
  }
  for (const file of ['preview-text', 'article-related', 'publication-term-url', 'publication-tags', 'reading-categories']) {
    const path = 'layouts/partials/' + file + '.html';
    copyFileSync(path, join(dir,path));
  }
  const put = (file, data) => writeFileSync(join(dir,file),data);
  copyFileSync('layouts/_markup/render-image.html', join(dir,'layouts/_markup/render-image.html'));
  put('static/images/sample.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yWuoAAAAASUVORK5CYII=', 'base64'));
  const sample=readFileSync(join(dir,'static/images/sample.png'));
  const sha256=createHash('sha256').update(sample).digest('hex');
  put('static/images/replaced.png',sample);
  put('data/news_image_captions.json',JSON.stringify({
    '/images/sample.png':{page:'123',sha256,text:'活动网点'},
    '/images/replaced.png':{page:'123',sha256:'0'.repeat(64),text:'过期图说'},
  }));
  mkdirSync(join(dir,'content/news'));
  put('content/news/one.md','---\ntitle: 图说测试\nslug: "123"\n---\n![](/images/sample.png)\n\n![原有说明](/images/sample.png)\n\n![](/images/replaced.png)');
  put('content/news/two.md','---\ntitle: 其它报道\nslug: "124"\n---\n![](/images/sample.png)');
  copyFileSync('layouts/index.json.json', join(dir,'layouts/index.json.json'));
  put('hugo.toml', 'baseURL="https://example.test/"\n[outputs]\nhome=["HTML", "JSON"]\n[markup.goldmark.renderer]\nunsafe=true\n');
  put('data/reading_categories.json','[{"name":"Herstory","articles":[]},{"name":"女思女论","articles":[]}]');
  put('layouts/_default/single.html',
    '<aside>{{ partial "preview-text.html" (dict "page" . "limit" 110) }}</aside><main>{{ .Content }}</main>{{ partial "article-related.html" . }}');
  put('content/lexicon/term.md','---\ntitle: 专题\naliases: ["又名"]\n---\n词条');
  const article = (id, fields, body = '正文') => put('content/posts/' + id + '.md', '---\ntitle: 标题' + id + '\n' + fields + '\n---\n' + body);
  article('1','categories: [Herstory]\ntags: [专题]\nrelated_reading: ["/posts/4/", "/posts/1/", "/posts/4/"]',
    '链接：[https://example.test/](https://example.test/)\n\n## 标题1\n\n网站首页截图\n\n1. 这里是文章开头。接着是下一句。\n\n<p class="douban-comments-title">评论交流区</p>\n\n<div class="mycard"><div class="mycard__content"><p>回复</p></div></div>');
  article('2','categories: [女思女论]\ntags: [又名]');
  article('3','categories: [Herstory]\ndescription: 编者所写的摘要。');
  article('4','categories: [女思女论]');
  article('5','categories: [Herstory]\ndraft: true');
  article('6','categories: [女思女论]','![不该进入摘要的图片说明](/images/sample.png)\n\n正文从这句话开始，图片标记不得出现在文章摘要。');
  article('7','categories: [女思女论]', '例子中含有 &quot;英文引号&quot; &amp; 符号。');
  article('10', 'categories: [女思女论]\nhistory_id: /posts/prior/\nmerged_from: ["/posts/older/"]', '原文'.repeat(440) + '全国妇联');
  article('9','categories: [女思女论]', "Women&#39;s rights, &amp; the literal text &amp;quot;.");
  mkdirSync(join(dir,'layouts/shortcodes'));
  for (const name of ['card','quote','quote-center','commentsection']) {
    const file = 'layouts/shortcodes/'+name+'.html';
    copyFileSync(file,join(dir,file));
  }
  article('8','categories: [女思女论]', [
    '{{< card >}}The Establishment went right-wing, and the backlash came.{{< /card >}}',
    '这是译文，列表仍然显示原来的中文摘要。',
    '{{< quote >}}Original &amp; quoted words{{< /quote >}}',
    '{{< quote-center >}}A second quotation{{< /quote-center >}}',
    '{{< commentsection >}}',
    '{{< card >}}Comment in the same layout{{< /card >}}',
    'An existing searchable appendix follows the discussion.',
  ].join('\n\n'));
  execFileSync('hugo',['--quiet'],{cwd:dir});
  const index = JSON.parse(readFileSync(join(dir, 'public/index.json'), 'utf8'));
  const getPost = id => index.find(item => item.url === '/posts/' + id + '/');
  assert.equal(getPost(1).preview, '这里是文章开头。接着是下一句。');
  assert.equal(getPost(8).preview,'这是译文，列表仍然显示原来的中文摘要。');
  assert.match(getPost(8).content,/The Establishment went right-wing/);
  assert.match(getPost(8).content,/Original & quoted words/);
  assert.match(getPost(8).content,/A second quotation/);
  assert.doesNotMatch(getPost(8).content,/Comment in the same layout/);
  assert.match(getPost(8).content,/existing searchable appendix/);
  assert.match(getPost(1).content, /https:\/\/example\.test\//);
  assert.equal(getPost(7).preview, '例子中含有 "英文引号" & 符号。');
  assert.equal(getPost(7).summary, getPost(7).preview);
  assert.equal(getPost(9).summary, "Women's rights, & the literal text &quot;.");
  const publicData = file => JSON.parse(readFileSync(join(dir, 'public',file),'utf8'));
  const shelf = publicData('reading.json');
  assert.deepEqual(shelf.find(item => item.url==='/posts/10/'), {
    title:'标题10',url:'/posts/10/',historyId:'/posts/prior/',mergedFrom:['/posts/older/']
  });
  assert.ok(shelf.every(row => !('content' in row) && row.url!=='/posts/5/'));
  for (const kind of ['news','figures','lexicon','posts']) {
    assert.deepEqual(publicData('search/'+kind+'.json'), index.filter(row => row.section===kind));
  }
  assert.ok(getPost(10).summary.length<=130);
  assert.ok(getPost(10).content.endsWith('全国妇联'));
  const read = id => readFileSync(join(dir,'public/posts/' + id + '/index.html'),'utf8');
  const news = readFileSync(join(dir,'public/news/123/index.html'),'utf8');
  assert.match(news,/alt="活动网点"/);
  assert.match(news,/<figcaption[^>]*>活动网点<\/figcaption>/);
  assert.match(news,/alt="原有说明"/);
  assert.doesNotMatch(news,/过期图说/);
  assert.match(index.find(row=>row.url==='/news/123/').content,/活动网点/);
  assert.doesNotMatch(index.find(row=>row.url==='/news/124/').content,/活动网点/);
  const imagePost = read(6);
  assert.match(imagePost, /<aside>正文从这句话开始，图片标记不得出现在文章摘要。<\/aside>/);
  assert.match(imagePost, /<img\b[^>]*\bwidth="1"[^>]*\bheight="1"/);
  const html = read(1);
  assert.match(html, /<aside>这里是文章开头。接着是下一句。<\/aside>/);
  assert.match(html, /<main>[\s\S]*https:\/\/example\.test\/[\s\S]*评论交流区/);
  assert.match(read(3), /<aside>编者所写的摘要。<\/aside>/);
  const related = html.split('</main>')[1];
  assert.deepEqual([...related.matchAll(/href="([^"]+)"/g)].map(m => m[1]), ['/posts/4/', '/posts/2/', '/posts/3/']);
});

test('progress measures the scrollable article area after the sticky header', async () => {
  const { readingFraction } = await import('../static/js/reading.js');
  assert.equal(readingFraction(100, 2690, 60, 750), 0);
  assert.equal(readingFraction(60, 2690, 60, 750), 0);
  assert.equal(readingFraction(-940, 2690, 60, 750), 0.5);
  assert.equal(readingFraction(-3000, 2690, 60, 750), 1);
  assert.equal(readingFraction(-100, 300, 60, 750), 0);
});

test('body cards count toward progress, late images realign a resume until the reader moves', () => {
  const source = readFileSync(new URL('../static/js/reading.js', import.meta.url), 'utf8');
  const events = {}, listen = (name, fn) => { events[name] = fn; };
  const window = {scrollY: 0, addEventListener: listen, scrollBy({top}) { this.scrollY += top; }};
  let growth = 0;
  const box = (top, height) => ({top: top - window.scrollY, bottom: top + height - window.scrollY, height});
  const quote = {getBoundingClientRect: () => box(0, 1000 + growth)};
  const paragraph = {getBoundingClientRect: () => box(1000 + growth, 400)};
  const comments = {getBoundingClientRect: () => box(2700 + growth, 80)};
  const body = {
    getBoundingClientRect: () => box(0, 4700 + growth), children: [quote, paragraph, comments],
    querySelector: selector => selector.includes('.mycard') ? quote : selector.includes('douban-comments-title') ? comments : null,
    addEventListener: listen,
  };
  const button = {addEventListener() {}, setAttribute() {}, querySelector: () => ({})};
  let bar;
  const nav = {getBoundingClientRect: () => ({bottom: 52}), append(el) { bar = el; }};
  const document = {
    querySelector: selector => ({'.article-content': body, '.publication-interior-nav': nav})[selector],
    createElement: () => ({style: {}, setAttribute(key, value) { this[key] = value; }}),
    addEventListener: listen,
  };
  let stored = JSON.stringify({progress: {at: 1, fraction: 0.55, version: '1', block: 1, offset: 0.25}});
  runInNewContext(source.replace(/^export /gm, '') + '\nmountArticle(actions);', {
    actions: {dataset: {url: '/posts/1/', version: '1'}, querySelector: () => button},
    document, window, innerHeight: 760, history: {replaceState() {}},
    location: {pathname: '/posts/1/', search: '', hash: '#continue-reading'},
    localStorage: {getItem: () => stored, setItem(key, value) { stored = value; }},
    ResizeObserver: class { observe() {} }, requestAnimationFrame: fn => fn(),
    setTimeout() {}, clearTimeout() {},
  });
  assert.equal(window.scrollY, 1040);
  growth = 300;
  events.load();
  events.scroll();
  events.pagehide();
  assert.equal(window.scrollY, 1340);
  assert.equal(bar.hidden, false);
  assert.equal(bar['aria-valuenow'], '60');
  assert.equal(JSON.parse(stored).progress.at, 1);
  window.scrollY += 100;
  events.scroll();
  events.load();
  events.pagehide();
  assert.equal(window.scrollY, 1440);
  assert.equal(JSON.parse(stored).progress.fraction, 1500 / 2300);
});

test('only current public pages appear in the local list and clearing progress preserves the bookmark', async () => {
  const { changeRecord, readingList } = await import('../static/js/reading.js');
  const records = new Map();
  const storage = {getItem: k => records.get(k), setItem: (k,v) => records.set(k,v), removeItem: k => records.delete(k)};
  const one = '/posts/1/';
  const two = '/posts/2/';
  const catalog = [{url:one,title:'文章'}, {url:two,title:'新文'}, {url:'//example.test/',title:'不可用'}];
  for (const path of [one,two,'/posts/3/','//example.test/']) changeRecord(storage,path,'bookmark',path === two ? 200 : 100);
  changeRecord(storage,one,'progress',{fraction:0.32, at:300});
  assert.deepEqual(readingList(storage,catalog,'bookmark').map(item=>item.url),[two,one]);
  assert.deepEqual(readingList(storage,catalog,'progress').map(item=>item.url),[one]);
  changeRecord(storage,one,'progress',null);
  assert.equal(readingList(storage,catalog,'progress').length,0);
  assert.equal(readingList(storage,catalog,'bookmark').length,2);
  changeRecord(storage,one,'bookmark',null);
  assert.equal(readingList(storage,catalog,'bookmark').length,1);
  for (const key of records.keys()) records.set(key,'invalid');
  assert.deepEqual(readingList(storage,catalog,'bookmark'),[]);
});

test('a section move keeps reading data under its original key but opens the new URL', async () => {
  const {changeRecord, readingList} = await import('../static/js/reading.js');
  const records = new Map();
  const storage = {getItem: k => records.get(k), setItem: (k,v) => records.set(k,v), removeItem: k => records.delete(k)};
  const historyId = '/figures/263010/';
  const url = '/lexicon/moved/';
  const catalog = [{url, historyId, title:'Cell 16'}];
  changeRecord(storage, historyId, 'bookmark', 90);
  changeRecord(storage, historyId, 'progress', {fraction:0.4, version:'1', at:100});
  const [item] = readingList(storage, catalog, 'bookmark');
  assert.equal(item.url, url);
  assert.equal(item.progress.fraction, 0.4);
  changeRecord(storage, item.historyId, 'bookmark', null);
  assert.deepEqual(readingList(storage, catalog, 'bookmark'), []);
  assert.equal(readingList(storage, catalog, 'progress')[0].url, url);
  assert.equal(records.size, 1);
});

test('a merged entry combines both histories without reviving a removed bookmark', async () => {
  const {changeRecord, readingList} = await import('../static/js/reading.js');
  const data = new Map();
  const storage = {getItem: k => data.get(k), setItem: (k,v) => data.set(k,v), removeItem: k => data.delete(k)};
  const url = '/lexicon/main/', mergedFrom = '/figures/263011/';
  const catalog = [{url, mergedFrom, title:'合并词条'}];
  changeRecord(storage, url, 'bookmark', 50);
  changeRecord(storage, mergedFrom, 'bookmark', 30);
  changeRecord(storage, url, 'progress', {fraction:0.1, at:10});
  changeRecord(storage, mergedFrom, 'progress', {fraction:0.5, at:60, block:2, version:'old'});
  const [item] = readingList(storage, catalog, 'bookmark');
  assert.equal(item.url, url);
  assert.equal(item.time, 50);
  assert.deepEqual(item.progress, {fraction:0.5, at:60});
  assert.equal(data.size, 1);
  changeRecord(storage, url, 'bookmark', null);
  assert.deepEqual(readingList(storage, catalog, 'bookmark'), []);
  assert.equal(readingList(storage, catalog, 'progress').length, 1);
  changeRecord(storage, mergedFrom, 'bookmark', 70);
  const full = {...storage, setItem: () => { throw new Error('full'); }};
  assert.equal(readingList(full, catalog, 'bookmark')[0].time, 70);
  assert.equal(data.size, 2);
});
