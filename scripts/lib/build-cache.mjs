// Cache computed assets outside Hugo's output. A shared cache is untrusted.
// Bind each value to its purpose, algorithm and input. Missing credentials,
// unexpected bytes and unavailable cache space always mean recompute.
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function buildCache(root, name, version) {
  const token = process.env.WEBSITE_PUBLISHING_TOKEN;
  if (!token || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) return;
  let dir = root;
  try {
    for (const part of ['.vercel', 'cache', name]) {
      dir = join(dir, part);
      try { mkdirSync(dir, {mode:0o700}); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      if (!lstatSync(dir).isDirectory()) return;
    }
  } catch { return; }
  const secret = createHmac('sha256',token)
    .update(JSON.stringify(['library-build-cache-v1',name,version,process.env.VERCEL_PROJECT_ID,
      process.env.VERCEL_ENV, process.env.VERCEL_GIT_COMMIT_REF]))
    .digest();
  const sign = (id,bytes) => createHmac('sha256',secret).update(id).update(bytes).digest();
  return {
    read(input, maxBytes) {
      const id = digest(input), path = join(dir,id);
      try {
        const info = lstatSync(path);
        if (!info.isFile() || info.size > maxBytes + 32 || info.size < 32) return;
        const data = readFileSync(path);
        const bytes = data.subarray(32);
        if (timingSafeEqual(data.subarray(0,32),sign(id,bytes))) return bytes;
      } catch { /* cache miss */ }
    },
    write(input, bytes) {
      const id = digest(input), path = join(dir,id), temporary = path+'.'+randomUUID();
      try {
        writeFileSync(temporary,Buffer.concat([sign(id,bytes),bytes]),{flag:'wx',mode:0o600});
        renameSync(temporary,path);
      } catch (error) {
        if (error.code !== 'EEXIST') {
          try { unlinkSync(temporary); } catch { /* unavailable cache */ }
        }
      }
    },
  };
}
