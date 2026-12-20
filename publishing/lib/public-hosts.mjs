// Only already-public names belong here. Extra private origins stay server-side.
const domain = 'feminism-nv.top';
export const libraryOrigin = 'https://herarchive.' + domain;
const publicHosts = new Set(['herarchive', 'waline', 'hermarks'].map(name => name + '.' + domain));

export function containsUnlistedHost(value) {
  // Input views are NFKC-normalized before checking decoded strings.
  if (!value.includes('feminism') && !/[\u200b-\u200f\u2060\ufeff]/u.test(value)) return false;
  const text = value.replace(/[\u200b-\u200f\u2060\ufeff]/gu, '').replace(/[。\uff61\uff0e]/gu, '.');
  for (let start = text.indexOf(domain); start >= 0; start = text.indexOf(domain, start + domain.length)) {
    let left = start;
    while (left && /[a-z0-9._-]/.test(text[left - 1])) left--;
    if (!publicHosts.has(text.slice(left, start + domain.length))) return true;
  }
  return false;
}
