import { createHash } from 'node:crypto';
import { parseDocument } from 'htmlparser2';
import { marked } from 'marked';
import { fail } from './errors.mjs';

// These hand-set articles predate the editor. Only the reviewed bodies may use
// this reader, even if an administrator refreshes the Git registry later.
// New articles and edited layouts must pass the ordinary strict converter.
const reviewed = new Map([
  ['261002', '1818fe405825f2172e8ae5f12e9f41b52a95e50d3fafe363def3c421d7f243ad'],
  ['261003', 'dde9caa79350f8963785a397a8ea957eede6fb14b42ca04f1f2156b715333dc2'],
  ['261007', '6575189a8dae42fd7ff36324659d628fe2c00e4cfabf3810032e70a1d1afd4af'],
  ['261009', '425bbf89c4fc38c6d067c8f9b911912522a53f066d77cfb68ab7c758358f23e3'],
  ['261011', '85e92a5e418336638cf857d0c5a91c58746b45a14b6de234d2a7bbed3643eac0'],
  ['261012', '9b55f636e16241c296adb0cfe78c871a9ae284de2bc6ab5bff2ea8e1ec1c81ba'],
  ['261023', '3d3d7e435f0f85f3803b5d9e9aae131a08573e787b94dfca3aa7c2f12490352d'],
  ['261024', 'c5c6362d80bd77172957403a1e6f0b61cb44e95be11f80f9c3fbd50f4e63ddfe'],
  ['261025', 'c260a800ebfef13a4662f626648603f19e5ac3c820276aded17fb27c76ddb743'],
  ['261026', '9ba4fd9678394c30e6f3d1f4e5bbaac07f056655f7d128491e243c4470794132'],
  ['261027', '7c004437a0404fa62ce2a8c5e81d9149659ca3ce799c3112f9f64851c9dba33f'],
  ['261029', 'd2166a2a157cbfe31dd3117a4e2ba4ea393e9d15cd9482a89d06e839d3faf2b3'],
  ['261030', 'c8bf982f2edb17e978918499a5dfce259978a92a988363d4ceb4e63ca3ac7172'],
  ['261031', 'fee38dcff007633636b063e2cf217c973f96cd31cd0625e05252d02c8bc86fde'],
  ['261033', '1279541afbf09bb34b7c597c29bea4faaa894d5d9f5482fd88f7791ee817e554'],
  ['261035', 'b93780f0ec00ea3c86d26d2dc68d911a358067661d6f23ad6552e8f6b6dbb24c'],
]);

const invalid = () => fail(409, 'LEGACY_MARKUP');
const escape = s => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const block = (type, content) => '<div data-publication-layout="' + type + '">' + content + '</div>';
const simple = new Set('p b i strong em u s mark blockquote h1 h2 h3 h4 h5 h6 li ul code pre'.split(' '));

function expand(source) {
  // Convert whole blocks before Markdown. Putting the boundaries on their own
  // lines keeps paragraphs and lists inside cards, including one-line replies.
  const layouts = { card:'card', replycard:'reply', quote:'quote', 'quote-center':'centered' };
  const start = type => '\n\n<div data-publication-layout="' + type + '">\n\n';
  const end = '\n\n</div>\n\n';
  const body = source
    .replace(/^(#{1,6} .+?)\s+\{#[^{}\n]+\}$/gmu, '$1')
    .replace(/。<p>$/gmu, '。\n')
    .replace(/\[\^(\d+)\]:/gu, '**〔$1〕** ')
    .replace(/\[\^(\d+)\]/gu, '〔$1〕')
    .replace(/\{\{<\s*hl\s+block=true\s*>\}\}([\s\S]*?)\{\{<\s*\/hl\s*>\}\}/gu, (_, inner) => start('highlight') + inner + end)
    .replace(/\{\{<\s*(\/?)hl\s*>\}\}/gu, '<$1mark>')
    // An inline tag after a CJK letter can prevent Markdown from pairing **.
    .replace(/\*\*(<mark>[^<\n]+<\/mark>)\*\*/gu, '<strong>$1</strong>')
    .replace(/\{\{<\s*(\/?)(card|replycard|quote|quote-center)\s*>\}\}/gu, (_, close, name) => close ? end : start(layouts[name]))
    .replace(/\{\{< commentsection title="评论交流区" >\}\}/gu, '<p><strong>评论交流区</strong></p>')
    .replace(/\{\{< linkcard\s+url="([^"]+)"\s+site="([^"]+)"\s+title="([^"]+)"\s+desc=""\s+image="([^"]+)"\s+>\}\}/gu,
      (_, url, site, title, image) => start('card') + '<p>' + escape(site) + ' · <a href="' + escape(url) + '">' + escape(title) + '</a></p>\n<p><img src="' + escape(image) + '" alt="' + escape(title) + '"></p>' + end);
  if (/\{\{[<%]/u.test(body)) invalid();
  return marked.parse(body, { async: false });
}

function convert(nodes, origin) {
  return nodes.map(node => {
    if (node.type === 'text') return escape(node.data);
    if (node.type !== 'tag') invalid();
    const name = node.name, a = node.attribs, style = a.style ?? '';
    const inner = convert(node.children, origin);
    if (name === 'img') {
      if (!/^\/images\/(?:articles|posts)\/[a-z0-9-]+\.(?:jpg|webp)$/u.test(a.src)) invalid();
      return '<img src="' + a.src + '" alt="' + escape(a.alt ?? '') + '">';
    }
    if (name === 'a') {
      if (!/^(?:https:\/\/|\/(?:lexicon|posts)\/)/u.test(a.href)) invalid();
      const url = new URL(a.href, origin);
      if (url.protocol !== 'https:' || url.username || url.password || url.port) invalid();
      return '<a href="' + escape(url.href) + '">' + inner + '</a>';
    }
    if (name === 'section' && a['data-publication-layout'] === 'grouped') {
      // The visible heading is already a separate Markdown heading above it.
      const warm = a['data-tone'] === 'warm' ? ' data-tone="warm"' : '';
      return '<div data-publication-layout="grouped" data-title="' + escape(a['data-title']) + '"' + warm + ' data-heading="none">' + inner + '</div>';
    }
    if (name === 'blockquote' && a.class === 'quote') return block('quote', inner);
    if (name === 'div') {
      const layout = a['data-publication-layout'];
      if (['quote','centered','card','reply','highlight'].includes(layout)) return block(layout, inner);
      if (a.class === 'mycard') return block('card', inner);
      if (['mycard__content','mycard__meta','quote-content'].includes(a.class)) return inner;
      if (a.class === 'heading-subtitle' || a.class === 'md-green-title') return '<h3>' + inner + '</h3>';
      if (style.startsWith('text-align: center')) return block('centered', inner);
      if (/^text-align: (?:left|right)/u.test(style)) return inner;
    }
    if (name === 'span') {
      if (a.class === 'mycard__replyto') return '<p><em>' + inner + '</em></p>';
      if (a.class === 'text-highlight') return '<mark>' + inner + '</mark>';
      if (['dropcap','dropcap-cn'].includes(a.class)) return '<strong>' + inner + '</strong>';
      if (style.includes('color: #b83232')) return '<span data-color="red"' + (style.includes('1.2rem') ? ' data-size="lg"' : '') + '>' + inner + '</span>';
    }
    if (name === 'br' || name === 'hr') return '<' + name + '>';
    if (name === 'ol') return '<ol' + (a.start ? ' start="' + escape(a.start) + '"' : '') + '>' + inner + '</ol>';
    if (name === 'del') return '<s>' + inner + '</s>';
    if (simple.has(name)) return '<' + name + '>' + inner + '</' + name + '>';
    invalid();
  }).join('');
}

export function reviewedLayout(document, post, revision, origin) {
  if (!post?.slug || !reviewed.has(post.slug) || post.revision !== revision || post.slug !== document.metadata.slug) return null;
  const source = document.body.replace(/\r\n/g, '\n');
  if (createHash('sha256').update(source).digest('hex') !== reviewed.get(post.slug)) invalid();
  return convert(parseDocument(expand(source)).children, origin);
}
