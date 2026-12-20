import {assertNoPrivateText} from '../publishing/lib/document.mjs';
import {privateForumHosts} from '../publishing/lib/receiver.mjs';
import {containsUnlistedHost} from '../publishing/lib/public-hosts.mjs';

const hidden = '含有非公开地址，内容已隐藏。';

// This module only runs on the server. The public-host policy applies even
// without a configured list. A malformed explicit list must fail closed.
export function commentPrivacy(origin, forumOrigins) {
  const hosts = forumOrigins === undefined ? [] : privateForumHosts(forumOrigins,{publicOrigin:origin});
  if (!hosts) throw Error('Invalid comment privacy configuration');
  function allowed(text) {
    try {
      assertNoPrivateText([text], hosts, containsUnlistedHost);
      return true;
    } catch { return false; }
  }
  function safeValue(value, depth=0) {
    if (depth>30) return false;
    if (typeof value==='string') return allowed(value);
    if (!value || typeof value!=='object') return true;
    return Object.entries(value).every(([key,part])=>allowed(key)&&safeValue(part,depth+1));
  }
  // Preserve comment IDs, pagination, and unaffected child replies. Protect
  // both Waline's rendered HTML and the original text used by report editors.
  function clean(value, depth=0) {
    if (depth>30) throw Error('Nested response too deep');
    if (typeof value==='string') return allowed(value) ? value : '';
    if (!value || typeof value!=='object') return value;
    if (Array.isArray(value)) return value.map(v=>clean(v,depth+1));
    const result=Object.create(null);
    let hideBody=false;
    for (const [key,part] of Object.entries(value)) {
      if (!allowed(key)) continue;
      const filtered=clean(part,depth+1);
      if ((key==='comment'||key==='orig') && typeof part==='string' && filtered!==part) hideBody=true;
      result[key]=filtered;
    }
    if (hideBody) {
      result.comment=hidden;
      if ('orig' in result) result.orig=hidden;
    }
    return result;
  }
  return {safeValue,clean,message:text=>allowed(text)?text:hidden};
}
