import assert from 'node:assert/strict';
import test from 'node:test';
import { commentMark, paintCommentMark } from '../static/js/lexicon-talk.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('both homepage lexicon columns count comments for each term, including terms promoted by activity', t => {
  const hugo = process.env.HUGO_BINARY || 'hugo';
  if (spawnSync(hugo, ['version']).error?.code === 'ENOENT') return t.skip('Hugo unavailable');
  const dir = mkdtempSync(join(tmpdir(), 'library-home-lexicon-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  for (const folder of ['layouts/partials', 'content/lexicon']) mkdirSync(join(dir, folder), {recursive: true});
  const put = (path, content) => writeFileSync(join(dir, path), content);
  put('hugo.toml', 'baseURL="https://example.test/"\n');
  put('layouts/index.html', '{{ partial "publication-home-lexicon.html" .Site.RegularPages }}');
  for (const name of ['publication-home-lexicon', 'lexicon-event-mark', 'preview-text']) {
    const path = 'layouts/partials/' + name + '.html';
    copyFileSync(path, join(dir, path));
  }
  for (const event of [false, true]) {
    for (let i = 1; i <= 4; i++) {
      const key = (event ? 'event' : 'concept') + i;
      const path = i === 1 ? 'comment_path: /lexicon/old-' + key + '/\n' : '';
      put('content/lexicon/' + key + '.md',
        '---\ntitle: ' + key + '\nevent: ' + event + '\ndate: 2024-01-0' + i + '\n' + path + '---\n' +
        (event ? '2023年5月的事件。' : '观点。'));
    }
  }
  execFileSync(hugo, ['--quiet'], {cwd: dir});
  const html = readFileSync(join(dir, 'public/index.html'), 'utf8');
  const rows = [...html.matchAll(/<(?:div|li) data-updated-at="[^"]+" data-comment-path="([^"]+)"( hidden)?>([\s\S]*?)<\/(?:div|li)>/g)];
  assert.equal(rows.length, 8);
  assert.equal(rows.filter(row => row[2]).length, 2);
  for (const [, path, hidden, row] of rows) {
    const href = row.match(/<a href="([^"]+)"/)[1];
    assert.equal(path, hidden ? href.replace('/lexicon/', '/lexicon/old-') : href);
    assert.equal(row.match(/class="waline-comment-count"/g)?.length, 1, href);
    assert.ok(row.includes('data-path="' + path + '"'));
    assert.match(row, /class="publication-lexicon-marks"[^>]*>[\s\S]*?class="waline-comment-count"[^>]* hidden/);
    assert.doesNotMatch(row, /card-comment-count|comment-unread-badge|<dd class="publication-meta"/);
    assert.ok(row.indexOf('waline-comment-count') < row.search(/<\/(?:dt|h4)>/));
    if (href.startsWith('/lexicon/event')) assert.match(row, /<span class="publication-meta">2023年5月<\/span>/);
  }
});

test('the same inline discussion bubble hides zero, updates totals and caps the visible number at 99+', () => {
  let markup = '';
  const host = {
    querySelector: () => markup ? {remove() { markup = ''; }} : null,
    insertAdjacentHTML: (_, html) => { markup += html; },
  };
  for (const n of [0, 2, 15, 103, 0]) {
    paintCommentMark(host, n);
    assert.equal(markup, commentMark(n));
    if (n === 0) assert.equal(markup, '');
    else {
      const shown = n > 99 ? '99+' : String(n);
      assert.ok(markup.includes('lexicon-talk--' + shown.length));
      assert.ok(markup.includes('aria-label="' + n + ' 条评论"'));
      assert.ok(markup.includes('>' + shown + '</span>'));
    }
  }
  assert.equal(commentMark(NaN), '');
});

test('without subgrid the positioned row still contains the full native link including whitespace', () => {
  const css = readFileSync(new URL('../assets/css/reading-layout.css', import.meta.url), 'utf8');
  const fallback = css.match(/@supports not \(grid-template-rows: subgrid\) \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(fallback);
  assert.match(css, /\[data-publication-activity\] > \[data-updated-at\]\s*\{[^}]*position: relative/);
  assert.match(css, /:is\(h3, dt, h4\) > a::after\s*\{[^}]*inset: 0/);
  assert.doesNotMatch(fallback, /(?:dl > div|ul > li|data-updated-at)[^{}]*\{[^}]*display: contents/);
  assert.doesNotMatch(fallback, /a::after\s*\{[^}]*content: none/);
});
