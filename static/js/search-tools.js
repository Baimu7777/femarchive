const fold = (text) => String(text || '').normalize('NFKC').toLowerCase();
const escapeText = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const previewLength = 130;

// A compatibility character can expand to several letters. Highlight its
// original spelling, even when the query matches only part of the expansion.
function originalRange(text, folded, start, end) {
  if (text.length === folded.length) return [start, end];
  let offset = 0;
  let from;
  for (const match of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    offset += fold(match[0]).length;
    if (from === undefined && offset > start) from = match.index;
    if (offset >= end) return [from, match.index + match[0].length];
  }
  return [from ?? start, text.length];
}

function highlight(text, words) {
  const folded = fold(text);
  const spans = [];
  for (const word of words) {
    let start = folded.indexOf(word);
    while (start !== -1) {
      spans.push(originalRange(text, folded, start, start + word.length));
      start = folded.indexOf(word, start + word.length);
    }
  }
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let html = '';
  let cursor = 0;
  for (const [start, end] of spans) {
    if (end <= cursor) continue;
    html += escapeText(text.slice(cursor, start)) + '<mark>' + escapeText(text.slice(Math.max(cursor, start), end)) + '</mark>';
    cursor = end;
  }
  return html + escapeText(text.slice(cursor));
}

// Site search and filtered archives must use the same matching rules.
// Preserve the index's original order within each relevance group.
export function createSearch(query) {
  const phrase = fold(query).trim().replace(/\s+/gu, ' ');
  const words = phrase ? [...new Set(phrase.split(' '))] : [];
  const matches = text => words.every(word => text.includes(word));

  function rank(items) {
    if (!words.length) return items;
    const groups = [[], [], [], []];
    for (const item of items) {
      const title = fold(item.title).trim().replace(/\s+/gu, ' ');
      if (title === phrase) {
        groups[0].push(item);
        continue;
      }
      const names = [title, ...(item.aliases || []).map(fold)].join(' ');
      if (matches(names)) {
        groups[1].push(item);
        continue;
      }
      // Some generated summaries are almost the entire article.
      const details = [names, item.description, item.summary?.slice(0, previewLength),
        ...(item.readingCategories || item.categories || []), ...(item.tags || [])].join(' ');
      if (matches(fold(details))) groups[2].push(item);
      else if (matches(fold([details, item.author, item.summary, item.content].join(' ')))) groups[3].push(item);
    }
    return groups.flat();
  }

  function excerpt(item) {
    const intro = item.preview ?? (item.description || item.summary || item.content || '');
    if (item.preview != null && matches(fold([item.title, ...(item.aliases || [])].join(' ')))) {
      return highlight(intro, words);
    }
    for (const text of new Set([intro, item.content, item.summary])) {
      if (!text) continue;
      const lower = fold(text);
      let index = Infinity;
      for (const word of words) {
        const position = lower.indexOf(word);
        if (position >= 0) index = Math.min(index, position);
      }
      if (!Number.isFinite(index)) continue;
      const [at] = originalRange(text, lower, index, index + 1);
      // Keep the first hit in view even when a phone clips the last lines.
      let start = Math.max(0, at - 26);
      if (/[\uDC00-\uDFFF]/.test(text[start])) start--;
      let end = start + previewLength;
      if (/[\uDC00-\uDFFF]/.test(text[end])) end++;
      return (start ? '…' : '') + highlight(text.slice(start, end), words) + (end < text.length ? '…' : '');
    }
    return escapeText(intro.slice(0, previewLength));
  }

  return { rank, excerpt };
}
