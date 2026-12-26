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

// Link the original spelling and its context, never the reader's raw query.
// The offset breaks ties when the same phrase and surroundings repeat.
function highlight({source, url, description}, words, offset, limit) {
  const text = source.slice(offset, limit);
  const local = /^\/(?:[\w-]+\/)+$/.test(url);
  const prior = local ? source.slice(0, offset).replace(/\s/g, '').length : 0;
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
    const from = Math.max(cursor, start);
    const hit = text.slice(from, end);
    const mark = '<mark>' + escapeText(hit) + '</mark>';
    html += escapeText(text.slice(cursor, from));
    if (local) {
      const target = {
        text: hit,
        before: source.slice(Math.max(0, offset + from - 32), offset + from),
        after: source.slice(offset + end, offset + end + 32),
        at: prior + text.slice(0, from).replace(/\s/g, '').length,
        description,
      };
      const href = url + '#search-hit=' + encodeURIComponent(JSON.stringify(target));
      html += '<a class="search-hit" href="' + href + '" title="定位到原文">' + mark + '</a>';
    } else {
      html += mark;
    }
    cursor = end;
  }
  return html + escapeText(text.slice(cursor));
}

const bodyText = item => item.content || (item.description ? '' : item.summary);

// Keep the result and its title on page 1, but build each hit from the
// same page (and text) as its destination. No URLs are read from offsets.
function passages(item) {
  const {url, description, pageStarts} = item;
  const result = [];
  if (description) result.push({source:description, url, description:true});
  const source = bodyText(item);
  if (!source) return result;
  if (item.section === 'allsis' && /^\/allsis\/topics\/\d+\/1\/$/.test(url) &&
      Array.isArray(pageStarts) && pageStarts[0] === 0 &&
      pageStarts.every((n,i) => Number.isSafeInteger(n) && n <= source.length + 1 &&
        (!i || n >= pageStarts[i-1]))) {
    pageStarts.forEach((start, i) => {
      const text = source.slice(start, pageStarts[i+1]).trim();
      if (text) result.push({source:text, url:url.slice(0,-2) + (i+1) + '/'});
    });
  } else {
    result.push({source,url});
  }
  return result;
}

// Index records are immutable for the lifetime of their fetched JSON.
// Weak keys let the browser release all derived strings with the old index.
const searchRows = new WeakMap();
function searchRow(item) {
  let row = searchRows.get(item);
  if (!row) {
    const title = fold(item.title).trim().replace(/\s+/gu, ' ');
    const names = [title, ...(item.aliases || []).map(fold)].join(' ');
    const details = [names, item.description,
      ...(item.readingCategories || item.categories || []), ...(item.tags || [])].join(' ');
    row = {title, names, details, metadata:fold(details)};
    searchRows.set(item, row);
  }
  return row;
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
      const row = searchRow(item);
      if (row.title === phrase) {
        groups[0].push(item);
        continue;
      }
      if (matches(row.names)) {
        groups[1].push(item);
        continue;
      }
      if (matches(row.metadata)) {
        groups[2].push(item);
      } else if (matches(row.full ??= fold([row.details, item.author, bodyText(item)].join(' ')))) {
        // Old cached summaries may contain HTML entities. Only use them to
        // rank an already verified result, never to manufacture a match.
        const inSummary = item.summary && matches(row.intro ??= fold(row.details + ' ' + item.summary.slice(0, previewLength)));
        groups[inSummary ? 2 : 3].push(item);
      }
    }
    return groups.flat();
  }

  function excerpt(item) {
    const intro = item.preview ?? (item.description || item.summary || item.content || '');
    // Use previews only for display. Truncated text and encoded entities
    // cannot reliably identify a position in the original document.
    let first;
    for (const passage of passages(item)) {
      if (!phrase) break;
      const lower = fold(passage.source);
      const exact = lower.indexOf(phrase);
      if (exact >= 0) return snippet(passage, lower, exact, phrase, [phrase]);
      if (first) continue;
      for (const word of words) {
        const index = lower.indexOf(word);
        if (index >= 0 && (!first || index < first.index)) first = {passage, lower, index, word};
      }
    }
    if (first) return snippet(first.passage, first.lower, first.index, first.word, words);
    return escapeText(intro.slice(0, previewLength));
  }

  function snippet(passage, lower, index, word, terms) {
    const text = passage.source;
    // Reserve room for the match before adding any surrounding text.
    const [at, until] = originalRange(text, lower, index, index + word.length);
    const available = Math.max(0, previewLength - (until - at));
    let start = Math.max(0, at - Math.min(26, available));
    if (/[\uDC00-\uDFFF]/.test(text[start])) start--;
    let end = Math.max(until, start + previewLength);
    // Section searches also accept pastes longer than a link can carry.
    if (until - at > 300) {
      end = at + 300;
      if (/[\uDC00-\uDFFF]/.test(text[end])) end--;
      terms = [fold(text.slice(at, end))];
    }
    if (/[\uDC00-\uDFFF]/.test(text[end])) end++;
    return (start ? '…' : '') + highlight(passage, terms, start, end) + (end < text.length ? '…' : '');
  }

  return { rank, excerpt };
}
