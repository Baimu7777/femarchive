import { parseDocument } from 'htmlparser2';
import { Marked } from 'marked';

// Hugo's Markdown image hook also displays the image's alt text as a caption.
const markdown = new Marked({ renderer: {
  image({ tokens }) { return `<figcaption>${this.parser.parseInline(tokens)}</figcaption>`; },
} });

// The archive's lexicon-peek.js skips these elements when linking visible text.
const skipText = new Set(['a', 'h1', 'h2', 'h3', 'h4', 'code', 'pre', 'script', 'style', 'button']);
const wordChar = character => Boolean(character) && /[a-z0-9_]/i.test(character);
const escapePattern = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Find destinations the published page can expose. Hugo links tag chips by
 * trimmed, case-insensitive title or alias. Its browser script links visible
 * text by exact spelling, longest first, including comments and captions. */
export function pageTermLinks(terms, publicOrigin, selfPath) {
  const byTag = new Map(), byName = new Map(), byPath = new Map();
  function index(map, key, term) {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(term);
  }
  for (const term of terms) {
    const path = new URL(term.url).pathname;
    index(byPath, path, term);
    for (const name of [term.title, ...(term.aliases ?? [])]) {
      index(byTag, name.trim().toLowerCase(), term);
      if (path !== selfPath) index(byName, name, term);
    }
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const pattern = names.length ? new RegExp(names.map(escapePattern).join('|'), 'gu') : null;
  return (document, pageUrl) => {
    const found = new Set();
    if (!byPath.size) return found;
    // Duplicate names can resolve to different pages in the site's display order.
    const add = records => { for (const term of records ?? []) found.add(term); };
    const tags = document.metadata.tags;
    if (Array.isArray(tags)) for (const tag of tags) add(byTag.get(String(tag).trim().toLowerCase()));
    function visit(node) {
      if (node.type === 'text') {
        if (!pattern) return;
        // A rejected Latin boundary still consumes the whole name in the browser.
        for (const match of node.data.matchAll(pattern)) {
          const name = match[0], start = match.index;
          if (wordChar(name[0]) && wordChar(node.data[start - 1])) continue;
          if (wordChar(name.at(-1)) && wordChar(node.data[start + name.length])) continue;
          add(byName.get(name));
        }
        return;
      }
      if (node.name === 'a' && node.attribs.href) {
        const url = URL.parse(node.attribs.href, pageUrl);
        if (url?.origin === publicOrigin) add(byPath.get(url.pathname));
      }
      if (!skipText.has(node.name)) for (const child of node.children ?? []) visit(child);
    }
    visit(parseDocument(markdown.parse(document.body, { async: false })));
    return found;
  };
}
