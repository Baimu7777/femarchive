import { parseDocument } from 'htmlparser2';
import { Marked } from 'marked';

// Goldmark applies typographic substitutions to Markdown inline text. Raw
// HTML in cards or captioned figures and escaped Markdown retain their text.
const punctuation = { '...': '…', '---': '—', '--': '–', '<<': '«', '>>': '»' };
const markdown = new Marked({ walkTokens(token) {
  if (token.type === 'text' && !token.escaped) {
    token.text = token.text.replace(/\.\.\.|---|--|<<|>>/g, source => punctuation[source]);
  }
}, renderer: {
  // Hugo's image hook displays the Markdown image description as a caption.
  image({ tokens }) { return `<figcaption>${this.parser.parseInline(tokens)}</figcaption>`; },
} });

// The archive's lexicon-peek.js skips these elements when linking visible text.
const skipText = new Set(['a', 'h1', 'h2', 'h3', 'h4', 'code', 'pre', 'script', 'style', 'button']);
const wordChar = character => Boolean(character) && /[a-z0-9_]/i.test(character);
const foldQuotes = text => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
const escapePattern = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Find destinations the published page can expose. Hugo links tag chips by
 * trimmed, case-insensitive title or alias. Its browser script links visible
 * text by exact spelling, longest first, including comments and captions. */
export function pageTermLinks(terms, publicOrigin, selfPath, sectionOf = () => undefined) {
  const byTag = new Map(), byName = new Map(), byPath = new Map();
  const customNames = new Set();
  function index(map, key, term) {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(term);
  }
  for (const term of terms) {
    const path = new URL(term.url).pathname;
    index(byPath, path, term);
    // News is registered for the receiver's explicit body links. The site's
    // browser index and tag-chip template both draw from its lexicon section.
    const section = sectionOf(term);
    if (section && section !== 'lexicon') continue;
    const uncertain = !section && path !== `/lexicon/${term.articleId}/`;
    for (const name of [term.title, ...(term.aliases ?? [])]) {
      index(byTag, name.trim().toLowerCase(), term);
      if (path === selfPath) continue;
      index(byName, name, term);
      if (uncertain) customNames.add(name);
    }
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  // Hugo chooses straight, opening or closing quotes from inline context.
  // Compare all possible spellings when the choice can change a candidate.
  const quoted = names.filter(name => /['"‘’“”]/.test(name)).map(foldQuotes);
  const makePattern = values => values.length ? new RegExp(values.map(escapePattern).join('|'), 'u') : null;
  const quotedPattern = makePattern(quoted), customPattern = makePattern([...customNames]);
  const foldedNames = quoted.length ? names.map(name => foldQuotes(name)) : [];
  const pattern = names.length ? new RegExp(names.map(escapePattern).join('|'), 'gu') : null;
  return (document, pageUrl) => {
    const found = new Set();
    if (!byPath.size) return found;
    // Duplicate names can resolve to different pages in the site's display order.
    const add = records => { for (const term of records ?? []) found.add(term); };
    const tags = document.metadata.tags;
    if (Array.isArray(tags)) for (const tag of tags) add(byTag.get(String(tag).trim().toLowerCase()));
    function matchText(text) {
      const bounded = (name, start) => !(wordChar(name[0]) && wordChar(text[start - 1]))
        && !(wordChar(name.at(-1)) && wordChar(text[start + name.length]));
      const folded = quotedPattern && /['"]/.test(text) ? foldQuotes(text) : null;
      const ambiguousQuotes = folded !== null && quotedPattern.test(folded);
      // Historical custom permalinks do not identify their Hugo section. When
      // such a candidate occurs, it cannot displace a confirmed lexicon name.
      if (ambiguousQuotes || customPattern?.test(text)) {
        const source = ambiguousQuotes ? folded : text;
        names.forEach((name, index) => {
          const spelling = ambiguousQuotes ? foldedNames[index] : name;
          for (let at = source.indexOf(spelling); at >= 0; at = source.indexOf(spelling, at + 1)) {
            if (bounded(name, at)) { add(byName.get(name)); break; }
          }
        });
        return;
      }
      // A rejected Latin boundary still consumes the whole name in the browser.
      for (const match of text.matchAll(pattern)) {
        if (bounded(match[0], match.index)) add(byName.get(match[0]));
      }
    }
    function visit(node, textAllowed = true) {
      if (node.type === 'text') {
        if (textAllowed && pattern) matchText(node.data);
        return;
      }
      if (node.name === 'a' && node.attribs.href) {
        const url = URL.parse(node.attribs.href, pageUrl);
        if (url?.origin === publicOrigin) add(byPath.get(url.pathname));
      }
      // The browser skips inserting links under headings, but a heading can
      // already contain a link emitted by the receiver or written by an editor.
      const childTextAllowed = textAllowed && !skipText.has(node.name);
      for (const child of node.children ?? []) visit(child, childTextAllowed);
    }
    visit(parseDocument(markdown.parse(document.body, { async: false })));
    return found;
  };
}
