import { commentMark, paintCommentMark } from './lexicon-talk.js';

// 词条目录：字母与立场筛选、词语卡片、词条之间的自动互链与返回。
// 行为对齐论坛的词条页；目录数据由页面内嵌的 JSON 提供，词条正文在打开卡片时
// 才从词条自己的页面读取，目录页不随词条数量变成一整本书。
// 词条自动互链在 lexicon-peek.js 里，和单独的词条页、文章共用。
(function () {
  var root = document.querySelector('.lexicon-directory');
  if (!root) return;
  var store = root.querySelector('[data-lexicon-data]');
  var dialog = root.querySelector('.lexicon-dialog');
  if (!store || !dialog || typeof dialog.showModal !== 'function') return;

  var entries;
  try { entries = JSON.parse(store.textContent || '[]'); } catch (e) { return; }
  if (!entries.length) return;

  var byUrl = Object.create(null);
  entries.forEach(function (entry) {
    entry.commentPath = entry.commentPath || entry.url;
    byUrl[entry.url] = entry;
  });
  var titleNode = dialog.querySelector('[data-lexicon-title]');
  var markNode = dialog.querySelector('[data-lexicon-mark]');
  var contentNode = dialog.querySelector('[data-lexicon-content]');
  var aliasNode = dialog.querySelector('[data-lexicon-aliases]');
  var backButton = dialog.querySelector('[data-lexicon-back]');
  var closeButton = dialog.querySelector('[data-lexicon-close]');
  var stack = [];

  var EVENT_MARK = '<span class="lexicon-event" title="事件" aria-label="事件"><svg aria-hidden="true" viewBox="0 0 16 16" focusable="false"><path d="M4 14V3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M4 3h7l-1.6 2.3L11 7.6H4z" fill="currentColor"/></svg></span>';

  // 已经有人讨论过的词条，在立场和事件标记旁边再挂一个带条数的小对话框。
  var counts = Object.create(null);

  function markFor(entry) {
    var html = '';
    if (entry.polarity === 'positive' || entry.polarity === 'negative') {
      var positive = entry.polarity === 'positive';
      var cls = positive ? 'lexicon-mark--positive' : 'lexicon-mark--negative';
      var label = positive ? '女权立场' : '反女权立场';
      html += '<span class="lexicon-mark ' + cls + '" title="' + label + '" aria-label="' + label + '">' + (positive ? '＋' : '－') + '</span>';
    }
    if (entry.event) html += EVENT_MARK;
    html += commentMark(counts[entry.commentPath]);
    return html;
  }

  // Mentions of other entries become links that open their card; the shared
  // script also shows a preview when the pointer rests on one.
  function autoLink(container, selfUrl) {
    if (!window.LexiconPeek) return;
    window.LexiconPeek.load().then(function () {
      if (contentNode === container && titleNode.textContent === byUrl[selfUrl].title) window.LexiconPeek.autoLink(container, selfUrl);
    });
  }

  // The catalog supplies the original discussion path, so moved entries keep
  // one thread. The client is fetched on first open and then just re-pointed.
  var walineHost = dialog.querySelector('[data-lexicon-waline]');
  var waline = null, walineLoading = false, commentPath = '';
  function showComments(entry) {
    if (!walineHost) return;
    commentPath = entry.commentPath;
    if (waline) { try { waline.update({ path: commentPath }); } catch (e) { /* keep the card usable */ } return; }
    if (walineLoading) return;
    walineLoading = true;
    Promise.all([import('/js/comment-avatars.js?v=guest-1'), import(walineHost.getAttribute('data-comment-ui') || '/js/comment-ui.js')]).then(function (helpers) {
      helpers[0].prepareAnonymousIdentity(window.localStorage);
      return import('/vendor/waline.js?v=' + document.body.dataset.walineVersion).then(function (mod) {
      // The same emoji packs as the article pages, from the site configuration.
      var emoji;
      try { emoji = JSON.parse(walineHost.getAttribute('data-emoji') || 'null'); } catch (e) { emoji = null; }

      waline = mod.init({
        el: walineHost,
        serverURL: walineHost.getAttribute('data-server'),
        lang: walineHost.getAttribute('data-lang') || 'zh-CN',
        turnstileKey: walineHost.getAttribute('data-turnstile') || undefined,
        path: commentPath,
        pageview: false,
        reaction: false,
        search: false,
        login: 'disable',
        noRss: true,
        meta: ['nick'],
        requiredMeta: [],
        emoji: Array.isArray(emoji) && emoji.length ? emoji : undefined,
        locale: { placeholder: '添加讨论', submit: '发布' },
      });
      helpers[1].mountCommentControls(walineHost);
      });
    }).catch(function () {
      walineHost.textContent = '评论组件暂时无法加载。';
    }).then(function () { walineLoading = false; });
  }

  // An entry's body lives on its own page. It is fetched once, when its card
  // is first opened, and kept for the rest of the visit.
  var bodies = Object.create(null);
  function loadBody(entry) {
    if (!bodies[entry.url]) {
      bodies[entry.url] = fetch(entry.url, { credentials: 'same-origin' }).then(function (response) {
        if (!response.ok) throw new Error('unavailable');
        return response.text();
      }).then(function (text) {
        var page = new DOMParser().parseFromString(text, 'text/html');
        var body = page.querySelector('.article-content');
        if (!body) throw new Error('unavailable');
        var related = page.querySelector('.publication-term-articles');
        return body.innerHTML + (related ? related.outerHTML : '');
      });
      // A failed read is not remembered, so opening the card again retries.
      bodies[entry.url].catch(function () { delete bodies[entry.url]; });
    }
    return bodies[entry.url];
  }
  function showBody(entry, html) {
    contentNode.removeAttribute('aria-busy');
    contentNode.innerHTML = html;
    contentNode.querySelectorAll('a[href]').forEach(function (link) {
      if (!byUrl[link.getAttribute('href')]) { link.target = '_blank'; link.rel = 'noopener noreferrer nofollow'; }
      else link.setAttribute('data-lexicon-entry', link.getAttribute('href'));
    });
    autoLink(contentNode, entry.url);
  }
  function showBodyFailure(entry) {
    contentNode.removeAttribute('aria-busy');
    contentNode.textContent = '';
    var note = document.createElement('p');
    note.className = 'muted';
    note.textContent = '词条内容暂时没有读取到。';
    var link = document.createElement('a');
    link.href = entry.url;
    link.textContent = '打开词条页面';
    note.appendChild(document.createTextNode(' '));
    note.appendChild(link);
    contentNode.appendChild(note);
  }
  var dialogBody = dialog.querySelector('.lexicon-dialog__body');

  function rememberPosition() {
    var frame = stack[stack.length - 1];
    if (!dialog.open || !frame || contentNode.hasAttribute('aria-busy')) return;
    frame.top = dialog.scrollTop;
    frame.bodyTop = dialogBody.scrollTop;
  }

  // A slow image can increase the available scroll range after the first
  // layout. Retry only for the same visit, until the reader takes control.
  var restoring;
  ['pointerdown', 'touchstart', 'wheel', 'keydown'].forEach(function (name) {
    dialog.addEventListener(name, function () { restoring = null; }, {passive: true});
  });

  function render(entry, frame) {
    restoring = frame;
    var report = dialog.querySelector("[data-feedback-editor]");
    if(report){report.dataset.page=entry.url;report.dispatchEvent(new Event("feedback-page-change"));}
    titleNode.textContent = entry.title;
    var permalink = dialog.querySelector('[data-term-page]');
    if (permalink) permalink.href = entry.url;
    var download = dialog.querySelector('[data-term-download]');
    if (download) download.href = '/downloads/?page=' + encodeURIComponent(entry.url);
    markNode.innerHTML = markFor(entry);
    // The other names this entry is written about under belong beside its
    // name, the same as on the entry's own page.
    if (aliasNode) {
      var aliases = (entry.displayAliases || entry.aliases || []).filter(function (name) { return name && String(name).trim(); });
      aliasNode.textContent = aliases.length ? '又称：' + aliases.join('、') : '';
      aliasNode.hidden = !aliases.length;
    }
    var current = () => dialog.open && stack[stack.length - 1] === frame;
    contentNode.setAttribute('aria-busy', 'true');
    contentNode.innerHTML = '<p class="muted">正在读取词条…</p>';
    // Only the card still on screen is filled in: a slow answer for an entry
    // the reader has already left must not replace the one she is reading.
    loadBody(entry).then(function (html) {
      if (!current()) return;
      showBody(entry, html);
      // Restore after replacing the loading message. A late response for a
      // different card must never move the one currently being read.
      function restorePosition() {
        if (!current() || restoring !== frame) return;
        dialog.scrollTop = frame.top;
        dialogBody.scrollTop = frame.bodyTop;
      }
      restorePosition();
      if (frame.bodyTop || frame.top) {
        requestAnimationFrame(restorePosition);
        contentNode.querySelectorAll('img').forEach(function (image) {
          if (image.complete) return;
          image.addEventListener('load', restorePosition, {once: true});
          image.addEventListener('error', restorePosition, {once: true});
        });
      }
    }, function () { if (current()) showBodyFailure(entry); });
    backButton.hidden = stack.length < 2;
    showComments(entry);
  }

  function open(url, push) {
    var entry = byUrl[url];
    if (!entry) return false;
    if (push !== false) {
      if (!dialog.open) stack = [];
      rememberPosition();
      stack.push({url, top: 0, bodyTop: 0});
    }
    render(entry, stack[stack.length - 1]);
    if (!dialog.open) dialog.showModal();
    titleNode.focus({preventScroll: true});
    dialog.scrollTop = 0;
    dialogBody.scrollTop = 0;
    return true;
  }

  root.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-lexicon-entry]') : null;
    if (!link) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
    if (open(link.getAttribute('data-lexicon-entry'))) event.preventDefault();
  });
  backButton.addEventListener('click', function () {
    if (stack.length < 2) return;
    stack.pop();
    open(stack[stack.length - 1].url, false);
  });
  closeButton.addEventListener('click', function () { dialog.close(); });
  dialog.addEventListener('close', function () {
    if (dialog.open) return;
    restoring = null;
    stack = [];
    backButton.hidden = true;
  });
  dialog.addEventListener('click', function (event) { if (event.target === dialog) dialog.close(); });

  // Filters and paging. The directory is laid out in two columns, so a page
  // holds 30 words; filtering always drops back to the first page.
  var PAGE_SIZE = 30;
  var groups = Array.prototype.slice.call(root.querySelectorAll('.lexicon-group'));
  var empty = root.querySelector('[data-lexicon-empty]');
  var count = root.querySelector('[data-lexicon-count]');
  var pager = root.querySelector('.lexicon-pager');
  var pagerPages = root.querySelector('[data-lexicon-pages]');
  var prevButton = root.querySelector('[data-lexicon-prev]');
  var nextButton = root.querySelector('[data-lexicon-next]');
  var searchForm = root.querySelector('[data-lexicon-search]');
  var searchInput = searchForm && searchForm.querySelector('.search-box__input');
  var searchClear = searchForm && searchForm.querySelector('[data-lexicon-search-clear]');
  var letter = '', polarity = '', query = '', page = 1;
  var indexToggle = root.querySelector('[data-lexicon-index-toggle]');
  var indexPanel = root.querySelector('.lexicon-letters');
  if (indexToggle) indexToggle.addEventListener('click', function () {
    var expanded = indexToggle.getAttribute('aria-expanded') !== 'true';
    indexToggle.setAttribute('aria-expanded', String(expanded));
    indexPanel.classList.toggle('is-expanded', expanded);
    root.querySelector('[data-lexicon-index-label]').textContent = expanded ? '收起 ⌃' : '展开 ⌄';
  });


  // A short preview is enough for hover. Only a search needs full definitions.
  var results = root.querySelector('[data-lexicon-results]');
  var directory = root.querySelector('.lexicon-index');
  var failure = root.querySelector('[data-lexicon-error]');
  var statusHint = count?.textContent;
  var generation = 0;
  var matches = null;
  var search;

  function searchTerms(restorePage) {
    var ticket = ++generation;
    matches = null;
    if (failure) failure.hidden = true;
    if (!restorePage) page = 1;
    if (!query || !results) return apply(true);
    apply(true);
    Promise.all([window.loadLibrarySearch(), window.loadSectionIndex('/search/lexicon.json')])
      .then(function ([tools, rows]) {
        if (generation !== ticket) return;
        search = tools.createSearch(query);
        matches = search.rank(rows.filter(row => row.section === 'lexicon' && byUrl[row.url]));
        apply(true);
        browse?.restore();
      })
      .catch(function () {
        if (generation !== ticket) return;
        // Keep the embedded directory usable when the reader goes offline.
        const words = query.normalize('NFKC').toLowerCase().split(/\s+/);
        matches = entries.filter(entry => {
          const text = [entry.title, ...(entry.aliases || []), entry.text].join(' ').normalize('NFKC').toLowerCase();
          return words.every(word => text.includes(word));
        });
        search = null;
        if (failure) failure.hidden = false;
        apply(true);
        browse?.restore();
      });
  }
  failure?.querySelector('button').addEventListener('click', () => searchTerms(true));

  function showResults() {
    directory.hidden = true;
    results.replaceChildren();
    results.hidden = false;
    if (!matches) {
      count.textContent = '正在检索词条…';
      empty.hidden = true;
      renderPager(1);
      return;
    }
    const subset = matches.filter(row => {
      const entry = byUrl[row.url];
      return (!letter || entry.initial === letter) && (!polarity || entry.polarity === polarity);
    });
    const pages = Math.max(1, Math.ceil(subset.length / PAGE_SIZE));
    page = Math.min(pages, page);
    for (const row of subset.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)) {
      const entry = byUrl[row.url];
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = entry.url;
      link.dataset.lexiconEntry = entry.url;
      link.textContent = entry.title;
      link.insertAdjacentHTML('beforeend', markFor(entry));
      const snippet = document.createElement('p');
      snippet.className = 'archive-card__summary';
      if (search) snippet.innerHTML = search.excerpt(row);
      else snippet.textContent = entry.text;
      item.append(link, snippet);
      results.append(item);
    }
    empty.hidden = subset.length > 0;
    count.textContent = '找到 ' + subset.length + ' 条，共收录 ' + entries.length + ' 条';
    renderPager(pages);
  }

  function pageNumbers(pages) {
    var wanted = [1, pages, page - 1, page, page + 1];
    var kept = [];
    wanted.sort(function (a, b) { return a - b; }).forEach(function (value) {
      if (value >= 1 && value <= pages && kept[kept.length - 1] !== value) kept.push(value);
    });
    var out = [];
    kept.forEach(function (value, index) {
      if (index && value - kept[index - 1] > 1) out.push(null);
      out.push(value);
    });
    return out;
  }

  function renderPager(pages) {
    if (!pager) return;
    pager.hidden = pages < 2;
    if (prevButton) prevButton.disabled = page <= 1;
    if (nextButton) nextButton.disabled = page >= pages;
    if (!pagerPages) return;
    pagerPages.textContent = '';
    pageNumbers(pages).forEach(function (value) {
      if (value === null) {
        var gap = document.createElement('span');
        gap.className = 'lexicon-pager__gap';
        gap.textContent = '…';
        pagerPages.appendChild(gap);
        return;
      }
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = String(value);
      button.setAttribute('data-lexicon-page', String(value));
      button.setAttribute('aria-pressed', String(value === page));
      button.setAttribute('aria-label', '第 ' + value + ' 页');
      pagerPages.appendChild(button);
    });
  }

  // Directory entries stay in place when a dialog opens or the page changes.
  var directoryRows = groups.map(function (group) {
    return {group, rows: Array.from(group.querySelectorAll('li'), function (item) {
      return {item, link:item.querySelector('[data-lexicon-entry]')};
    })};
  });

  function apply(keepPage) {
    if (!keepPage) page = 1;
    if (results) {
      if (query) return showResults();
      results.hidden = true;
      results.replaceChildren();
      directory.hidden = false;
    }
    var matched = [];
    directoryRows.forEach(function ({group, rows}) {
      if (letter && group.getAttribute('data-letter') !== letter) return;
      rows.forEach(function ({item, link}) {
        if (polarity && (!link || link.getAttribute('data-polarity') !== polarity)) return;
        matched.push(item);
      });
    });
    var pages = Math.max(1, Math.ceil(matched.length / PAGE_SIZE));
    if (page > pages) page = pages;
    var start = (page - 1) * PAGE_SIZE;
    var visible = new Set(matched.slice(start, start + PAGE_SIZE));
    directoryRows.forEach(function ({group, rows}) {
      var any = false;
      rows.forEach(function ({item}) {
        var show = visible.has(item);
        if (show) any = true;
        if (item.hidden !== !show) item.hidden = !show;
      });
      if (group.hidden !== !any) group.hidden = !any;
    });
    if (empty) empty.hidden = matched.length !== 0;
    if (count) count.textContent = letter || polarity
      ? '找到 ' + matched.length + ' 条，共收录 ' + entries.length + ' 条' : statusHint;
    renderPager(pages);
  }

  function turnTo(value) {
    page = value;
    apply(true);
    // The letter index is hidden on narrow screens. The count stays visible.
    var summary = root.querySelector('.lexicon-summary') || root;
    var header = document.querySelector('.publication-interior-nav');
    var inset = Math.max(0, header?.getBoundingClientRect().bottom || 0) + 8;
    var delta = summary.getBoundingClientRect().top - inset;
    if (delta < 0) window.scrollBy({top: delta, behavior: 'instant'});
  }

  if (pager) {
    pager.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('button') : null;
      if (!button || button.disabled) return;
      if (button.hasAttribute('data-lexicon-prev')) turnTo(page - 1);
      else if (button.hasAttribute('data-lexicon-next')) turnTo(page + 1);
      else if (button.hasAttribute('data-lexicon-page')) turnTo(Number(button.getAttribute('data-lexicon-page')));
    });
  }

  if (searchForm) {
    searchForm.addEventListener('submit', function (event) {
      event.preventDefault();
      if (query && failure && !failure.hidden) searchTerms(true);
    });
  }
  if (searchInput) {
    function updateQuery(event) {
      if (searchClear) searchClear.hidden = !searchInput.value;
      if (event.isComposing) return;
      var next = searchInput.value.trim().toLowerCase();
      if (next === query) return;
      query = next;
      searchTerms(false);
    }
    searchInput.addEventListener('input', updateQuery);
    searchInput.addEventListener('compositionend', updateQuery);
    searchInput.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && searchInput.value) { event.stopPropagation(); searchInput.value = ''; searchInput.dispatchEvent(new Event('input')); }
    });
  }
  if (searchClear) {
    searchClear.addEventListener('click', function () {
      searchInput.value = '';
      searchInput.dispatchEvent(new Event('input'));
      searchInput.focus();
    });
  }

  var browse = window.libraryBrowse;
  var previous = browse?.saved.lexicon;
  browse?.register('lexicon', function () {
    rememberPosition();
    return { letter, polarity, query: searchInput?.value, page,
      expanded: indexPanel?.classList.contains('is-expanded'), stack: dialog.open ? stack : [] };
  });

  function bind(selector, attribute, set, initial) {
    var buttons = Array.prototype.slice.call(root.querySelectorAll(selector + ' button[' + attribute + ']'));
    if (initial && buttons.some(button => button.getAttribute(attribute) === initial)) set(initial);
    function paint() {
      buttons.forEach(button => button.setAttribute('aria-pressed', String(button.getAttribute(attribute) === set.current)));
    }
    paint();
    buttons.forEach(function (button) {
      button.addEventListener('click', function () {
        var value = button.getAttribute(attribute);
        set(set.current === value ? '' : value);
        paint();
        apply();
      });
    });
  }
  var setLetter = function (value) {
    letter = value; setLetter.current = value;
    var label = root.querySelector('[data-lexicon-index-selection]');
    if (label) label.textContent = value || '全部';
  };
  var setPolarity = function (value) { polarity = value; setPolarity.current = value; };
  setLetter.current = ''; setPolarity.current = '';
  bind('.lexicon-letters', 'data-letter', setLetter, previous?.letter);
  bind('.lexicon-polarity', 'data-polarity', setPolarity, previous?.polarity);
  if (previous?.expanded && indexToggle?.getAttribute('aria-expanded') === 'false') indexToggle.click();
  if (previous?.query && searchInput) {
    searchInput.value = previous.query;
    query = searchInput.value.trim().toLowerCase();
    if (searchClear) searchClear.hidden = false;
  }
  page = previous?.page || 1;
  searchTerms(true);
  // Restore only local entries still present in this edition of the catalog.
  if (Array.isArray(previous?.stack) && previous.stack.length && previous.stack.every(frame =>
    typeof frame?.url === 'string' && byUrl[frame.url] &&
    Number.isFinite(frame.top) && frame.top >= 0 && Number.isFinite(frame.bodyTop) && frame.bodyTop >= 0)) {
    stack = previous.stack.map(({url, top, bodyTop}) => ({url, top, bodyTop}));
    open(stack[stack.length - 1].url, false);
  }

  // Comment counts come from the same Waline service the cards talk to, in one
  // request per batch of paths. The directory stays usable if it is offline.
  function paintCounts() {
    Array.prototype.slice.call(root.querySelectorAll('.lexicon-list a[data-lexicon-entry]')).forEach(function (link) {
      var entry = byUrl[link.getAttribute('data-lexicon-entry')];
      var total = entry && counts[entry.commentPath];
      paintCommentMark(link, total);
    });
  }

  function loadCounts() {
    var server = walineHost && (walineHost.getAttribute('data-server') || '').replace(/\/+$/, '');
    if (!server) return;
    var paths = entries.map(function (entry) { return entry.commentPath; });
    var batches = [];
    for (var i = 0; i < paths.length; i += 40) batches.push(paths.slice(i, i + 40));
    Promise.all(batches.map(function (batch) {
      var query = batch.map(function (path) { return 'url=' + encodeURIComponent(path); }).join('&');
      return fetch(server + '/api/comment?type=count&' + query)
        .then(function (response) { return response.ok ? response.json() : null; })
        .then(function (payload) {
          // One path answers with a bare number, several with a list.
          var data = payload && payload.data !== undefined ? payload.data : payload;
          var list = Array.isArray(data) ? data : [data];
          batch.forEach(function (path, index) {
            var total = Number(list[index]);
            if (total > 0) counts[path] = total;
          });
        })
        .catch(function () { /* 评论服务不可用时就不显示条数 */ });
    })).then(paintCounts);
  }
  loadCounts();
})();
