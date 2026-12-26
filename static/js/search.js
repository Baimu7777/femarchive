(() => {
  const page = document.querySelector('[data-search-page]');
  if (!page) return;

  const form = document.getElementById('searchForm');
  const input = document.getElementById('searchQuery');
  const meta = document.getElementById('searchMeta');
  const results = document.getElementById('searchResults');
  const empty = document.getElementById('searchEmpty');
  const more = document.getElementById('searchMore');
  const retry = document.getElementById('searchRetry');
  const scopeSections = new Set(['posts','lexicon','news','figures']);
  let found = [];
  let shown = 0;
  const browse = window.libraryBrowse;
  let pendingRestore = browse?.saved.search;
  browse?.register('search', () => pendingRestore ?? {shown});
  let searchVersion = 0;
  const scopeButtons = Array.from(document.querySelectorAll('[data-search-scope]'));
  const indexUrl = page.dataset.indexUrl || '/index.json';

  const params = new URLSearchParams(window.location.search);
  const scopes = scopeButtons.map((button) => button.dataset.searchScope);
  let currentScope = scopes.includes(params.get('scope')) ? params.get('scope') : 'all';
  // The index is read once per visit, not again for every search.
  let indexPromise = null;
  const loadIndex = () => {
    indexPromise ||= fetch(indexUrl, { signal: AbortSignal.timeout(15000) }).then(async (response) => {
      if (!response.ok) throw new Error(`Search index request failed: ${response.status}`);
      const data = await response.json();
      if (!Array.isArray(data)) throw new Error('Invalid search index');
      return data;
    });
    indexPromise.catch(() => { indexPromise = null; });
    return indexPromise;
  };
  input.value = params.get('q') || '';

  const escapeHtml = (text = '') =>
    String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const renderCommentCount = (path) => `
    <span class="card-comment-count" aria-label="评论数">
      <svg class="card-comment-count__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M5 6.75A2.75 2.75 0 0 1 7.75 4h8.5A2.75 2.75 0 0 1 19 6.75v5.5A2.75 2.75 0 0 1 16.25 15H11.7l-3.78 3.2c-.72.61-1.82.1-1.82-.85V15.9A2.75 2.75 0 0 1 5 13.25z" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85"></path>
      </svg>
      <span class="waline-comment-count" data-path="${escapeHtml(path)}">0</span>
    </span>`;

  const renderPageviewCount = (path) => `
    <span class="card-pageview-count" aria-label="浏览量">
      <svg class="card-pageview-count__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M2.75 12s3.5-6 9.25-6 9.25 6 9.25 6-3.5 6-9.25 6-9.25-6-9.25-6Z" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85"></path>
        <circle cx="12" cy="12" r="2.65" fill="none" stroke="currentColor" stroke-width="1.85"></circle>
      </svg>
      <span class="waline-pageview-count" data-path="${escapeHtml(path)}">0</span>
    </span>`;

  const categoriesFor = item => item.readingCategories || item.categories || [];
  const buildChipRow = (item) => {
    const categoryChips = categoriesFor(item)
      .slice(0, 2)
      .map((tag) => `<span class="chip chip--category">${escapeHtml(tag)}</span>`);

    if (item.type) {
      categoryChips.push(`<span class="chip chip--category">${escapeHtml(item.type)}</span>`);
    }

    if (!categoryChips.length) return '';
    return `<div class="archive-chip-row">${categoryChips.join('')}</div>`;
  };

  const buildTagRow = (item) => {
    const tags = (item.tags || [])
      .slice(0, 3)
      .map((tag) => `<span class="chip chip--tag">#${escapeHtml(tag)}</span>`)
      .join('');

    return `<div class="archive-chip-row archive-chip-row--bottom">${tags}</div>`;
  };

  const renderCard = (item) => {
    const discussed = scopeSections.has(item.section);
    const threadPath = item.commentPath || item.url;
    const author = item.author || item.type || '';

    return `
      <article class="archive-card archive-card--search">
        <div class="archive-card__inner">
          <div class="archive-card__head">
            ${buildChipRow(item)}
            <div class="archive-card__meta">
              <span>${escapeHtml(item.date || '')}</span>
              <span>${escapeHtml(author)}</span>
            </div>
          </div>
          <h3 class="archive-card__title"><a class="archive-card__read" href="${escapeHtml(item.url)}" aria-label="阅读：${escapeHtml(item.title)}">${escapeHtml(item.title)}</a></h3>
          <p class="archive-card__summary">${search.excerpt(item)}</p>
          <div class="archive-card__foot">
            <div class="archive-card__foot-left">
              ${buildTagRow(item)}
            </div>
            <div class="archive-card__foot-right">
              ${discussed ? renderCommentCount(threadPath) + (page.dataset.pageviews === 'true' ? renderPageviewCount(threadPath) : '') : ''}
              <span class="archive-card__more">阅读全文 →</span>
            </div>
          </div>
        </div>
      </article>
    `;
  };

  const setScopeUI = () => {
    scopeButtons.forEach((button) => {
      const active = button.dataset.searchScope === currentScope;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  };

  const appendCards = (limit = 20) => {
    const next = found.slice(shown, shown + limit);
    results.insertAdjacentHTML('beforeend', next.map(renderCard).join(''));
    shown += next.length;
    more.hidden = shown >= found.length;
    window.refreshWalineCommentCounts?.(results);
    if (page.dataset.pageviews === 'true') window.refreshWalinePageviewCounts?.(results);
  };
  let search;

  const runSearch = async () => {
    const version = ++searchVersion;
    const keyword = input.value.trim();
    const scope = currentScope;
    const next = new URLSearchParams();
    if (keyword) next.set('q', keyword);
    if (scope !== 'all') next.set('scope', scope);
    window.history.replaceState(window.history.state, '', window.location.pathname + (next.size ? '?' + next : ''));

    retry.hidden = true;
    results.replaceChildren();
    empty.hidden = true;
    more.hidden = true;
    if (!keyword) {
      meta.textContent = '输入关键词后开始检索。';
      return;
    }

    shown = 0;
    meta.textContent = '正在搜索…';
    let data, tools;
    try {
      [data, tools] = await Promise.all([
        window.loadSectionIndex
          ? window.loadSectionIndex(scopeSections.has(scope) ? '/search/' + scope + '.json' : '', indexUrl)
          : loadIndex(),
        window.loadLibrarySearch(),
      ]);
    } catch (error) {
      if (version !== searchVersion) return;
      meta.textContent = error.name === 'SearchToolsError'
        ? '暂时无法加载搜索功能。' : '暂时无法读取搜索数据。';
      retry.hidden = false;
      return;
    }
    if (version !== searchVersion) return;

    const matchesScope = item => scope === 'all' || (scope === 'other' ? !scopeSections.has(item.section) : item.section === scope);
    search = tools.createSearch(keyword);
    found = search.rank(data.filter(matchesScope));
    empty.hidden = found.length > 0;
    meta.textContent = '找到 ' + found.length + ' 条结果。';
    if (found.length) appendCards(Math.max(20, pendingRestore?.shown || 0));
    if (pendingRestore) {
      pendingRestore = null;
      browse?.restore();
    }
  };
  more.addEventListener('click', () => appendCards());
  retry.addEventListener('click', () => {
    if (input.value.trim() !== new URLSearchParams(location.search).get('q')) pendingRestore = null;
    if (pendingRestore) browse?.resumeRestore();
    runSearch();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    pendingRestore = null;
    runSearch();
  });

  scopeButtons.forEach((button) => {
    button.addEventListener('click', () => {
      pendingRestore = null;
      currentScope = button.dataset.searchScope;
      setScopeUI();
      runSearch();
    });
  });

  setScopeUI();
  runSearch();
})();
