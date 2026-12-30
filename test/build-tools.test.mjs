import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Keep the real build order, digest checks, extraction and cache paths. Tool
// binaries and downloads come from a tiny local archive, with no network.
async function buildFixture(t) {
  const cwd = await mkdtemp(join(tmpdir(),'library-toolchain-'));
  t.after(() => rm(cwd,{recursive:true,force:true}));
  const artifact = join(cwd,'tools.tar.gz');
  const cache = join(cwd,'.vercel/cache/toolchain');
  const toolDir = join(cwd,'tools');
  const script = await readFile(new URL('../build.sh', import.meta.url),'utf8');
  const nodeDir = 'node-v'+script.match(/^NODE_VERSION=(.+)$/m)[1]+'-linux-x64/bin';
  await mkdir(join(toolDir,nodeDir),{recursive:true});
  const command = '#!/bin/sh\necho "$1" >> steps\nif [ "$1" = scripts/audit-publication.mjs ]; then exit "$AUDIT_STATUS"; fi\n';
  await writeFile(join(toolDir, nodeDir, 'node'),command,{mode:0o755});
  await writeFile(join(toolDir, nodeDir, 'hugo'),command,{mode:0o755});
  execFileSync('tar',['-czf',artifact,'-C',toolDir,'.']);
  const pin = createHash('sha256').update(await readFile(artifact)).digest('hex');
  await writeFile(join(cwd,'build.sh'),script.replace(/^(DART_SASS|GO|NODE|HUGO)_SHA256=.+$/gm,'$1_SHA256='+pin));
  await writeFile(join(cwd,'curl'),`#!/bin/sh
while [ "$#" -gt 1 ] && [ "$1" != -o ]; do shift; done
[ "$1" = -o ] || exit 51
[ "$DOWNLOAD" != offline ] || exit 52
case "$DOWNLOAD:$2" in
  corrupt:*|bad-last:*/node.tar.xz) echo broken > "$2" ;;
  *) cp tools.tar.gz "$2" ;;
esac
`,{mode:0o755});
  const run = (download, audit = '0') => spawnSync('bash',['build.sh'],{cwd, encoding:'utf8',
    env:{PATH:cwd+':'+process.env.PATH, HOME:cwd, DOWNLOAD:download, AUDIT_STATUS:audit}});
  return {run, cache, cwd};
}

test('all four pinned archives survive an offline rebuild, while every gate still runs and reports timing', async t => {
  const {run,cwd,cache} = await buildFixture(t);
  const first = run('online');
  assert.equal(first.status,0,first.stderr);
  const second = run('offline');
  assert.equal(second.status,0,second.stderr);
  const steps = ['scripts/check-slugs.mjs','scripts/link-titles.mjs','--gc','scripts/optimize-deployment.mjs','scripts/release-evidence.mjs','scripts/audit-publication.mjs'];
  assert.deepEqual((await readFile(join(cwd,'steps'),'utf8')).trim().split('\n'),[...steps,...steps]);
  assert.match(second.stderr,/audit.+[0-9]+[.,][0-9]+s/);
  assert.equal((await readdir(cache)).length,4);
  assert.equal(run('offline','7').status,7);
});

test('an invalid cached archive cannot run, and a wrong fresh digest fails before any rendering', async t => {
  const {run,cache,cwd} = await buildFixture(t);
  assert.equal(run('online').status,0);
  const steps = await readFile(join(cwd,'steps'),'utf8');
  await writeFile(join(cache,(await readdir(cache))[0]),'corrupted');
  assert.notEqual(run('corrupt').status,0);
  assert.equal(await readFile(join(cwd,'steps'),'utf8'),steps);
  assert.equal(run('online').status,0);
  assert.equal(run('offline').status,0);
});

test('a shared-cache symlink cannot send toolchain archives into the deployment', async t => {
  const {run,cwd} = await buildFixture(t);
  await mkdir(join(cwd,'public'));
  await symlink(join(cwd,'public'),join(cwd,'.vercel'));
  const result = run('online');
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(await readdir(join(cwd,'public')),[]);
});


test('a single failed archive check blocks all extraction and build commands', async t => {
  const {run,cwd} = await buildFixture(t);
  await writeFile(join(cwd,'tar'),'#!/bin/sh\necho unpacked > extracted\nexec /usr/bin/tar "$@"\n',{mode:0o755});
  const result = run('bad-last');
  assert.notEqual(result.status,0);
  assert.ok(!(await readdir(cwd)).includes('extracted'));
  assert.ok(!(await readdir(cwd)).includes('steps'));
});
