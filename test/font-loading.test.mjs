import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const read = path => readFileSync(new URL('../' + path, import.meta.url));
test('the full character map is partitioned into disjoint, cache-safe local fonts', () => {
  const css = read('assets/css/wenkai-subsets.css').toString();
  const seen = new Set();
  for (const [,name,ranges] of css.matchAll(/subsets\/([a-f0-9]+)\.woff2.*?unicode-range:([^}]+)/g)) {
    const file = read('static/fonts/subsets/' + name + '.woff2');
    assert.equal(createHash('sha256').update(file).digest('hex').slice(0,20),name);
    assert.equal(file.toString('ascii',0,4),'wOF2');
    assert.equal(file.readUInt32BE(8),file.length);
    for (const range of ranges.split(',')) {
      const [lo,hi=lo] = range.slice(2).split('-').map(n=>parseInt(n,16));
      for (let n=lo;n<=hi;n++) {
        assert.ok(!seen.has(n));
        seen.add(n);
        if ('全女权'.includes(String.fromCodePoint(n))) assert.ok(file.length < 4096);
      }
    }
  }
  assert.equal(seen.size,46490);
  for (const c of '全女权虜闝忓螙') assert.ok(seen.has(c.codePointAt(0)),c);
  assert.doesNotMatch(read('assets/css/main.css').toString(),/lxgw-wenkai\.woff2/);
  assert.match(read('layouts/partials/head.html').toString(),/wenkai-subsets\.css/);
});
