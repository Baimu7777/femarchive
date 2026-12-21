import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rename, rm, readdir, symlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const cli = fileURLToPath(new URL('../scripts/audit-publication.mjs', import.meta.url));
const token = 'synthetic-test-key-'.repeat(3);
const flags = ['--directory', 'public', '--deployment', '--large-repository', '--library-hosts', '--incremental'];

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'publication-incremental-'));
  t.after(() => rm(cwd, {recursive:true,force:true}));
  const root = join(cwd, 'public');
  const cache = join(cwd, '.vercel', 'cache', 'publication-audit.json');
  await mkdir(root);
  const file = name => join(root, name);
  const put = (name, data) => writeFile(file(name), data);
  const run = (env = {}, args = flags, status = 0) => {
    const result = spawnSync(process.execPath, [cli,...args], {
      cwd, encoding: 'utf8', env: {WEBSITE_PUBLISHING_TOKEN: token, ...env},
    });
    assert.equal(result.stderr, '');
    assert.equal(result.status, status, result.stdout);
    assert.doesNotMatch(result.stdout, /synthetic-test-key|forbidden\.invalid/);
    return JSON.parse(result.stdout);
  };
  return {cwd,root,cache,file,put,run};
}

test('incremental mode reads all final bytes but only deep-scans new, changed or renamed outputs', async t => {
  const {root,file,put,run} = await fixture(t);
  await put('index.html','一');
  await put('asset.jpg',Buffer.from([1,2,3]));
  await put('news.json','[]');
  assert.deepEqual(run().incremental, {scanned:3, reused:0, saved:true});
  assert.deepEqual(run().incremental, {scanned:0, reused:3, saved:true});
  await put('index.html','二');
  await utimes(file('index.html'), 1, 1);
  await rename(file('asset.jpg'),file('new.jpg'));
  await put('rss.xml','<rss/>');
  const result = run();
  assert.equal(result.checked,4);
  assert.deepEqual(result.incremental,{scanned:3,reused:1,saved:true});
  await rm(file('new.jpg'));
  assert.deepEqual(run().incremental,{scanned:0,reused:3,saved:true});
  await put('new.jpg',Buffer.from([1,2,3]));
  assert.equal(run().incremental.scanned,1);
  assert.deepEqual((await readdir(root)).sort(),['index.html','new.jpg','news.json','rss.xml']);
});

test('failures never advance the last clean snapshot, even for encoded destinations and paths', async t => {
  const {file,cache,put,run} = await fixture(t);
  const env = {WEBSITE_PUBLISHING_FORUM_ORIGINS:'https://forbidden.invalid'};
  await put('clean.html','clean');
  await put('safe.png.txt','ok');
  run(env);
  const previous = await readFile(cache,'utf8');
  assert.doesNotMatch(previous,/forbidden|clean\.html|synthetic-test-key|safe\.png/);
  await put('clean.html','forbidden%2einvalid');
  const bad = run(env, flags, 1);
  assert.equal(bad.incremental.saved,false);
  assert.ok(bad.findings.some(f => f.rule === 'FORBIDDEN_CONTENT'));
  assert.equal(await readFile(cache,'utf8'),previous);
  await put('clean.html','clean');
  await rename(file('safe.png.txt'),file('forbidden%2einvalid'));
  assert.ok(run(env,flags,1).findings.some(f => f.rule==='FORBIDDEN_PATH'));
  assert.equal(await readFile(cache,'utf8'),previous);
  await rm(file('forbidden%2einvalid'));
  await symlink(file('clean.html'),file('alias'));
  assert.ok(run(env,flags,1).findings.some(f => f.rule==='SYMLINK'));
  assert.equal(await readFile(cache,'utf8'),previous);
});

test('a changed rule, changed key, missing key or corrupt cache cannot authorize reuse', async t => {
  const {put,cache,run} = await fixture(t);
  await put('text','forbidden.invalid');
  run();
  const original = await readFile(cache,'utf8');
  const changed = run({WEBSITE_PUBLISHING_FORUM_ORIGINS:'https://forbidden.invalid'},flags,1);
  assert.equal(changed.incremental.scanned,1);
  assert.equal(await readFile(cache,'utf8'),original);
  assert.deepEqual(run({WEBSITE_PUBLISHING_TOKEN:''}).incremental,{scanned:1,reused:0,saved:false});
  assert.equal(run({WEBSITE_PUBLISHING_TOKEN:'other-'.repeat(8)}).incremental.reused,0);
  await writeFile(cache,'{');
  assert.equal(run().incremental.reused,0);
  await writeFile(cache,original.replace(/[a-f0-9]{64}/,'0'.repeat(64)));
  assert.equal(run().incremental.reused,0);
  assert.equal(run().incremental.reused,1);
  assert.equal(run({},flags.filter(x=>x!=='--large-repository')).incremental.reused,0);
});

test('only the public deployment command can persist or use cache records', async t => {
  const {cwd,cache,put,run} = await fixture(t);
  await put('index.html','OK');
  const ordinary = flags.slice(0,-1);
  assert.equal(run({},ordinary).incremental,undefined);
  assert.equal(run({},[...flags,'--incremental'],1).complete,false);
  assert.equal(run({},['--directory','.',...flags.slice(2)],1).complete,false);
  assert.equal(run({},['--directory','public','--incremental'],1).complete,false);
  await assert.rejects(readFile(cache),{code:'ENOENT'});
  await symlink(join(cwd,'public'),join(cwd,'.vercel'));
  assert.deepEqual(run().incremental,{scanned:1,reused:0,saved:false});
  assert.deepEqual(await readdir(join(cwd,'public')),['index.html']);
  await put('index.html','https://unlisted.feminism-nv.top/');
  assert.ok(run({},flags,1).findings.some(f=>f.rule==='FORBIDDEN_CONTENT'));
});

test('warm builds still charge expanded PNG data and enforce total-byte limits', async t => {
  const {cwd,cache,put} = await fixture(t);
  const chunk = (kind,body) => {
    const size=Buffer.alloc(4);
    size.writeUInt32BE(body.length);
    return Buffer.concat([size, Buffer.from(kind),body,Buffer.alloc(4)]);
  };
  const png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('zTXt',Buffer.concat([Buffer.from('Label\0\0'),deflateSync(Buffer.alloc(1000, 65))])),
    chunk('IEND',Buffer.alloc(0))]);
  await put('test.png',png);
  const module = new URL('../scripts/lib/publication-audit.mjs', import.meta.url).href;
  const run = () => {
    const code = `import {auditPublication} from ${JSON.stringify(module)};
      const opts={directory:'public', forbiddenValues:['forbidden.invalid'],incremental:true,
        limits:{maxTotalBytes:${png.length+1003}}};
      console.log(JSON.stringify(await auditPublication(opts)));`;
    const r=spawnSync(process.execPath,['--input-type=module','-e',code],
      {cwd,encoding:'utf8',env:{WEBSITE_PUBLISHING_TOKEN:token}});
    assert.equal(r.status,0,r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.equal(run().incremental.saved,true);
  assert.equal(run().incremental.reused,1);
  const snapshot=await readFile(cache);
  await put('extra.txt','1234');
  const rejected=run();
  assert.equal(rejected.complete,false);
  assert.ok(rejected.findings.some(f=>f.rule==='LIMIT_EXCEEDED'));
  assert.deepEqual(await readFile(cache),snapshot);
});

test('unchanged content cannot mask a changed image or link inside a generated feed', async t => {
  const {put,run} = await fixture(t);
  await put('feed.xml','ok');
  await put('photo.jpg',Buffer.from([1,2,3]));
  run();
  await put('photo.jpg',Buffer.from('https://unlisted.feminism-nv.top/','utf16le'));
  await put('feed.xml','<a href="https://unlisted%2Efeminism-nv.top/">read</a>');
  const rejected=run({},flags,1);
  assert.deepEqual(rejected.findings.map(f=>f.path).sort(),['feed.xml','photo.jpg']);
  assert.equal(rejected.incremental.reused,0);
  assert.equal(rejected.incremental.saved,false);
});
