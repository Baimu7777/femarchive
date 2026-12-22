// The runtime cache is authenticated. The separate reviewed image list is pinned in build.sh.
// The build cache is outside public/. It never stores paths, text, origins or credentials.
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { libraryOrigin } from '../../publishing/lib/public-hosts.mjs';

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

// Image content has no path-dependent decoding. The directory walk still
// checks every name, symlink, size and byte count before looking up a digest.
const png = Buffer.from([137,80,78,71,13,10,26,10]);
export function imageDigest(path, bytes) {
  if (!/\.(?:jpe?g|png|webp|gif)$/i.test(path)) return;
  if (!(bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) &&
      !bytes.subarray(0,8).equals(png) &&
      !(bytes.toString('latin1',0,4) === 'RIFF' && bytes.toString('latin1',8,12) === 'WEBP') &&
      !/^GIF8[79]a$/.test(bytes.toString('latin1',0,6))) return;
  // A leading NUL separates this key from every valid relative path key.
  return outputDigest('\0image', bytes);
}

// Review only files for which NO inspected view even contained the public
// parent domain. This covers any subdomain in that zone without embedding
// a private origin (or even a hash of one) in the repository.
export const reviewDomain = new URL(libraryOrigin).hostname.split('.').slice(1).join('.');
const sourceHashes = () => Promise.all(sources.map(async src => hash(await readFile(new URL(src)))));
async function imagePolicy(limits) {
  const {node, v8, icu, unicode, zlib} = process.versions;
  return hash(JSON.stringify([node, v8, icu, unicode, zlib, await sourceHashes(), limits, reviewDomain]));
}

export async function saveImageReview(images, limits) {
  const items = [...images].sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  const data = JSON.stringify({policy:await imagePolicy(limits), items}) + '\n';
  // Offline review only. Neither replace the trusted list nor update its pin.
  await writeFile('reviewed-images.json', data, {flag:'wx', mode:0o600});
  return hash(data);
}

function validItems(items, limits) {
  return Array.isArray(items) && items.length <= limits.maxFiles &&
    items.every(row => Array.isArray(row) && row.length === 2 && typeof row[0] === 'string' &&
      hex.test(row[0]) && Number.isSafeInteger(row[1]) && row[1] >= 0 && row[1] <= limits.maxTotalBytes);
}

export async function loadImageReview(pin, limits, needles, readRegularFile) {
  // Other private domains require the full scanner or the original, policy-
  // specific signed cache. The pinned list is never read from a build cache.
  if (!pin || !needles.every(host => host.endsWith('.' + reviewDomain))) return;
  try {
    const bytes = await readRegularFile(resolve('scripts/reviewed-images.json'), 4 * 1024 * 1024);
    if (hash(bytes) !== pin) return;
    const {policy, items} = JSON.parse(bytes.toString('utf8'));
    if (policy === await imagePolicy(limits) && validItems(items, limits)) return new Map(items);
  } catch { /* Missing or corrupt records are cache misses. */ }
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
    if (!validItems(items, limits) || typeof mac !== 'string' || !hex.test(mac) ||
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
    const code = await sourceHashes();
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
