import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DomUtils, parseDocument } from 'htmlparser2';
import sharp from 'sharp';

const cli = fileURLToPath(new URL('../scripts/optimize-deployment.mjs', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const elements = html => DomUtils.getElementsByTagName('img', parseDocument(html)).map(node => node.attribs);
const png = width => sharp({create:{width,height:480,channels:3,background:'#abc'}})
  .png({compressionLevel:0}).toBuffer();

async function site(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'library-images-'));
  t.after(() => rm(cwd, {recursive:true, force:true}));
  const output = join(cwd, 'public');
  const file = path => join(output, path);
  const put = (path, data) => writeFile(file(path), data);
  const html = path => readFile(file(path), 'utf8');
  const build = () => JSON.parse(execFileSync(process.execPath, [cli, output], {
    cwd, env:{WEBSITE_PUBLISHING_TOKEN:'test-token-'.repeat(4)}, encoding:'utf8',
  }));
  for (const dir of ['images/articles', 'fonts', 'posts/1', 'allsis/topics/1']) {
    await mkdir(file(dir), {recursive:true});
  }
  await put('index.html','home');
  await put('fonts/lxgw-wenkai.woff2', await readFile(new URL('../static/fonts/lxgw-wenkai.woff2', import.meta.url)));
  return {build, file, put, html, cwd};
}

test('article previews use smaller, content-addressed images while the source, caption and layout stay intact', async t => {
  const {build, file, put, html} = await site(t);
  const original = await png(1600);
  const url = '/images/articles/%E5%9B%BE.png';
  await put('images/articles/图.png', original);
  const image = '<img src="'+url+'" alt="A &amp; B > C" style="width:50%" data-width="50" />';
  const script = '<script>const example = \''+image+'\';</script><!-- '+image+' -->';
  const article = 'posts/1/index.html';
  await put(article,script+'<figure>'+image+'<figcaption>说明</figcaption></figure>');
  build();
  const page = await html(article);
  assert.ok(page.startsWith(script));
  assert.ok(page.endsWith('<figcaption>说明</figcaption></figure>'));
  const [img] = elements(page);
  assert.equal(img.src, url);
  assert.equal(img.alt, 'A & B > C');
  assert.equal(img.style, 'width:50%');
  assert.equal(img.width, '1600');
  assert.equal(img.height, '480');
  assert.equal(img.loading, 'lazy');
  assert.equal(img.decoding, 'async');
  assert.ok('data-responsive-original' in img);
  assert.match(img.sizes, /vw/);
  const candidates = img.srcset.split(', ').map(part => part.split(' '));
  assert.ok(candidates.length >= 2);
  assert.ok(candidates.some(([,w]) => parseInt(w) <= 560));
  for (const [src, width] of candidates) {
    const bytes = await readFile(file(src));
    assert.equal(src, '/images/responsive/'+digest(bytes)+'.webp');
    assert.ok(bytes.length < original.length);
    const data = await sharp(bytes).metadata();
    assert.equal(data.format, 'webp');
    assert.equal(data.width+'w',width);
    assert.ok(Math.abs(data.height/data.width - .3)<.002);
  }
  assert.deepEqual(await readFile(file('images/articles/图.png')),original);
  build();
  assert.equal(await html(article),page);
});

test('animated, tiny, already responsive and unsafe paths never become new static variants', async t => {
  const {build, put, html} = await site(t);
  const gif = await sharp({create:{width:900,height:480,pageHeight:240,channels:3,background:'red'}}).gif().toBuffer();
  await put('images/animated.gif',gif);
  await put('images/tiny.png',await png(120));
  await put('images/large.png',await png(1200));
  await put('other.png',await png(1200));
  const other = ['//example.invalid/a.png', '/images/%2e%2e/other.png', '/images/%00.png',
    '/images/%bad.png', 'data:image/png;base64,YQ==', '/images/missing.jpg'].map(src=>'<img src="'+src+'">').join('');
  const page = 'posts/1/index.html';
  await put(page,'<img src="/images/animated.gif" alt="动画"><img src="/images/tiny.png" loading="eager" decoding="sync">'+
    '<img src="/images/large.png" width="240" height="96" srcset="/images/large.png 1x">'+other);
  build();
  const result = await html(page);
  assert.ok(result.endsWith(other));
  const [animation, tiny, authored] = elements(result);
  assert.equal(animation.width,'900');
  assert.equal(animation.height,'240');
  assert.equal(animation.srcset,undefined);
  assert.equal(tiny.loading,'eager');
  assert.equal(tiny.decoding,'sync');
  assert.equal(tiny.srcset,undefined);
  assert.equal(authored.width,'240');
  assert.equal(authored.height,'96');
  assert.equal(authored.srcset,'/images/large.png 1x');
});

test('only below-fold archive media become lazy and their original bytes are shared', async t => {
  const {build, put, file, html} = await site(t);
  const original = await png(120);
  const image = '<img alt="头像" class="pil" src="data:image/png;base64,'+original.toString('base64')+'"/>';
  const topic = 'allsis/topics/1/index.html';
  await put(topic,'<html><head></head><body>'+image.repeat(5)+'</body></html>');
  build();
  const output = await html(topic);
  const imgs = elements(output);
  assert.equal(imgs.length,5);
  assert.notEqual(imgs[0].loading,'lazy');
  assert.equal(imgs[3].loading,'lazy');
  assert.equal(imgs[4].decoding,'async');
  assert.equal(new Set(imgs.map(i=>i.src)).size,1);
  assert.deepEqual(await readFile(file(imgs[0].src)),original);
  build();
  assert.equal(await html(topic),output);
});

test('a fresh Hugo output reuses authenticated variants, rejecting changed originals and cache corruption', async t => {
  const {build, put, html, file, cwd} = await site(t);
  const page = 'posts/1/index.html';
  const rebuild = async () => {
    await put(page,'<img src="/images/photo.png">');
    await rm(file('images/responsive'),{recursive:true,force:true});
    return build();
  };
  await put('images/photo.png',await png(1400));
  const cold = await rebuild();
  assert.ok(cold.variants > 0);
  const preview = await html(page);
  assert.equal((await rebuild()).reusedVariants,cold.variants);
  assert.equal(await html(page),preview);
  const cache = join(cwd,'.vercel/cache/responsive');
  for (const name of await readdir(cache)) await writeFile(join(cache,name),'untrusted');
  assert.equal((await rebuild()).reusedVariants,0);
  assert.equal(await html(page),preview);
  await put('images/photo.png',await png(1000));
  assert.equal((await rebuild()).reusedVariants,0);
  assert.notEqual(await html(page),preview);
  await rm(cache,{recursive:true});
  await symlink(file('images'),cache);
  const before = await readdir(file('images'));
  assert.equal((await rebuild()).reusedVariants,0);
  assert.deepEqual(await readdir(file('images')),before);
});

test('rotate previews before sizing, reserve full dimensions and keep medium assets on their original URL', async t => {
  const {build, put, file, html} = await site(t);
  const source = await sharp({create:{width:540,height:1280,channels:3,background:'#afe'}})
    .withMetadata({orientation:6}).png({compressionLevel:0}).toBuffer();
  await put('images/rotated.png',source);
  const medium = await sharp({create:{width:900,height:72,channels:3,background:'#abc'}})
    .png({compressionLevel:0}).toBuffer();
  await put('images/medium.png',medium);
  const article = 'posts/1/index.html';
  await put(article,'<img src="/images/rotated.png"><img src="/images/medium.png">');
  build();
  const [rotated,small] = elements(await html(article));
  assert.equal(rotated.width,'1280');
  assert.equal(rotated.height,'540');
  const first = await sharp(file(rotated.srcset.split(' ')[0])).metadata();
  assert.ok(first.width>first.height);
  assert.equal(first.orientation,undefined);
  assert.equal(small.width,'900');
  assert.equal(small.srcset,undefined);
});

test('the cache cannot be created within the public output, and picture art direction stays intact', async t => {
  const {put, file, html} = await site(t);
  await put('images/large.png',await png(1200));
  const article = 'posts/1/index.html';
  await put(article,'<picture><source srcset="/images/portrait.png"><img src="/images/large.png"></picture><img src="/images/large.png">');
  const stats = JSON.parse(execFileSync(process.execPath,[cli,'.'], {cwd:file(''), encoding:'utf8',
    env:{WEBSITE_PUBLISHING_TOKEN:'test-token-'.repeat(4)}}));
  assert.ok(stats.variants>0);
  assert.deepEqual((await readdir(file(''))).filter(name=>name.startsWith('.')),[]);
  const [picture,standalone] = elements(await html(article));
  assert.equal(picture.srcset,undefined);
  assert.equal(picture['data-responsive-original'],undefined);
  assert.ok(standalone.srcset);
});
