import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const historyScript = read('static/js/browse-history.js');
const directoryScript = read('static/js/archive-directory.js');
const site = 'https://example.test';
const topic = site + '/allsis/topics/123/';

// Simulate a full document reload, including the shared history script.
function directory({history, storage = new Map(), referrer = ''} = {}) {
  const node = (dataset = {}) => ({
    dataset, style: {}, classList: { toggle() {} },
    addEventListener(type, handler) { this[type] = handler; },
    setAttribute(key, value) { this[key] = value; },
    scrollIntoView() {},
  });
  const rows = [
    ['组务', '组名投票'], ['我茶话', '自行车'], ['我评判', '文学'],
    ['我评判', '自行车 A'], ['我评判', '自行车 B'], ['我评判', '自行车 C'],
  ].map(([series, filterText]) => node({series, filterText}));
  const buttons = ['all', '组务', '我茶话', '我评判'].map(allsisSeries => node({allsisSeries}));
  const root = node({pageSize: '2'});
  root.querySelectorAll = () => rows;
  const tabs = node();
  const nodes = {};
  const get = key => nodes[key] ??= node();
  const document = {
    ...node(), referrer, getElementById: get,
    querySelector: key => ({'[data-allsis-directory]': root, '.allsis-series-tabs': tabs}[key] ?? get(key)),
    querySelectorAll: () => buttons,
  };
  history ??= { state: null, replaceState(state) { this.state = state; } };
  const location = new URL(site + '/allsis/');
  const sessionStorage = {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };
  const window = {
    ...node(), scrollY: 0, scrollTo({top}) { this.scrollY = top; },
    requestAnimationFrame: fn => fn(), sessionStorage, location, document, history,
  };
  const context = {window, document, location, history, URL, sessionStorage, requestAnimationFrame: window.requestAnimationFrame};
  runInNewContext(historyScript, context);
  runInNewContext(directoryScript, context);
  document.DOMContentLoaded?.();
  window.pageshow({});
  const input = get('allsis-filter-input');
  return {
    window, history, storage, get, input,
    visible: () => rows.filter(row => !row.hidden && row.style.display !== 'none').map(row => row.dataset.filterText),
    active: () => buttons.find(button => button['aria-pressed'] === 'true')?.dataset.allsisSeries,
    select(serie) { tabs.click({target: {closest: () => buttons.find(b => b.dataset.allsisSeries === serie)}}); },
    search(text) { input.value = text; input.input(); },
    leave() {
      window.scrollY = 724;
      const link = {href: topic + '1/', hasAttribute: () => false, closest: key => key === 'a[href]' ? link : null};
      root.click?.({target: link});
      document.click({target: link});
      window.pagehide();
    },
  };
}

test('ALLSIS searches within the selected series until the reader broadens the search', () => {
  const list = directory();
  list.select('组务');
  list.search('自行车');
  assert.deepEqual(list.visible(), []);
  assert.equal(list.active(), '组务');
  assert.equal(list.get('allsisEmpty').hidden, false);
  assert.equal(list.get('allsisSearchAll').hidden, false);
  list.get('allsisSearchAll').click();
  assert.equal(list.active(), 'all');
  assert.equal(list.input.value, '自行车');
  assert.deepEqual(list.visible(), ['自行车', '自行车 A']);
  list.select('我茶话');
  assert.deepEqual(list.visible(), ['自行车']);
  assert.equal(list.get('allsisPagination').hidden, true);
  list.select('all');
  list.search('无匹配');
  assert.equal(list.get('allsisSearchAll').hidden, true);
});

test('browser Back restores the category, search, page and viewport for that visit only', () => {
  const list = directory();
  list.select('我评判');
  list.search('自行车');
  list.get('allsisNext').click();
  list.leave();
  const back = directory({history: list.history});
  assert.equal(back.active(), '我评判');
  assert.equal(back.input.value, '自行车');
  assert.deepEqual(back.visible(), ['自行车 C']);
  assert.equal(back.window.scrollY, 724);
  assert.deepEqual(directory().visible(), ['组名投票', '自行车']);
});

test('返回文库 resumes only the matching topic, including a second page of replies', () => {
  const list = directory();
  list.select('我评判');
  list.search('自行车');
  list.get('allsisNext').click();
  list.leave();
  for (const referrer of ['', site + '/allsis/topics/456/1/', 'https://elsewhere.test/allsis/topics/123/1/']) {
    assert.equal(directory({storage: new Map(list.storage), referrer}).active(), 'all');
  }
  const back = directory({storage: list.storage, referrer: topic + '2/'});
  assert.equal(back.active(), '我评判');
  assert.equal(back.input.value, '自行车');
  assert.deepEqual(back.visible(), ['自行车 C']);
  assert.equal(back.window.scrollY, 724);
  assert.equal(directory({storage: list.storage, referrer: topic + '2/'}).active(), 'all');
});
