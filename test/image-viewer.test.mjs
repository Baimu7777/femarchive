import test from 'node:test';
import assert from 'node:assert/strict';
import { fittedWidth, originalLink, shouldOpen } from '../static/js/image-viewer.js';

test('100% fits the entire picture in the usable area without stretching a small image', () => {
  assert.equal(fittedWidth(1200, 900, 360, 660), 360);
  assert.equal(fittedWidth(800, 3200, 360, 640), 160);
  assert.equal(fittedWidth(140, 180, 1120, 740), 140);
  assert.equal(fittedWidth(600, 800, 620, 280), 210);
  assert.equal(fittedWidth(0, 0, 320, 660), 0);
});

test('the original link is limited to navigable web URLs', () => {
  const base = 'https://archive.example/posts/post/';
  assert.equal(originalLink('/source/', base), 'https://archive.example/source/');
  assert.equal(originalLink('https://images.example/file?a=1', base), 'https://images.example/file?a=1');
  for (const bad of [null, '', '  ', 'javascript:alert(1)', 'data:text/html,hi', 'file:///tmp/img', 'https://me:password@archive.example/', 'https://[']) {
    assert.equal(originalLink(bad, base), '');
  }
});

test('normal clicks and keyboard activation open the viewer, modified links keep browser actions', () => {
  assert.ok(shouldOpen({type:'click', button:0}));
  for (const key of ['Enter', ' ']) assert.ok(shouldOpen({type:'keydown', key}));
  for (const flag of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey', 'defaultPrevented']) {
    assert.ok(!shouldOpen({type:'click', button:0, [flag]:true}));
  }
  assert.ok(!shouldOpen({type:'click', button:1}));
  assert.ok(!shouldOpen({type:'keydown', key:'ArrowRight'}));
});
