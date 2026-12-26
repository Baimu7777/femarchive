import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { Parser } from 'htmlparser2';
import sharp from 'sharp';
import { buildCache, digest } from './build-cache.mjs';

// Keep the HTML around the image byte-for-byte, including captions, alt text,
// quotes, whitespace and script examples. Only insert new attributes.
function images(html) {
  const entries = [];
  let pictureDepth = 0;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name === 'picture') pictureDepth++;
      if (name === 'img' && attrs.src) {
        const responsive = pictureDepth === 0 && !('srcset' in attrs || 'sizes' in attrs);
        entries.push({start:parser.startIndex + 4, attrs, responsive});
      }
    },
    onclosetag(name) {
      if (name === 'picture') pictureDepth--;
    },
  });
  parser.end(html);
  return entries;
}

function insertAttributes(html, entries) {
  let pos = 0, result = '';
  for (const {start, extra} of entries) {
    if (!extra) continue;
    result += html.slice(pos,start) + extra;
    pos = start;
  }
  return result + html.slice(pos);
}

function loading(attrs, lazy) {
  return (lazy && !('loading' in attrs) && attrs.fetchpriority !== 'high' ? ' loading="lazy"' : '') +
    (!('decoding' in attrs) ? ' decoding="async"' : '');
}

export function deferArchiveImages(html) {
  const entries = images(html);
  let count = 0;
  for (const entry of entries) {
    if (!entry.attrs.src.startsWith('/allsis/media/')) continue;
    entry.extra = loading(entry.attrs, ++count > 2);
  }
  return insertAttributes(html, entries);
}

function localPath(src) {
  if (!/^\/images\/.+\.(?:png|jpe?g|webp|gif)$/i.test(src) || /[?#]/.test(src)) return;
  try {
    const path = decodeURIComponent(src);
    if (/[\\\x00-\x1f?#]/.test(path) || /\/\.{1,2}\//.test(path) || path.startsWith('/images/responsive/')) return;
    return path;
  } catch { /* malformed URL */ }
}

// Avoid multiplying the cost of encoding and auditing the long news scans.
// 768 pixels cover a typical phone at 2x. Zoom always uses the full scan.
const widths = [480,864];
const scanWidths = [768];
const webp = {quality:82, effort:2};
const version = ['responsive-v2', sharp.versions, widths, scanWidths, webp];
const targets = ({width,height}) => height > width * 8 ? scanWidths : widths;

async function generateVariants(bytes, meta, output, cache, stats) {
  const {width,height} = meta.autoOrient;
  // Do not turn GIF, animated WebP or APNG into a single still frame.
  if (bytes.length < 256 * 1024 || width < widths[0] || (meta.pages || 1) > 1 ||
      !['webp','jpeg','png'].includes(meta.format) || (meta.format === 'png' && bytes.includes('acTL'))) return [];
  const source = digest(bytes);
  const candidates = [];
  for (const target of new Set(targets(meta.autoOrient).map(w => Math.min(width,w)))) {
    if (target === width && meta.format === 'webp') continue;
    if (Math.round(height * target / width) > 16383) continue;
    const id = source + ':' + target;
    let variant = cache?.read(id,bytes.length);
    if (!variant) {
      try {
        variant = await sharp(bytes).autoOrient().resize({width:target,withoutEnlargement:true}).webp(webp).toBuffer();
      } catch { continue; } // unsupported inputs keep the original
      // Reuse decisions to omit variants that would barely save any bytes.
      if (variant.length > bytes.length * .9) variant = Buffer.alloc(0);
      cache?.write(id,variant);
    } else if (variant.length) stats.reusedVariants++;
    if (!variant.length) continue;
    const path = '/images/responsive/' + digest(variant) + '.webp';
    mkdirSync(join(output,'images/responsive'),{recursive:true});
    writeFileSync(join(output,path),variant);
    candidates.push({path,width:target});
    stats.variants++;
  }
  return candidates;
}

function attributes(entry, meta, candidates) {
  const {attrs, path} = entry;
  const {width,height} = meta.autoOrient;
  let extra = loading(attrs,true);
  if (!('width' in attrs) && !('height' in attrs)) extra += ` width="${width}" height="${height}"`;
  if (!candidates.length || !entry.responsive) return extra;
  const sources = candidates.map(item => item.path+' '+item.width+'w');
  if (candidates.at(-1).width < Math.min(width, targets(meta.autoOrient).at(-1))) {
    const url = path.split('/').map(encodeURIComponent).join('/');
    sources.push(url+' '+width+'w');
  }
  const limit = Math.min(width,920);
  const sizes = `(max-width: ${limit+32}px) calc(100vw - 32px), ${limit}px`;
  return extra + ` data-responsive-original srcset="${sources.join(', ')}" sizes="${sizes}"`;
}

export async function optimizeArticleImages(output, files) {
  const stats = {variants:0, reusedVariants:0};
  const pages = [], byFile = new Map();
  // The inventory consists only of regular files under the build directory.
  // No URL may cause an external fetch or a read outside that inventory.
  const inventory = new Set(files);
  for (const file of files) {
    if (!file.endsWith('.html') || file.startsWith(join(output,'allsis') + '/')) continue;
    const html = readFileSync(file,'utf8');
    if (!html.includes('/images/')) continue;
    const entries = images(html);
    for (const entry of entries) {
      entry.path = localPath(entry.attrs.src);
      if (!entry.path) continue;
      const source = join(output,entry.path);
      if (!inventory.has(source)) continue;
      if (!byFile.has(source)) byFile.set(source,[]);
      byFile.get(source).push(entry);
    }
    if (entries.length) pages.push({file,html,entries});
  }
  const root = realpathSync(process.cwd());
  const cachePath = relative(realpathSync(output), join(root,'.vercel/cache/responsive'));
  const cache = cachePath.startsWith('..'+sep) ? buildCache(root,'responsive',version) : undefined;
  const work = byFile.entries();
  // Limit peak decoded memory, especially on pages containing tall scans.
  async function worker() {
    for (const [file,entries] of work) {
      const bytes = readFileSync(file);
      let meta;
      try { meta = await sharp(bytes).metadata(); }
      catch { continue; }
      if (!['png','jpeg','webp','gif'].includes(meta.format)) continue;
      const needed = entries.some(entry => entry.responsive);
      const variants = needed ? await generateVariants(bytes,meta,output,cache,stats) : [];
      for (const entry of entries) entry.extra = attributes(entry,meta,variants);
    }
  }
  await Promise.all([worker(),worker()]);
  for (const {file,html,entries} of pages) {
    const updated = insertAttributes(html,entries);
    if (updated !== html) writeFileSync(file,updated);
  }
  return stats;
}
