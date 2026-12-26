import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { unreadReplyLabel } from '../static/js/comment-unread.js';

const firstVisit = Date.parse('2026-12-01T05:00:00Z');
const recentReply = Date.parse('2026-11-29T13:44:07Z');
const earlierReply = Date.parse('2026-10-31T10:00:00Z');

test('an older browser recovers the November 29 reply after upgrading', () => {
  assert.equal(unreadReplyLabel(4, 4, recentReply, null, firstVisit, true), '新回应');
  assert.equal(unreadReplyLabel(4, null, recentReply, null, firstVisit), '');
  assert.equal(unreadReplyLabel(3, 3, earlierReply, null, firstVisit, true), '');
});

test('a new browser only starts with recent activity', () => {
  assert.equal(unreadReplyLabel(4, null, firstVisit - 10000, null, firstVisit), '新回应');
  assert.equal(unreadReplyLabel(3, null, earlierReply, null, firstVisit), '');
});

test('reading a reply prevents old and new totals from reviving its badge', () => {
  assert.equal(unreadReplyLabel(4, 3, recentReply, recentReply, firstVisit), '');
  assert.equal(unreadReplyLabel(4, 3, 0, recentReply, firstVisit), '');
  assert.equal(unreadReplyLabel(4, 4, recentReply + 1, recentReply, firstVisit), '新回应');
  assert.equal(unreadReplyLabel(5, 4, recentReply + 1, recentReply, firstVisit), '新回应');
});

test('threads without timestamp data still use their count baseline', () => {
  assert.equal(unreadReplyLabel(5, 4, 0, null, firstVisit), '1 条新回应');
});

const source = readFileSync(new URL('../static/js/site.js', import.meta.url), 'utf8');
const setup = source.slice(0, source.indexOf('    const autoWrapBrIndent')).replaceAll('import(', 'loadModule(') + '  });\n})();';
const path = '/posts/261020/';
const server = 'https://waline.example/';
const key = 'femarchive:comment-read:' + server + ':' + path;

function createPage(storage, { detail = false, path = '/posts/261020/' } = {}) {
  const document = new EventTarget();
  const window = new EventTarget();
  const intersections = new Map();
  const mutations = new Map();
  const replies = [];
  let badge;
  const container = { after: element => { badge = element; } };
  const thread = { querySelectorAll: () => replies, contains: element => replies.includes(element) };
  const panel = {};
  const count = {
    dataset: { path }, textContent: detail ? '' : '0',
    closest: selector => detail ? (selector === '#comments' ? panel : null) : container,
  };
  let destination;
  window.location = { assign: url => { destination = url.href; } };
  const card = {
    href: 'https://archive.example' + path,
    querySelector: selector => selector === '.waline-comment-count' ? count : badge.hidden ? null : badge,
  };
  const title = { closest: selector => selector === '.archive-card__inner' ? card : null };
  const classList = { contains: () => false };
  Object.assign(document, {
    documentElement: { classList }, body: { classList, dataset: { walineServerUrl: server } },
    visibilityState: 'visible',
    querySelector: selector => {
      if (selector === '[data-comment-read-count]') return detail ? count : null;
      if (selector === '#waline') return detail ? thread : null;
      return detail ? null : count;
    },
    querySelectorAll: selector => selector === '.waline-comment-count' ? [count] : [],
    createElement: () => ({ closest: selector => selector === '.archive-card__inner' ? card : badge }),
  });
  const IntersectionObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(element) { intersections.set(element, this.callback); }
    unobserve(element) { intersections.delete(element); }
  };
  window.IntersectionObserver = IntersectionObserver;
  runInNewContext(setup, {
    document, window, AbortSignal, URL, console, IntersectionObserver, setTimeout: queueMicrotask,
    Date: { now: () => firstVisit },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(element) { mutations.set(element, this.callback); }
    },
    localStorage: { getItem: name => storage.get(name) ?? null, setItem: (name, value) => storage.set(name, value) },
    loadModule: async name => name.includes('comment-unread') ? { unreadReplyLabel } : { commentCount() {} },
    fetch: async () => ({ ok: true, json: async () => ({ [path]: recentReply }) }),
  });
  document.dispatchEvent(new Event('DOMContentLoaded'));
  return {
    badge,
    clickTitle() {
      const event = new Event('click');
      Object.defineProperties(event, { target: { value: title }, button: { value: 0 } });
      document.dispatchEvent(event);
    },
    clickBadge() {
      const event = new Event('click', { cancelable: true });
      Object.defineProperties(event, { target: { value: badge }, button: { value: 0 } });
      document.dispatchEvent(event);
      return destination;
    },
    showReply(time) {
      const reply = { dataset: { commentTime: String(time) } };
      replies.push(reply);
      mutations.get(thread)?.();
      intersections.get(reply)?.([{ target: reply, isIntersecting: true }]);
    },
    showPanel() {
      intersections.get(panel)?.([{ target: panel, isIntersecting: true }]);
    },
    returnToPage() {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    },
    updateCount(total) {
      count.textContent = String(total);
      mutations.get(count)();
    },
  };
}

test('the badge survives a title click and clears after the rendered reply is in view', async () => {
  const storage = new Map([[key, '3']]);
  const list = createPage(storage);
  list.updateCount(4);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(list.badge.textContent);
  list.clickTitle();
  list.returnToPage();
  assert.ok(list.badge.textContent);

  assert.equal(list.clickBadge(), `https://archive.example/posts/261020/?reply=${recentReply}#comments`);
  assert.equal(storage.get(key + ':time'), undefined);
  const article = createPage(storage, { detail: true });
  article.updateCount(3);
  article.showPanel();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(storage.get(key + ':time'), undefined);
  article.showReply(earlierReply);
  list.returnToPage();
  assert.ok(list.badge.textContent);
  article.showReply(recentReply);

  list.returnToPage();
  list.updateCount(4);
  assert.equal(list.badge.hidden, true);
  const staleTab = createPage(storage, { detail: true });
  staleTab.updateCount(3);
  staleTab.showReply(earlierReply);
  staleTab.returnToPage();
  assert.equal(storage.get(key + ':time'), String(recentReply));
  list.returnToPage();
  assert.equal(list.badge.hidden, true);
});

test('news and figure badges open the newest reply and clear once that reply is visible', async () => {
  for(const path of ['/news/262001/', '/figures/263001/']){
    const storage = new Map([['femarchive:comment-read:' + server + ':' + path, '1']]);
    const list = createPage(storage,{path});
    list.updateCount(2);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(list.badge.hidden,false);
    assert.equal(list.clickBadge(), 'https://archive.example'+path+'?reply='+recentReply+'#comments');
    const detail = createPage(storage,{path,detail:true});
    detail.updateCount(2);
    detail.showReply(recentReply);
    list.returnToPage();
    assert.equal(list.badge.hidden,true);
  }
});

test('totals do not import the discussion editor on listing or article pages',()=>{
  assert.doesNotMatch(source,/import\(['"]\/vendor\/waline\.js/);
});

test('read-only counters group copies, keep single zeros, isolate bad responses and skip cancelled results',async()=>{
  const {loadCounts}=await import('../static/js/waline-counts.js');
  const target=path=>({dataset:{path},textContent:'pending'});
  const nodes=Array.from({length:41},(_,i)=>target('/posts/'+i+'/'));
  nodes.push(target('/posts/0/'));
  const calls=[];
  const request=async(url,opts)=>{
    const query=new URL(url).searchParams;
    assert.equal(opts.credentials,'omit');
    assert.equal(query.get('type'),'count');
    const paths=query.get('url').split(',');
    calls.push(paths);
    return Response.json({errno:0,data:paths.length===1?0:paths.map((_,i)=>i+7)});
  };
  await loadCounts(nodes,server,'comments',new AbortController().signal,request);
  assert.equal(calls.length,2);
  assert.equal(nodes[40].textContent,'0');
  assert.equal(nodes[0].textContent,'7');
  assert.equal(nodes[41].textContent,'7');
  const head=nodes.slice(0,2);
  await loadCounts(head,server,'comments',new AbortController().signal,async()=>Response.json({data:[100]}));
  assert.equal(head[0].textContent,'7');
  const controller=new AbortController();
  await loadCounts(head,server,'comments',controller.signal,async()=>{
    controller.abort();
    return Response.json({data:[1,2]});
  });
  assert.equal(head[0].textContent,'7');
  await loadCounts(head,server,'views',new AbortController().signal,async url=>{
    assert.equal(new URL(url).searchParams.get('type'),'time');
    return Response.json({data:[{time:12},{time:14}]});
  });
  assert.deepEqual(head.map(n=>n.textContent),['12','14']);
});
