import { next } from '@vercel/edge';
import { start, end, reviewerDigest, notice } from './deploy/maintenance-window.js';

const cookie = '__Host-library-review';
const privateHeaders = {
  'Cache-Control': 'private, no-store, max-age=0',
  'Cloudflare-CDN-Cache-Control': 'no-store',
  'Vercel-CDN-Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY'
};
const htmlHeaders = { ...privateHeaders, 'Content-Type': 'text/html; charset=utf-8' };
const login = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>文库验收</title>
<body style="margin:15vh auto;max-width:26em;padding:1em;background:#faf6ee;color:#863c36;text-align:center;font:18px/1.8 system-ui">
<h1>女议文库</h1><p>正在确认验收权限…</p><script>
(async () => {
  const key = location.hash.slice(1);
  history.replaceState(null,'',location.pathname);
  const status = document.querySelector('p');
  try {
    if (key && /^[a-f0-9]{64}$/.test(key)) {
      const result = await fetch(location.pathname, {method:'POST',body:key,cache:'no-store',redirect:'error'});
      if (!result.ok) throw Error();
    }
    const check = await fetch('/__library_review/status', {cache:'no-store',redirect:'error'});
    if (check.status !== 204) throw Error();
    status.textContent='验收已开启，有效至北京时间 21:00。';
    const home = document.createElement('a');
    home.href='/'; home.textContent='进入文库首页 ↗'; status.after(home);
  } catch { status.textContent='未取得验收权限，请在系统浏览器重新打开专用入口。'; }
})();
</script></body></html>`;

async function approved(key) {
  if (!/^[a-f0-9]{64}$/.test(key)) return false;
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  return Array.from(bytes, x => x.toString(16).padStart(2,'0')).join('') === reviewerDigest;
}

export default async function middleware(request) {
  const now = Date.now();
  if (now >= end) return next();
  const url = new URL(request.url);
  const review = url.pathname.replace(/\/$/, '') === '/__library_review';
  const status = url.pathname === '/__library_review/status';
  if (now < start && !review && !status) return next();
  if (review && request.method === 'GET') return new Response(login, {headers: htmlHeaders});
  if (review && request.method === 'POST') {
    if (request.headers.get('origin') !== url.origin ||
        (request.headers.has('content-length') && Number(request.headers.get('content-length')) !== 64)) {
      return new Response(null, {status:403, headers:privateHeaders});
    }
    // The secret travels in a fragment and POST body only, never a query string.
    const reader = request.body?.getReader();
    let key = '';
    if (reader) {
      const decoder = new TextDecoder();
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        if (key.length + value.length > 64) return new Response(null, {status:413, headers:privateHeaders});
        key += decoder.decode(value);
      }
    }
    if (!await approved(key)) return new Response(null, {status:403, headers:privateHeaders});
    return new Response(null, {status:204, headers: {...privateHeaders,
      'Set-Cookie': cookie+'='+key+'; Path=/; Secure; HttpOnly; SameSite=Lax; Expires='+new Date(end).toUTCString()
    }});
  }
  const session = (request.headers.get('cookie') || '').split(';')
    .map(s => s.trim()).find(s => s.startsWith(cookie + '='))?.slice(cookie.length + 1);
  const authorized = await approved(session || '');
  if (status) return new Response(null, {status:authorized ? 204 : 403, headers:privateHeaders});
  if (authorized) return next({headers: privateHeaders});
  const headers = {...htmlHeaders, 'Retry-After':String(Math.ceil((end - now) / 1000))};
  if (url.pathname.startsWith('/api/')) {
    return new Response(JSON.stringify({error:'文库维护中，请稍后再试'}), {
      status:503, headers:{...headers,'Content-Type':'application/json; charset=utf-8'}
    });
  }
  return new Response(request.method === 'HEAD' ? null : notice, {status:503, headers});
}
