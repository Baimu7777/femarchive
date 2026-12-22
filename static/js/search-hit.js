// Search links are local fragments. Only match the highlighted spelling, even
// when the page has changed since indexing (a correction link works differently).
const prefix = '#search-hit=';
const compact = s => s.replace(/\s/g, '');

function readHit(hash) {
  if (!hash.startsWith(prefix) || hash.length > 5000) return null;
  try {
    const hit = JSON.parse(decodeURIComponent(hash.slice(prefix.length)));
    if (typeof hit?.text !== 'string' || hit.text.length > 300 || !hit.text.trim() ||
        typeof hit.before !== 'string' || hit.before.length > 32 ||
        typeof hit.after !== 'string' || hit.after.length > 32 ||
        !Number.isSafeInteger(hit.at) || hit.at < 0) return null;
    return hit;
  } catch {
    return null;
  }
}

export function locateSearchHit(text, hash) {
  const hit = readHit(hash);
  if (!hit) return null;
  // Hugo collapses whitespace in the index. Keep a map back to the DOM's
  // UTF-16 offsets, including newlines and text split over inline elements.
  const offsets = [];
  for (let i = 0; i < text.length; i++) if (!/\s/.test(text[i])) offsets.push(i);
  const source = compact(text);
  const word = compact(hit.text);
  const left = compact(hit.before), right = compact(hit.after);
  let best = -1, score = -1, tied = false;
  for (let i = source.indexOf(word); i !== -1; i = source.indexOf(word, i + 1)) {
    let a = 0, b = 0;
    while (a < left.length && source[i - 1 - a] === left[left.length - 1 - a]) a++;
    while (b < right.length && source[i + word.length + b] === right[b]) b++;
    if (a + b > score) {
      best = i;
      score = a + b;
      tied = false;
    } else if (a + b === score) {
      tied = true;
      if (i === hit.at) best = i;
    }
  }
  // A shared word alone is not proof that a revised passage still exists.
  // Use the original offset only to disambiguate equally good contexts.
  if (score < Math.min(8, left.length + right.length) || (tied && best !== hit.at)) return null;
  return {start: offsets[best], end: offsets[best + word.length - 1] + 1};
}

// The archive stores the post and each reply in separate elements. Exclude
// quoted replies, author labels, navigation and live comments from the search.
function findRange(roots, hash) {
  const nodes = [];
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) nodes.push(walker.currentNode);
  }
  const hit = locateSearchHit(nodes.map(n => n.data).join(''), hash);
  if (!hit) return null;
  const range = document.createRange();
  let pos = 0, first;
  for (const [i, node] of nodes.entries()) {
    const end = pos + node.length;
    if (pos <= hit.start && hit.start < end) {
      first = i;
      range.setStart(node, hit.start - pos);
    }
    if (hit.end <= end) {
      range.setEnd(node, hit.end - pos);
      return {range, nodes:nodes.slice(first, i + 1)};
    }
    pos = end;
  }
  return null;
}

// Use separate marks so a phrase can cross links and emphasis without
// replacing either element or changing the reader's own text selection.
function markText({range, nodes}) {
  const {startOffset, endOffset} = range;
  const marks = [];
  for (const [i, node] of nodes.entries()) {
    const from = i === 0 ? startOffset : 0;
    const to = i === nodes.length - 1 ? endOffset : node.length;
    if (from === to) continue;
    if (to < node.length) node.splitText(to);
    const text = from ? node.splitText(from) : node;
    const mark = document.createElement('mark');
    mark.setAttribute('data-search-hit', '');
    text.before(mark);
    mark.append(text);
    marks.push(mark);
  }
  range.setStart(marks[0].firstChild, 0);
  const last = marks[marks.length - 1].lastChild;
  range.setEnd(last, last.length);
  return () => {
    const parents = new Set(marks.map(mark => mark.parentElement));
    for (const mark of marks) mark.replaceWith(...mark.childNodes);
    for (const parent of parents) parent?.normalize();
  };
}

function revealHorizontal(range) {
  for (let el = range.startContainer.parentElement; el && el !== document.body; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth || getComputedStyle(el).overflowX === 'visible') continue;
    const box = range.getBoundingClientRect();
    const left = el.getBoundingClientRect().left + el.clientLeft;
    if (box.left >= left && box.right <= left + el.clientWidth) continue;
    const offset = box.left - left - Math.max(0, el.clientWidth - box.width) / 2;
    el.scrollBy({left:offset, behavior:'instant'});
  }
}

function follow(hash) {
  const hit = readHit(hash);
  if (!hit) return;
  const body = document.querySelector('.article-content');
  let desc = document.querySelector('.article-hero__desc');
  // Some information pages use the description only for their search listing.
  // Show that exact site-provided text while a link into it is active.
  let temporary;
  if (body && hit.description && !desc) {
    const text = document.querySelector('meta[name="description"]')?.content;
    if (text && locateSearchHit(text, hash)) {
      temporary = desc = document.createElement('p');
      desc.className = 'article-hero__desc';
      desc.textContent = text;
      body.before(desc);
    }
  }
  const roots = body ? [body] : document.querySelectorAll('.topic-richtext, .reply-content');
  // The archive importer indexes paragraphs without intervening media cards
  // or captions. Some older snapshots also have text outside paragraphs.
  const paragraphs = !body && document.querySelectorAll('.topic-richtext p, .reply-content p');
  const find = () => (hit.description && desc && findRange([desc], hash)) ||
    (paragraphs && findRange(paragraphs, hash)) || findRange(roots, hash) ||
    (!body && findRange(document.querySelectorAll('.anthology-card-card, .reply-doc h4, .topic-doc h3'), hash));
  let match = find();
  if (!match) {
    // A single archive entry can index several numbered snapshots. Only
    // follow the next local page of this same topic, never a stored URL.
    const topic = /^\/allsis\/topics\/(\d+)\/(\d+)\/$/.exec(location.pathname);
    if (topic) {
      const next = '/allsis/topics/' + topic[1] + '/' + (Number(topic[2]) + 1) + '/';
      if (document.querySelector('.paginator .next a')?.getAttribute('href') === next) {
        location.replace(next + hash);
        return;
      }
    }
    const notice = document.createElement('p');
    notice.className = 'report-location-notice';
    notice.setAttribute('role', 'status');
    notice.textContent = '这段内容可能已更新，未找到「' + hit.text + '」。';
    (body || roots[0])?.before(notice);
    return () => notice.remove();
  }

  const name = 'search-hit';
  let unmark;
  const paint = () => {
    const {range} = match;
    for (let el = range.startContainer.parentElement; el; el = el.parentElement) {
      if (el.tagName === 'DETAILS') el.open = true;
    }
    if (globalThis.CSS?.highlights && typeof Highlight === 'function') {
      CSS.highlights.set(name, new Highlight(range));
    } else {
      unmark = markText(match);
    }
  };
  paint();

  // A long paragraph can be taller than the phone. Center the actual range,
  // and keep it there through late layout changes until the reader takes over.
  const nav = document.querySelector('.publication-interior-nav');
  const events = new AbortController();
  const {signal} = events;
  let frame;
  const align = () => {
    if (frame || signal.aborted) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (signal.aborted) return;
      const {range} = match;
      revealHorizontal(range);
      const box = range.getBoundingClientRect();
      if (!box.height) return;
      const top = Math.max(0, nav?.getBoundingClientRect().bottom || 0);
      const offset = box.top + Math.min(box.height, innerHeight - top) / 2 - (innerHeight + top) / 2;
      if (Math.abs(offset) > 1) window.scrollBy({top: offset, behavior:'instant'});
    });
  };
  const resize = new ResizeObserver(align);
  resize.observe(document.querySelector('.article-main') || document.body);
  window.addEventListener('load', align, {capture:true, signal});
  window.addEventListener('resize', align, {signal});
  document.fonts?.ready.then(align);
  align();
  const release = () => {
    events.abort();
    resize.disconnect();
  };
  for (const event of ['wheel', 'pointerdown', 'touchmove', 'keydown']) {
    window.addEventListener(event, release, {passive:true, signal});
  }

  // Automatic lexicon links may replace the nodes under a live Range.
  let active = true;
  if (body?.hasAttribute('data-lexicon-self')) window.LexiconPeek?.load().then(() => {
    if (!active) return;
    unmark?.();
    const fresh = find();
    if (!fresh) return;
    match = fresh;
    paint();
    align();
  });
  return () => {
    active = false;
    temporary?.remove();
    release();
    globalThis.CSS?.highlights?.delete(name);
    unmark?.();
  };
}

if (typeof window !== 'undefined') {
  let clear;
  const jump = () => {
    clear?.();
    clear = follow(location.hash);
  };
  window.addEventListener('hashchange', jump);
  if (document.readyState === 'complete') jump();
  else document.addEventListener('DOMContentLoaded', jump, {once:true});
}
