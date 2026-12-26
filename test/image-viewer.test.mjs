import test from 'node:test';
import assert from 'node:assert/strict';
import { fittedWidth, originalLink, shouldOpen, viewerSources, retryOriginal } from '../static/js/image-viewer.js';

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

test('the viewer opens the original source for generated previews and honors existing linked destinations', () => {
  const base = 'https://archive.example/';
  const image = {src:base+'images/original.png',currentSrc:base+'images/responsive/small.webp',
    dataset:{responsiveOriginal:''}};
  assert.deepEqual(viewerSources(image,null,base), {src:image.src,href:image.src});
  assert.deepEqual(viewerSources(image,'/source/',base), {src:image.src,href:base+'source/'});
  assert.deepEqual(viewerSources({...image,dataset:{}},null,base), {src:image.currentSrc,href:''});
  assert.deepEqual(viewerSources({...image,dataset:{}},'javascript:alert(1)',base), {src:image.currentSrc,href:''});
});

test('a failed generated preview retries the original only once without touching authored choices', () => {
  const picture = {src:'/images/full.jpg',srcset:'/images/responsive/test.webp 480w',sizes:'100vw',
    dataset:{}, removeAttribute(name){ delete this[name]; }};
  retryOriginal(picture);
  assert.ok(picture.srcset);
  picture.dataset.responsiveOriginal='';
  retryOriginal(picture);
  assert.equal(picture.srcset,undefined);
  assert.equal(picture.sizes,undefined);
  assert.equal(picture.src,'/images/full.jpg');
  picture.removeAttribute = () => assert.fail('an original must not retry indefinitely');
  retryOriginal(picture);
});
