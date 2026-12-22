import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rename, rm, symlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const cli = fileURLToPath(new URL('../scripts/audit-publication.mjs', import.meta.url));
const flags = ['--directory','public','--deployment','--large-repository','--library-hosts'];
const jpg = label => Buffer.concat([Buffer.from([255,216,255,224]),Buffer.from(label),Buffer.from([255,217])]);

async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(),'review-pictures-'));
  t.after(() => rm(cwd,{recursive:true,force:true}));
  const file = name => join(cwd,'public',name);
  await mkdir(join(cwd,'public'));
  await mkdir(join(cwd,'scripts'));
  const manifest = join(cwd,'scripts','reviewed-images.json');
  const target = join(cwd,'reviewed-images.json');
  const put = (name,bytes) => writeFile(file(name),bytes);
  function run(args, env = {}, expected = 0) {
    const r = spawnSync(process.execPath,[cli,...args],{cwd,env,encoding:'utf8'});
    assert.equal(r.status,expected,r.stdout.slice(0,220));
    assert.equal(r.stderr,'');
    assert.doesNotMatch(r.stdout,/forbidden\.invalid|synthetic-key/);
    return JSON.parse(r.stdout);
  }
  async function record() {
    const result = run([...flags,'--record-images']);
    assert.match(result.imageReviewDigest,/^[a-f0-9]{64}$/);
    await rename(target,manifest);
    return [...flags,'--incremental','--reviewed-images',result.imageReviewDigest];
  }
  return {cwd,run,put,record,file,manifest,target};
}

test('reviewed photos survive a cold deployment without a token, including moves and duplicates', async t => {
  const {put,record,run,file,manifest} = await setup(t);
  const photo = jpg('Original');
  await put('one.jpg',photo);
  await put('two.jpeg',photo);
  await put('text.html','post');
  const args = await record();
  const snapshot = await readFile(manifest,'utf8');
  assert.doesNotMatch(snapshot,/one\.jpg|two\.jpeg|Original|text\.html/);
  assert.equal(JSON.parse(snapshot).items.length,1);
  const first = run(args);
  assert.deepEqual(first.incremental,{scanned:1,reused:2,saved:false});
  assert.deepEqual(first.images,{scanned:0,reused:2,reviewed:2});
  await rename(file('two.jpeg'),file('moved.jpg'));
  await put('text.html','revised');
  assert.equal(run(args).images.reused,2);
  await put('one.jpg',jpg('Modified'));
  await utimes(file('one.jpg'),1,1);
  await put('new.jpg',jpg('Added'));
  assert.deepEqual(run(args).images,{scanned:2,reused:1,reviewed:1});
  assert.equal(run(flags).incremental,undefined);
});

test('a previously unknown photo is cached by its bytes but its new path is always inspected', async t => {
  const {put,file,run} = await setup(t);
  const env={WEBSITE_PUBLISHING_TOKEN:'synthetic-key-'.repeat(4), WEBSITE_PUBLISHING_FORUM_ORIGINS:'https://forbidden.invalid'};
  await put('photo.jpg',jpg('first'));
  const args=[...flags,'--incremental'];
  assert.equal(run(args,env).incremental.scanned,1);
  await rename(file('photo.jpg'),file('moved.jpeg'));
  assert.equal(run(args,env).incremental.reused,1);
  await rename(file('moved.jpeg'),file('forbidden%2einvalid.jpg'));
  assert.ok(run(args,env,1).findings.some(r=>r.rule==='FORBIDDEN_PATH'));
});

test('an invalid approval, unrelated private rule or different limits cannot skip inspection', async t => {
  const {put,record,run,manifest,file} = await setup(t);
  await put('one.jpg',jpg('forbidden.invalid'));
  const args=await record();
  const env={WEBSITE_PUBLISHING_FORUM_ORIGINS:'https://forbidden.invalid'};
  const bad=run(args,env,1);
  assert.equal(bad.images.reused,0);
  assert.equal(bad.findings[0].rule,'FORBIDDEN_CONTENT');
  assert.equal(run(args.filter(a=>a!=='--large-repository')).images.scanned,1);
  assert.equal(run([...args.slice(0,-1),'0'.repeat(64)]).images.scanned,1);
  await writeFile(manifest,'{}');
  assert.equal(run(args).images.scanned,1);
  await rm(manifest);
  assert.equal(run(args).images.scanned,1);
  await symlink('one.jpg',file('alias.jpg'));
  assert.ok(run(args,{},1).findings.some(r=>r.rule==='SYMLINK'));
});

test('a changed photo with encoded private content fails, and a failed review creates no record', async t => {
  const {put,record,run,target} = await setup(t);
  await put('old.jpg',jpg('old'));
  const args=await record();
  await put('old.jpg',jpg(Buffer.from('https://unlisted.feminism-nv.top','utf16le')));
  const rejected=run(args,{},1);
  assert.equal(rejected.images.scanned,1);
  assert.equal(rejected.findings[0].rule,'FORBIDDEN_CONTENT');
  assert.equal(rejected.incremental.saved,false);
  run([...flags,'--record-images'],{},1);
  await assert.rejects(readFile(target),{code:'ENOENT'});
  run([...args,'--record-images'],{},1);
  run([...flags,'--reviewed-images',args.at(-1)],{},1);
});

function png(note) {
  const chunk = (type,bytes) => {
    const size=Buffer.alloc(4);
    size.writeUInt32BE(bytes.length);
    return Buffer.concat([size,Buffer.from(type),bytes,Buffer.alloc(4)]);
  };
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('zTXt',Buffer.concat([Buffer.from('Name\0\0'),deflateSync(Buffer.from(note))])),chunk('IEND',Buffer.alloc(0))]);
}

test('compressed PNG metadata is validated, and its expanded size is retained in the review', async t => {
  const {put,record,run,manifest} = await setup(t);
  await put('one.png',png('A'.repeat(777)));
  const args=await record();
  const {items}=JSON.parse(await readFile(manifest,'utf8'));
  assert.equal(items[0][1],777);
  assert.equal(run(args).images.reviewed,1);
  await put('one.png',png('https://unlisted.feminism-nv.top'));
  assert.equal(run(args,{},1).findings[0].rule,'FORBIDDEN_CONTENT');
});

test('only images free of the whole public domain can use a shared review', async t => {
  const {put,record,run} = await setup(t);
  await put('clean.jpg',jpg('ordinary'));
  await put('public.jpg',jpg('https://herarchive%2Efeminism-nv%2Etop/'));
  await put('external.txt',jpg('ordinary'));
  await put('text.jpg','ordinary');
  const args = await record();
  const result = run(args,{WEBSITE_PUBLISHING_FORUM_ORIGINS:'https://test-only.feminism-nv.top'});
  // Even a substring of a public name might match a newly configured restriction.
  const denied = run(args,{WEBSITE_PUBLISHING_FORUM_ORIGINS:'https://archive.feminism-nv.top'},1);
  assert.deepEqual(denied.findings,[{rule:'FORBIDDEN_CONTENT',path:'public.jpg'}]);
  assert.deepEqual(result.images,{scanned:1,reused:1,reviewed:1});
  assert.equal(result.incremental.scanned,3);
});

test('the signed build cache keeps newer pictures and the reviewed list survives cache loss', async t => {
  const {put,record,run,cwd} = await setup(t);
  await put('existing.webp',Buffer.from('RIFF0000WEBP'));
  const args = await record();
  const env={WEBSITE_PUBLISHING_TOKEN:'synthetic-key-'.repeat(4)};
  await put('added.jpg',jpg('new'));
  assert.deepEqual(run(args,env).images,{scanned:1,reused:1,reviewed:1});
  assert.deepEqual(run(args,env).images,{scanned:0,reused:2,reviewed:0});
  await rm(join(cwd,'.vercel','cache','publication-audit.json'));
  assert.deepEqual(run(args,env).images,{scanned:1,reused:1,reviewed:1});
});

test('the production build pins the offline review and a clean checkout can reuse it', async t => {
  const {manifest,put,run} = await setup(t);
  const source = await readFile(new URL('../build.sh',import.meta.url),'utf8');
  const digest = source.match(/^REVIEWED_IMAGES_SHA256=([0-9a-f]{64})$/m)?.[1];
  assert.ok(digest);
  assert.match(source,/--incremental\s+--reviewed-images "\$\{REVIEWED_IMAGES_SHA256\}"/);
  const data = await readFile(new URL('../scripts/reviewed-images.json',import.meta.url));
  const {createHash} = await import('node:crypto');
  assert.equal(createHash('sha256').update(data).digest('hex'),digest);
  if (source.includes('NODE_VERSION=' + process.versions.node + '\n')) {
    await writeFile(manifest,data);
    await put('paper.png',await readFile(new URL('../static/images/bkgd.png',import.meta.url)));
    assert.equal(run([...flags,'--incremental','--reviewed-images',digest]).images.reviewed,1);
  }
});

test('an incremental run scans identical new pictures once, even without a previous record', async t => {
  const {put,run} = await setup(t);
  await put('a.jpg',jpg('new photo'));
  await put('b.jpeg',jpg('new photo'));
  await put('c.jpg',jpg('different photo'));
  await put('d.txt',jpg('new photo'));
  for (const env of [{}, {WEBSITE_PUBLISHING_TOKEN:'synthetic-key-'.repeat(4)}]) {
    const result=run([...flags,'--incremental'],env);
    assert.equal(result.checked,4);
    assert.deepEqual(result.images,{scanned:2,reused:1,reviewed:0});
    assert.equal(result.incremental.scanned,3);
    assert.equal(result.incremental.reused,1);
  }
  // An offline inventory refresh still inspects every file in full.
  assert.equal(run([...flags,'--record-images']).images.scanned,3);
});

test('rejected pictures and the paths of duplicates are checked independently', async t => {
  const {put,run} = await setup(t);
  await put('a.jpg',jpg('forbidden.invalid'));
  await put('b.jpeg',jpg('forbidden.invalid'));
  await put('c.jpg',jpg('safe'));
  await put('forbidden%2einvalid.jpeg',jpg('safe'));
  const result = run([...flags,'--incremental'],{WEBSITE_PUBLISHING_FORUM_ORIGINS:'https://forbidden.invalid'},1);
  assert.equal(result.findings.filter(x=>x.rule==='FORBIDDEN_CONTENT').length,2);
  assert.ok(result.findings.some(x=>x.rule==='FORBIDDEN_PATH'));
  assert.equal(result.incremental.saved,false);
});

test('each duplicate counts its expanded PNG metadata against the directory limit', async t => {
  const {cwd,put} = await setup(t);
  const text=Buffer.alloc(512,65);
  const bytes=png(text);
  await put('one.png',bytes);
  await put('two.png',bytes);
  const module=new URL('../scripts/lib/publication-audit.mjs',import.meta.url);
  const limit=2*(bytes.length+text.length);
  for (const maxTotalBytes of [limit,limit-1]) {
    const result=spawnSync(process.execPath,['--input-type=module','-e',
      'import {auditPublication} from '+JSON.stringify(module.href)+';\n'+
      'console.log(JSON.stringify(await auditPublication('+JSON.stringify({
        directory:'public',incremental:true,libraryHosts:true,forbiddenValues:[],limits:{maxTotalBytes}
      })+')));'],{cwd,env:{},encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    const audit=JSON.parse(result.stdout);
    assert.equal(audit.images.scanned,1);
    assert.equal(audit.checked,2);
    assert.equal(audit.complete,maxTotalBytes===limit);
    assert.deepEqual(audit.findings.map(x=>x.rule),maxTotalBytes===limit?[]:['LIMIT_EXCEEDED']);
  }
});
