import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const source = read('static/js/feedback.js');
const turn = () => new Promise(resolve => setImmediate(resolve));

// Exercise the form without loading a third-party challenge or sending a report.
test('failed, expired and timed-out report challenges can be retried without losing text', async () => {
  const template = read('layouts/partials/feedback-editor.html');
  assert.match(template, /<button type="button" data-report-retry hidden>/);
  assert.match(template, /data-report-verification role="status"/);
  const detail = new EventTarget(), submit = {}, retry = new EventTarget();
  const form = Object.assign(new EventTarget(), { elements: { detail }, querySelector: () => submit });
  const fields = {
    form,
    '[data-report-quote]': { querySelector: () => new EventTarget() },
    '[data-report-captcha]': { replaceChildren() {} },
    '[data-report-status]': {},
    '[data-report-verification]': {},
    '[data-report-retry]': retry,
  };
  const root = Object.assign(new EventTarget(), {
    dataset: { key: 'test', page: '/figures/263001/' },
    querySelector: name => fields[name],
    closest: () => null,
  });
  const widgets = [], removed = [];
  const api = {
    render: (_, options) => widgets.push(options),
    remove: id => removed.push(id),
  };
  const editor = source.slice(source.indexOf('function mountEditor('), source.indexOf('async function reportOperation('));
  const controller = runInNewContext(editor + '\nmountEditor(root)', {
    root, captchaReady: async () => api, window: { turnstile: api },
    location: { hostname: 'example.test' }, sessionStorage: { getItem: () => null },
  });
  await turn();
  detail.value = '尚未发送的申报内容';
  for (const [index, failure] of ['error-callback', 'expired-callback', 'timeout-callback'].entries()) {
    const old = widgets[index];
    old.callback('valid');
    assert.equal(submit.disabled, false);
    old[failure]('200500');
    assert.equal(submit.disabled, true);
    assert.equal(retry.hidden, false);
    retry.dispatchEvent(new Event('click'));
    await turn();
    assert.equal(widgets.length, index + 2);
    old.callback('late');
    assert.equal(submit.disabled, true);
    assert.equal(detail.value, '尚未发送的申报内容');
  }
  widgets.at(-1).callback('new');
  assert.equal(submit.disabled, false);
  controller.dispose();
  assert.deepEqual(removed, [1, 2, 3, 4]);
});

test('expanding reports during an ownership lookup checks newly shown rows exactly once', async () => {
  let expanded = false;
  const rows = Array.from({ length: 7 }, (_, i) => ({
    id: String(i + 1), path: '/feedback/',
    button: { hidden: true, dataset: { reportReply: 'item-' + i },
      parentElement: { closest: () => i >= 3 && !expanded } },
  }));
  const batches = [];
  const pause = Promise.withResolvers();
  const check = source.slice(source.indexOf('  let editCandidates=[];'), source.indexOf('  function draw(){'));
  const update = runInNewContext(check + '\neditCandidates=rows; showOwnedEdits', {
    rows, storage: {}, sessionWanted: () => true,
    reportOperation: async (_operation, _method, items) => {
      batches.push(Array.from(items, item => item.id));
      await pause.promise;
      return items.map(item => item.id === '1' || item.id === '7');
    },
  });
  const pending = update();
  expanded = true;
  await update();
  await update();
  assert.deepEqual(batches, [['1', '2', '3']]);
  pause.resolve();
  await pending;
  await turn();
  assert.deepEqual(batches, [['1', '2', '3'], ['4', '5', '6', '7']]);
  assert.deepEqual(rows.filter(row => !row.button.hidden).map(row => row.id), ['1', '7']);
});
