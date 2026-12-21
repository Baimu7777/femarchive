import { createHash } from 'node:crypto';
import { parseDocument } from 'htmlparser2';
import { marked } from 'marked';
import { fail } from './errors.mjs';

// These hand-set articles predate the editor. Only the reviewed bodies may use
// this reader, even if an administrator refreshes the Git registry later.
// New articles and edited layouts must pass the ordinary strict converter.
const reviewed = new Map([
  ['261002', '4411d73cda6fd62f49bced66e6732fbbfda8ab437909197d31d536d42b9c85c5'],
  ['261003', 'dde9caa79350f8963785a397a8ea957eede6fb14b42ca04f1f2156b715333dc2'],
  ['261007', 'ec49cae8f311079a739f96d02be95c4c51235aca59291e5e623489aa9135a879'],
  ['261009', 'e626c7ad44a8f9e0159b489dc7feeff8b38ffce58a72e72c227d3bf8953ed98e'],
  ['261011', 'cf44fc4565785cef212331c03f73958ee7fce9bfe01f41b95bd7b32f63033194'],
  ['261012', '9b55f636e16241c296adb0cfe78c871a9ae284de2bc6ab5bff2ea8e1ec1c81ba'],
  ['261023', '71aed897d4c56ce40b5f9b047e62410a8071fec452251a3a3e1f9219d65e4f5d'],
  ['261024', '4424056aeffb429edfb1aa11940d8bb0dcc599935f5a3cc4562b5e9a0b281221'],
  ['261025', '35eb9d1fd263395600a4ab6669d46118612368cae2642c2372c8b862fd7e625f'],
  ['261026', '3493bbd9f87f31020721921c19dd404ee9499954dc4ccea37734e2b75c6dce26'],
  ['261027', 'e5b2b828f3d1b5b23bcd1274cc237902f2ac71a819fa05e4f546aaeb524addb4'],
  ['261029', '1465c13e352a5e6ec53f952f8b16d3029c2e5d47e906ad1178a1ac0c2e3741ff'],
  ['261030', '73f5d1cafe23e75445cd917b0ffdc727bfdd472053fabc46f59d0899aa340c7f'],
  ['261031', '7f245c5f09d6d04924938fed7aac686197d432b834d9081ef7656f9e60f9d084'],
  ['261033', 'eb6f04b8723f51b3f6b187925f4ed63a8a2e7e91837dd4b277d10efa6e33d9ea'],
  ['261035', '5d7f076655544fb5217b08ba7da2e489e6106e62a58c7b908ae8e2c3993dd0b5'],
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
