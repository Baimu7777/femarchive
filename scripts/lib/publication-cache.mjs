// A deployment may reuse only the last authenticated, completely clean scan.
// The build cache is outside public/. It never stores paths, text, origins or credentials.
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = /^[0-9a-f]{64}$/;
const sources = [
  import.meta.url,
  import.meta.resolve('marked'),
  ...['./publication-audit.mjs', '../audit-publication.mjs', '../../publishing/lib/public-hosts.mjs',
      '../../publishing/vendor/sanitize-html.cjs', '../../package-lock.json'].map(p => new URL(p, import.meta.url)),
];

export function outputDigest(path, bytes) {
  return createHash('sha256').update(path).update('\0').update(bytes).digest('hex');
}

async function cachePath() {
  // Do not allow a cache symlink to redirect reads or writes into public/.
  for (const directory of [resolve('.vercel'), resolve('.vercel/cache')]) {
    try { await mkdir(directory, {mode:0o700}); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!(await lstat(directory)).isDirectory()) throw Error('Unusable build cache');
  }
  return join(resolve('.vercel/cache'), 'publication-audit.json');
}

async function restore(file, sign, limits, readRegularFile) {
  try {
    const bytes = await readRegularFile(file, 4 * 1024 * 1024);
    const {items, mac} = JSON.parse(bytes.toString('utf8'));
    if (!Array.isArray(items) || items.length > limits.maxFiles ||
        typeof mac !== 'string' || !hex.test(mac) ||
        !items.every(row => Array.isArray(row) && row.length === 2 && typeof row[0] === 'string' &&
          hex.test(row[0]) && Number.isSafeInteger(row[1]) && row[1] >= 0 && row[1] <= limits.maxTotalBytes) ||
        !timingSafeEqual(sign(items), Buffer.from(mac,'hex'))) return new Map();
    return new Map(items);
  } catch { return new Map(); }
}

export async function openDeploymentCache(policy, readRegularFile) {
  const token = process.env.WEBSITE_PUBLISHING_TOKEN;
  if (!token || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) return null;
  try {
    // Derive a purpose-specific key. Any change to the rules, decoder, runtime
    // or effective private list makes the previous manifest unusable.
    const code = await Promise.all(sources.map(async src => hash(await readFile(new URL(src)))));
    const key = createHmac('sha256', token).update('femarchive/publication-cache/v1\0')
      .update(JSON.stringify([process.versions, code, policy, process.env.VERCEL_ENV,
        process.env.VERCEL_PROJECT_ID, process.env.VERCEL_GIT_COMMIT_REF])).digest();
    const sign = items => createHmac('sha256', key).update(JSON.stringify(items)).digest();
    const file = await cachePath();
    const previous = await restore(file, sign, policy.limits, readRegularFile);
    const current = new Map();
    return {
      previous, current,
      async save() {
        const items = [...current];
        const temp = file + '.' + randomUUID();
        try {
          await writeFile(temp, JSON.stringify({items, mac:sign(items).toString('hex')}),
            {mode:0o600, flag:'wx'});
          await rename(temp, file);
          return true;
        } catch (error) {
          if (error.code !== 'EEXIST') await unlink(temp).catch(() => {});
          return false;
        }
      },
    };
  } catch { return null; } // A cache problem must never turn into an approval.
}
