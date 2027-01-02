import test from 'node:test';
import assert from 'node:assert/strict';
import { latestArticleComments } from '../static/js/article-activity.js';
import { commentedArticles, setupEditorPicks } from '../static/js/home-tabs.js';

const article = {title: '甲', url: '/posts/1/', thread: '/posts/旧址/'};
const other = {title: '乙', url: '/posts/2/', thread: '/posts/2/'};

test('latest comments list each title once using the newest reply across current and legacy threads', () => {
  const times = latestArticleComments([
    {url: '/posts/1/', time: 10, status: 'approved', comment: '评论内容'},
    {url: '/posts/2/', time: 20, status: 'approved'},
    {url: encodeURI('/posts/旧址'), time: 30, status: 'approved', pid: 2},
    {url: '/posts/旧址/', time: 5, status: 'approved'},
    {url: '/posts/2/', time: 35, status: 'waiting'},
  ], 40);
  assert.deepEqual(commentedArticles([other, article], times), [article, other]);
});

test('only library entries with a public comment appear, without any comment text or external links', () => {
  const times = latestArticleComments([
    {url: '/posts/1/', time: 10, status: 'approved', comment: '<a href="https://example.invalid/">正文</a>'},
    {url: '/posts/2/', time: 50, status: 'approved'},
    {url: '/feedback/posts/2/', time: 30, status: 'approved'},
    {url: 'https://example.invalid/posts/2/', time: 20, status: 'approved'},
    {url: '/posts/3/', time: 35, status: 'approved'},
  ], 40);
  assert.deepEqual(commentedArticles([article, other], times), [article]);
  assert.deepEqual(commentedArticles([article, other], {}), []);
});

test('latest comments stop at five different articles even when one receives several replies', () => {
  const pages = ['甲', '乙', '丙', '丁', '戊', '己'].map((title, i) => ({title, url: '/posts/' + i + '/'}));
  const times = latestArticleComments([
    ...pages.map((page, i) => ({url: page.url, time: i + 1, status: 'approved'})),
    {url: '/posts/0/', time: 8, status: 'approved'},
    {url: '/posts/0/', time: 9, status: 'approved'},
  ], 10);
  assert.deepEqual(commentedArticles(pages, times).map(page => page.title), ['甲', '己', '戊', '丁', '丙']);
});

function pickPanel({reduced = false, size = 5} = {}) {
  const doc = new EventTarget();
  const pending = new Set();
  const view = {
    matchMedia: query => Object.assign(new EventTarget(), {matches: reduced && query.includes('reduced-motion')}),
    setTimeout: fn => { pending.add(fn); return fn; },
    clearTimeout: fn => pending.delete(fn),
  };
  doc.defaultView = view;
  const previous = new EventTarget();
  const next = new EventTarget();
  const counter = {};
  const controls = {
    hidden: true,
    querySelector: selector => ({
      '[data-step="-1"]': previous, '[data-step="1"]': next,
      '[data-position]': counter,
    })[selector],
  };
  const panel = {ownerDocument: doc, hidden: false, querySelector: () => controls};
  const list = Object.assign(new EventTarget(), {
    children: Array.from({length: size}, (_, i) => ({hidden: i !== 0})),
    matches: () => false, contains: () => false,
  });
  const visibility = setupEditorPicks(panel, list);
  return {
    controls, pending, previous, next, list,
    changeTab(shown) { panel.hidden = !shown; visibility(shown); },
    visible() { return list.children.flatMap((item, i) => item.hidden ? [] : [i]); },
    tick() { assert.equal(pending.size, 1); [...pending][0](); },
  };
}

test('one editor pick rotates at a time and returning from another feed advances it once', () => {
  const picks = pickPanel();
  assert.deepEqual(picks.visible(), [0]);
  picks.tick();
  assert.deepEqual(picks.visible(), [1]);
  picks.changeTab(false);
  assert.equal(picks.pending.size, 0);
  picks.changeTab(true);
  assert.deepEqual(picks.visible(), [2]);
  picks.tick(); picks.tick(); picks.tick();
  assert.deepEqual(picks.visible(), [0]);
});

test('reduced motion allows manual steps without autoplay, manual navigation wraps, a single pick stays static', () => {
  const picks = pickPanel({reduced: true});
  assert.equal(picks.pending.size, 0);
  picks.previous.dispatchEvent(new Event('click'));
  assert.deepEqual(picks.visible(), [4]);
  picks.next.dispatchEvent(new Event('click'));
  assert.deepEqual(picks.visible(), [0]);
  picks.changeTab(false);
  picks.changeTab(true);
  assert.deepEqual(picks.visible(), [1]);
  assert.equal(picks.pending.size, 0);
  const single = pickPanel({size: 1});
  assert.equal(single.controls.hidden, true);
  assert.equal(single.pending.size, 0);
});

test('editor picks slide in opposite directions, cancel interrupted turns and respect reduced motion', () => {
  function withMotion(reduced) {
    const picks = pickPanel({reduced});
    const motions = [];
    for (const item of picks.list.children) {
      item.animate = frames => {
        const motion = {frames, cancel() { this.cancelled = true; }};
        motions.push(motion);
        return motion;
      };
    }
    return {...picks, motions};
  }
  const picks = withMotion(false);
  picks.tick();
  assert.equal(picks.motions.length, 2);
  assert.match(picks.motions[1].frames[0].transform, /translateX\([1-9]/);
  assert.equal(picks.list.children[0].inert, true);
  picks.previous.dispatchEvent(new Event('click'));
  assert.equal(picks.motions[0].cancelled, true);
  assert.match(picks.motions[3].frames[0].transform, /translateX\(-/);
  picks.motions[2].onfinish();
  assert.deepEqual(picks.visible(), [0]);
  assert.equal(picks.list.children[0].inert, false);
  picks.next.dispatchEvent(new Event('click'));
  picks.changeTab(false);
  assert.deepEqual(picks.visible(), [1]);
  const still = withMotion(true);
  still.next.dispatchEvent(new Event('click'));
  assert.equal(still.motions.length, 0);
  assert.deepEqual(still.visible(), [1]);
});
