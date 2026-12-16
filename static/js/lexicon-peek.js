// 为正文中的词条建立站内链接。
(function () {
  var script = document.currentScript;
  var indexUrl = (script && script.getAttribute('data-lexicon-index')) || '/lexicon/index.json';
  var entries = null, names = [], loading = null;

  function use(list) {
    entries = Array.isArray(list) ? list : [];
    names = [];
    entries.forEach(function (entry) {
      // Every name an entry answers to, its aliases included, longest first so
      // a name containing another is linked as a whole.
      [entry.title].concat(entry.aliases || []).forEach(function (name) {
        if (name && String(name).trim()) names.push({ name: String(name), entry: entry });
      });
    });
    names.sort(function (a, b) { return b.name.length - a.name.length; });
    return entries;
  }

  function load() {
    if (entries) return Promise.resolve(entries);
    var inline = document.querySelector('[data-lexicon-data]');
    if (inline) {
      try { return Promise.resolve(use(JSON.parse(inline.textContent || '[]'))); } catch (e) { return Promise.resolve(use([])); }
    }
    if (!loading) {
      loading = fetch(indexUrl, { credentials: 'same-origin' })
        .then(function (response) { return response.ok ? response.json() : []; })
        .catch(function () { return []; })
        .then(use);
    }
    return loading;
  }

  // Turn mentions of entries into links. Only text nodes are touched, never
  // inside an existing link, code or a heading, and never the entry itself.
  function autoLink(container, selfUrl) {
    if (!container || !names.length) return;
    var skip = { A: 1, H1: 1, H2: 1, H3: 1, H4: 1, CODE: 1, PRE: 1, SCRIPT: 1, STYLE: 1, BUTTON: 1 };
    var walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null);
    var targets = [], node;
    while ((node = walker.nextNode())) {
      var parent = node.parentNode, blocked = false;
      while (parent && parent !== container) { if (skip[parent.nodeName]) { blocked = true; break; } parent = parent.parentNode; }
      if (!blocked && node.nodeValue && node.nodeValue.trim()) targets.push(node);
    }
    targets.forEach(function (text) {
      var value = text.nodeValue, pieces = [], index = 0;
      while (index < value.length) {
        var hit = null, at = -1, entry = null;
        for (var i = 0; i < names.length; i++) {
          if (names[i].entry.url === selfUrl) continue;
          var found = value.indexOf(names[i].name, index);
          if (found !== -1 && (at === -1 || found < at)) { at = found; hit = names[i].name; entry = names[i].entry; }
        }
        if (hit === null) break;
        // Latin names may adjoin Chinese prose, but not another Latin word or number.
        if ((/^[a-z0-9_]/i.test(hit) && /[a-z0-9_]$/i.test(value.slice(0, at))) ||
          (/[a-z0-9_]$/i.test(hit) && /^[a-z0-9_]/i.test(value.slice(at + hit.length)))) {
          if (at > index) pieces.push(document.createTextNode(value.slice(index, at)));
          pieces.push(document.createTextNode(hit));
          index = at + hit.length;
          continue;
        }
        if (at > index) pieces.push(document.createTextNode(value.slice(index, at)));
        var link = document.createElement('a');
        link.href = entry.url;
        link.className = 'lexicon-reference';
        link.setAttribute('data-lexicon-entry', entry.url);
        link.textContent = hit;
        pieces.push(link);
        index = at + hit.length;
      }
      if (!pieces.some(function (piece) { return piece.nodeType === 1; })) return;
      if (index < value.length) pieces.push(document.createTextNode(value.slice(index)));
      var fragment = document.createDocumentFragment();
      pieces.forEach(function (piece) { fragment.appendChild(piece); });
      text.parentNode.replaceChild(fragment, text);
    });
  }

  // Article bodies link the entries they mention; an entry page links the
  // other entries it mentions, never itself.
  var own = document.querySelector('[data-lexicon-self]');
  if (own) load().then(function () { autoLink(own, own.getAttribute('data-lexicon-self')); });

  // Arriving at an entry from somewhere else on the site, offer the way back.
  var ret = document.querySelector('[data-lexicon-return]');
  if (ret) {
    var from = null;
    try { from = document.referrer ? new URL(document.referrer) : null; } catch (e) { from = null; }
    if (from && from.origin === window.location.origin && from.pathname !== window.location.pathname) {
      ret.hidden = false;
      ret.querySelector('button').addEventListener('click', function () { window.history.back(); });
    }
  }

  window.LexiconPeek = { load: load, autoLink: autoLink };
})();
