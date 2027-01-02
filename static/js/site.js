(() => {
  if (!document.documentElement.classList.contains('reading-edition')) return;

  const filters = document.querySelector('[data-home-posts] .publication-post-filters');
  if (!filters) return;

  const buttons = filters.querySelectorAll('button');
  const more = filters.closest('.publication-catalog')?.querySelector('.publication-catalog-more');
  if (!more) return;

  const archiveURL = more.href;
  const browse = document.defaultView?.libraryBrowse;
  let category = '';
  browse?.register('homeCategory', () => category);
  const select = selected => {
    category = selected.value;
    const destination = new URL(archiveURL);
    if (category) destination.searchParams.set('category', category);
    more.href = destination.href;
    more.setAttribute('aria-label', '查看更多' + category + '文章');

    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button === selected));
    }
    document.defaultView?.showHomeCategory?.(category);
  };
  const previous = Array.from(buttons).find(button => button.value === browse?.saved.homeCategory);
  if (previous) select(previous);
  filters.addEventListener('click', event => {
    const selected = event.target.closest('button');
    if (selected) select(selected);
  });
})();

(() => {
  // A failed import stays cached for its URL in this document. Only a
  // failed load needs a new URL. Share successful and in-flight loads.
  let searchTools;
  let searchAttempts = 0;
  const loadLibrarySearch = () => {
    if (!searchTools) {
      const suffix = searchAttempts ? '&retry=' + searchAttempts : '';
      searchTools = import('/js/search-tools.js?v=5' + suffix).catch(cause => {
        searchTools = null;
        searchAttempts++;
        const error = new Error('Search tools unavailable', { cause });
        error.name = 'SearchToolsError';
        throw error;
      });
    }
    return searchTools;
  };
  const indexes = new Map();
  const getIndex = (url, timeout = 15000) => {
    if (!indexes.has(url)) {
      const request = fetch(url, { signal: AbortSignal.timeout(timeout) }).then(async (response) => {
        if (!response.ok) {
          throw new Error(`Archive index request failed: ${response.status}`);
        }
        const data = await response.json();
        if (!Array.isArray(data)) throw new Error('Invalid archive index');
        return data;
      }).catch(error => {
        indexes.delete(url);
        throw error;
      });
      indexes.set(url, request);
    }
    return indexes.get(url);
  };

  // Use the global data if already fetched, or if a split file is missing.
  const loadSectionIndex = (sectionURL, fallback = '/index.json') => {
    if (!sectionURL || indexes.has(fallback)) return getIndex(fallback);
    return getIndex(sectionURL).catch(() => getIndex(fallback));
  };
  if (document.defaultView) {
    document.defaultView.loadLibrarySearch = loadLibrarySearch;
    document.defaultView.loadSectionIndex = loadSectionIndex;
  }

  const isHomePage =
    document.documentElement.classList.contains('body-home') ||
    document.body?.classList.contains('body-home');

  const browse = document.defaultView?.libraryBrowse;
  if (isHomePage && browse) {
    // An intro scrolled just beyond the viewport can still occupy one screen.
    // Recreate that layout on return, even if the session flag has changed.
    browse.register('homeIntro', () => !document.documentElement.classList.contains('skip-home-intro')
      && !document.body.classList.contains('home-hero-dismissed'));
    if (browse.saved.url) document.documentElement.classList.toggle('skip-home-intro', !browse.saved.homeIntro);
  }
  if (isHomePage && !browse?.saved.url && !document.documentElement.classList.contains('skip-home-intro')) {
    try {
      if ('scrollRestoration' in history) {
        history.scrollRestoration = 'manual';
      }
    } catch (error) {
      // ignore
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const walineServerURL = document.body?.dataset.walineServerUrl || '';

    const loadedCommentCounts = new WeakMap();
    const replyBadgeTargets = new WeakMap();
    const readCountTarget = document.querySelector('[data-comment-read-count]');
    const commentThread = readCountTarget && document.querySelector('#waline');
    const visibleReplies = new Set();
    const commentReadPrefix = 'femarchive:comment-read:' + walineServerURL + ':';
    const firstVisitKey = commentReadPrefix + 'first-activity-visit';
    const commentReadKey = (target) => commentReadPrefix + target.dataset.path;
    const commentTimeKey = (target) => commentReadKey(target) + ':time';
    const commentCountKey = (target) => commentReadKey(target) + ':count';
    const hasCommentActivity = (target) => /^\/(posts|lexicon|news|figures)\//.test(target.dataset.path);
    const readStoredNumber = (key) => {
      try {
        const value = localStorage.getItem(key);
        return value !== null && /^\d+$/.test(value) ? Number(value) : null;
      } catch {
        return null;
      }
    };
    const storeNumber = (key, value) => {
      try {
        if (readStoredNumber(key) !== value) localStorage.setItem(key, String(value));
      } catch {}
    };
    const postPrefix = 'femarchive:post-read:';
    const syncPostUpdates = () => {
      if (document.visibilityState !== 'visible') return;
      const { postPath, postVersion } = document.body.dataset;
      if (postPath && Number(postVersion) > (readStoredNumber(postPrefix + postPath) ?? 0)) {
        storeNumber(postPrefix + postPath, Number(postVersion));
      }
      const now = Math.floor(Date.now() / 1000);
      const newPostLifetime = 7 * 24 * 60 * 60;
      document.querySelectorAll('[data-new-post-path]').forEach(label => {
        const published = Number(label.dataset.publishedAt);
        label.hidden = published > now || now - published >= newPostLifetime ||
          (readStoredNumber(postPrefix + label.dataset.newPostPath) ?? 0) >= published;
      });
      document.querySelectorAll('[data-update-path]').forEach(label => {
        label.hidden = readStoredNumber(postPrefix + label.dataset.updatePath) >= Number(label.dataset.updateVersion);
      });
    };
    syncPostUpdates();
    window.addEventListener('pageshow', syncPostUpdates);
    document.addEventListener('visibilitychange', syncPostUpdates);
    window.addEventListener('storage', event => {
      if (!event.key || event.key.startsWith(postPrefix)) syncPostUpdates();
    });
    // Search and pagination may replace the original cards.
    new MutationObserver(records => {
      if (records.some(record => Array.from(record.addedNodes).some(node =>
        node.nodeType === 1 && (node.matches('[data-update-path], [data-new-post-path]') || node.querySelector('[data-update-path], [data-new-post-path]'))
      ))) syncPostUpdates();
    }).observe(document.body, {childList:true, subtree:true});

    let firstVisit = readStoredNumber(firstVisitKey);
    let commentTimes = {};
    let unreadReplyLabel;
    let activityRequest;
    let activityLoadedAt = 0;

    const latestCommentTime = (target) => {
      const path = target.dataset.path;
      const normalized = path.replace(/\/+$/, '') + '/';
      try {
        return commentTimes[decodeURI(normalized)] ?? 0;
      } catch {
        return 0;
      }
    };
    const recordVisibleComments = () => {
      if (!visibleReplies.size || document.visibilityState !== 'visible') return;
      if (hasCommentActivity(readCountTarget)) {
        const key = commentTimeKey(readCountTarget);
        const previous = readStoredNumber(key) ?? 0;
        let latest = previous;
        for (const reply of visibleReplies) {
          const time = Number(reply.dataset.commentTime);
          if (Number.isSafeInteger(time) && time > latest && time <= Date.now()) latest = time;
        }
        if (latest > previous) storeNumber(key, latest);
      } else {
        const count = loadedCommentCounts.get(readCountTarget)?.count;
        if (count != null) storeNumber(commentCountKey(readCountTarget), count);
      }
    };
    const syncBadges = () => {
      for (const target of document.querySelectorAll('.waline-comment-count')) {
        loadedCommentCounts.get(target)?.updateBadge();
      }
    };
    const getCommentActivity = () => {
      if (activityRequest) return activityRequest;
      if (Date.now() - activityLoadedAt < 30000) return Promise.resolve(commentTimes);

      activityRequest = fetch('/api/article-activity', { signal: AbortSignal.timeout(10000) })
        .then(response => {
          if (!response.ok) throw Object.assign(new Error('Article activity unavailable'), {status: response.status});
          return response.json();
        })
        .then(times => {
          if (!times || typeof times !== 'object' || Array.isArray(times)) throw new Error('Invalid article activity');
          commentTimes = times;
          activityLoadedAt = Date.now();
          syncBadges();
          return times;
        })
        .finally(() => { activityRequest = null; });
      return activityRequest;
    };
    window.readLibraryActivity = getCommentActivity;
    const refreshCommentActivity = () => { getCommentActivity().catch(() => {}); };
    if (document.documentElement.classList.contains('reading-edition')) {
      const pools = Array.from(document.querySelectorAll('[data-publication-activity]'), list => {
        const deferred = list.querySelector('template[data-more-articles]');
        deferred?.remove();
        const cards = [...list.children, ...(deferred?.content.children || [])].map(element => ({
          element, updatedAt: Number(element.dataset.updatedAt), commentPath: element.dataset.commentPath,
          categories: JSON.parse(element.dataset.groups || '[]'),
        }));
        return {list, cards, ordered: cards, limit: Number(list.dataset.publicationActivity)};
      });
      if (pools.length) {
        const activity = getCommentActivity().catch(() => null);
        import('/js/article-activity.js?v=2').then(({visibleCards, rankArticleCards}) => {
          const posts = pools.find(p => p.list.hasAttribute('data-post-pool'));
          const filters = document.querySelector('.publication-post-filters');
          let category = filters?.querySelector('[aria-pressed="true"]')?.value || '';
          function mount(pool) {
            const {list, ordered, limit} = pool;
            const shown = visibleCards(ordered, pool === posts ? category : '', limit);
            if (pool === posts) list.parentElement.querySelector('[data-no-posts]').hidden = shown.length > 0;
            if (shown.length === list.children.length && shown.every((c,i) => c.element === list.children[i])) return;
            // Reuse the live elements, including the native term badges and their observers.
            const nodes = shown.map(({element}) => { element.hidden = false; return element; });
            list.replaceChildren(...nodes);
          }
          if (filters && posts) {
            window.showHomeCategory = value => {
              category = value;
              mount(posts);
              refreshWalineCommentCounts(posts.list);
            };
            filters.hidden = false;
          }
          pools.forEach(mount);
          refreshWalineCommentCounts();
          browse?.restore();
          activity.then(times => {
            if (!times) return;
            for (const pool of pools) {
              pool.ordered = rankArticleCards(pool.cards, times);
              // Do not move a link under the reader's finger or keyboard focus.
              if (!pool.list.contains(document.activeElement) && !pool.list.matches(':active')) mount(pool);
            }
            refreshWalineCommentCounts();
            browse?.restore();
          });
          window.matchMedia('(min-width: 681px)').addEventListener('change', () => refreshWalineCommentCounts());
        }).catch(() => { /* The pre-rendered first page remains available. */ });
      }
    }

    const watchCommentCount = (target) => {
      if (loadedCommentCounts.has(target)) return;
      const container = target.closest('.card-comment-count');
      // A list restored after a search already carries the badge element.
      const sibling = container?.nextElementSibling;
      const existingBadge = sibling?.classList.contains('comment-unread-badge') ? sibling : null;
      const badge = existingBadge || (container ? document.createElement('button') : null);
      if (badge && !existingBadge) {
        badge.className = 'comment-unread-badge';
        badge.type = 'button';
        badge.hidden = true;
        container.after(badge);
      }

      if (badge) replyBadgeTargets.set(badge, target);

      const state = {
        count: null,
        updateBadge() {
          if (!badge || !unreadReplyLabel) return;
          const key = commentCountKey(target);
          const legacyCount = readStoredNumber(commentReadKey(target));
          const previous = readStoredNumber(key) ?? legacyCount;
          const label = unreadReplyLabel(state.count, previous, latestCommentTime(target),
            readStoredNumber(commentTimeKey(target)), firstVisit, legacyCount !== null);
          if (previous === null && state.count !== null && !label) storeNumber(key, state.count);
          badge.hidden = !label;
          badge.title = label || '';
          if (badge.textContent !== label) badge.textContent = label;
        },
      };
      loadedCommentCounts.set(target, state);
      state.updateBadge();

      new MutationObserver(() => {
        const value = target.textContent.trim();
        if (!/^\d+$/.test(value)) return;
        state.count = Number(value);
        if (target === readCountTarget) recordVisibleComments();
        state.updateBadge();
      }).observe(target, { childList: true, characterData: true, subtree: true });
    };

    if (commentThread && 'IntersectionObserver' in window) {
      const observedReplies = new Set();
      const requestedReply = Number(window.location.search && new URL(window.location.href).searchParams.get('reply'));
      let replyLocated = false;
      const observer = new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
          if (isIntersecting && observedReplies.has(target)) visibleReplies.add(target);
          else visibleReplies.delete(target);
        }
        recordVisibleComments();
      });
      const watchReplies = () => {
        for (const reply of observedReplies) {
          if (!commentThread.contains(reply) || !reply.dataset.commentTime) {
            observer.unobserve(reply);
            observedReplies.delete(reply);
            visibleReplies.delete(reply);
          }
        }
        for (const reply of commentThread.querySelectorAll('.wl-time[data-comment-time]')) {
          if (!replyLocated && requestedReply > 0 && Number(reply.dataset.commentTime) === requestedReply) {
            replyLocated = true;
            reply.scrollIntoView({ block: 'center' });
          }
          if (observedReplies.has(reply)) continue;
          observedReplies.add(reply);
          observer.observe(reply);
        }
      };
      new MutationObserver(watchReplies).observe(commentThread, {
        childList: true, subtree: true, attributeFilter: ['data-comment-time'],
      });
      watchReplies();
    }

    document.addEventListener('click', (event) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const badge = event.target.closest('.comment-unread-badge:not([hidden])');
      if (!badge) return;
      const target = replyBadgeTargets.get(badge);
      const card = badge.closest('.archive-card__inner');
      const href = card?.href || card?.querySelector('.archive-card__read')?.href || target?.dataset.articleUrl;
      if (!href) return;

      event.preventDefault();
      const destination = new URL(href, window.location.href);
      const latestReply = target && latestCommentTime(target);
      if (Number.isSafeInteger(latestReply) && latestReply > 0) {
        destination.searchParams.set('reply', String(latestReply));
      }
      destination.hash = 'comments';
      window.location.assign(destination);
    });

    // Several callers ask for a refresh in the same moment (page load, the
    // list filter, a search result). They share one request to the comment
    // service instead of each starting one and cancelling the one before.
    let commentCountQueued = false;
    const refreshWalineCommentCounts = (root = document) => {
      if (!walineServerURL) return;

      const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
      const targets = Array.from(scope.querySelectorAll('.waline-comment-count')).filter(item =>
        item.dataset.path && (!isHomePage || item.closest('[data-comment-path]')?.getClientRects().length));
      if (!targets.length) return;
      targets.forEach(watchCommentCount);
      if (targets.some(target => target.closest('.card-comment-count') && hasCommentActivity(target))) {
        refreshCommentActivity();
      }

      if (commentCountQueued) return;
      commentCountQueued = true;
      setTimeout(() => {
        commentCountQueued = false;
        loadWalineCommentCounts();
      }, 0);
    };

    const loadWalineCommentCounts = async () => {
      const selector = '.waline-comment-count';

      try {
        const { commentCount } = await import('/js/waline-counts.js?v=2');

        await commentCount({serverURL: walineServerURL, selector});
      } catch (error) {
        console.error('Waline comment count failed to initialize:', error);
      }
    };

    const refreshWalinePageviewCounts = async (root = document) => {
      if (!walineServerURL) return;

      const selector = '.waline-pageview-count';
      const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
      const targets = Array.from(scope.querySelectorAll(selector)).filter((item) => item.dataset.path);
      if (!targets.length) return;

      try {
        const { pageviewCount } = await import('/js/waline-counts.js?v=2');

        await pageviewCount({serverURL: walineServerURL, selector});
      } catch (error) {
        console.error('Waline pageview count failed to initialize:', error);
      }
    };

    window.refreshWalineCommentCounts = refreshWalineCommentCounts;
    window.refreshWalinePageviewCounts = refreshWalinePageviewCounts;
    refreshWalineCommentCounts();
    if (walineServerURL) {
      firstVisit ??= Date.now();
      storeNumber(firstVisitKey, firstVisit);
      import('/js/comment-unread.js').then(module => {
        unreadReplyLabel = module.unreadReplyLabel;
        syncBadges();
      }).catch(() => {});
    }
    const hasArticleCards = () => Array.from(document.querySelectorAll('.waline-comment-count'))
      .some(target => target.closest('.card-comment-count') && hasCommentActivity(target));
    const resyncComments = () => {
      syncBadges();
      recordVisibleComments();
      if (hasArticleCards()) refreshCommentActivity();
    };
    window.addEventListener('pageshow', (event) => {
      resyncComments();
      if (event.persisted) refreshWalineCommentCounts();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') resyncComments();
    });
    window.addEventListener('storage', (event) => {
      if (!event.key || event.key.startsWith(commentReadPrefix)) syncBadges();
    });
    refreshWalinePageviewCounts();


    const autoWrapBrIndent = () => {
      const paragraphs = document.querySelectorAll('.article-content p');

      paragraphs.forEach((p) => {
        if (!p.querySelector('br')) return;
        if (p.querySelector('.br-indent')) return;
        if (p.closest('.mycard, .footnotes, blockquote.quote, blockquote.quote-center')) return;

        const nodes = Array.from(p.childNodes);
        if (!nodes.length) return;

        const fragment = document.createDocumentFragment();
        let chunk = [];
        let shouldIndentChunk = false;

        const flushChunk = () => {
          if (!chunk.length) return;

          if (!shouldIndentChunk) {
            chunk.forEach((node) => fragment.appendChild(node));
            chunk = [];
            return;
          }

          while (
            chunk.length &&
            chunk[0].nodeType === Node.TEXT_NODE &&
            !chunk[0].textContent.trim()
          ) {
            chunk.shift();
          }

          while (
            chunk.length &&
            chunk[chunk.length - 1].nodeType === Node.TEXT_NODE &&
            !chunk[chunk.length - 1].textContent.trim()
          ) {
            chunk.pop();
          }

          if (!chunk.length) return;

          if (chunk[0].nodeType === Node.TEXT_NODE) {
            chunk[0].textContent = chunk[0].textContent.replace(/^\s+/, '');
          }

          const span = document.createElement('span');
          span.className = 'br-indent';
          chunk.forEach((node) => span.appendChild(node));
          fragment.appendChild(span);
          chunk = [];
        };

        nodes.forEach((node) => {
          if (node.nodeName === 'BR') {
            flushChunk();
            fragment.appendChild(node);
            shouldIndentChunk = true;
            return;
          }

          chunk.push(node);
        });

        flushChunk();
        p.replaceChildren(fragment);
      });
    };

    autoWrapBrIndent();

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
    const directory = document.querySelector('.publication-directory');
    const showPageviews = !directory || directory.querySelector('.card-pageview-count');
    const renderArchiveCard = (item, search) => {
      const summary = item.preview ?? (item.description || item.summary || String(item.content || '').slice(0, 120));
      const author = escapeHtml(item.author || '');
      const date = escapeHtml(item.date || '');
      const categories = categoriesFor(item).slice(0, 2)
        .map(category => `<span class="chip chip--category">${escapeHtml(category)}</span>`).join('');
      const tags = (item.tags || []).slice(0, 3)
        .map(tag => `<span class="chip chip--tag">#${escapeHtml(tag)}</span>`).join('');

      return `
        <article class="archive-card" data-filter-item>
          <div class="archive-card__inner">
            <div class="archive-card__head">
              ${!directory && categories ? `<div class="archive-chip-row">${categories}</div>` : ''}
              <div class="archive-card__meta">
                ${directory
                  ? `<span class="archive-card__author">${author}</span><span>${date}</span>`
                  : `<span>${date}</span><span>${author}</span>`}
              </div>
            </div>
            <h3 class="archive-card__title"><a class="archive-card__read" href="${escapeHtml(item.url)}" aria-label="阅读：${escapeHtml(item.title)}">${escapeHtml(item.title)}</a></h3>
            ${directory && (categories || tags) ? `<div class="archive-chip-row archive-card__tags">${categories}${tags}</div>` : ''}
            <p class="archive-card__summary">${search ? search.excerpt(item) : escapeHtml(summary)}</p>
            <div class="archive-card__foot">
              ${directory ? '' : `<div class="archive-card__foot-left"><div class="archive-chip-row archive-chip-row--bottom">${tags}</div></div>`}
              <div class="archive-card__foot-right">
                ${renderCommentCount(item.commentPath || item.url)}
                ${showPageviews ? renderPageviewCount(item.commentPath || item.url) : ''}
                <span class="archive-card__more">阅读全文 →</span>
              </div>
            </div>
          </div>
        </article>
      `;
    };

    const filterForms = document.querySelectorAll('[data-local-filter]');

    filterForms.forEach((form) => {
      const input = form.querySelector('input[type="search"]');
      const clearButton = form.querySelector('[data-search-clear]');
      const categorySelect = form.querySelector('[data-post-category]');
      const targetSelector = form.dataset.target;
      const emptySelector = form.dataset.empty;
      const paginationSelector = form.dataset.pagination;
      const indexUrl = form.dataset.indexUrl || '';
      const sectionFilter = form.dataset.filterSection || '';
      const taxonomyFilter = form.dataset.filterTaxonomy || '';
      const termFilter = form.dataset.filterTerm || '';
      const target = targetSelector ? document.querySelector(targetSelector) : null;
      const empty = emptySelector ? document.querySelector(emptySelector) : null;
      const pagination = paginationSelector ? document.querySelector(paginationSelector) : null;
      const initialSearchLimit = Math.max(parseInt(form.dataset.searchLimit || '0', 10) || 0, 0);
      const searchStep = Math.max(parseInt(form.dataset.searchStep || String(initialSearchLimit || 0), 10) || initialSearchLimit || 0, 0);
      const searchMode = (form.dataset.searchMode || 'more').toLowerCase();
      const useSearchPagination = searchMode === 'paginate';
      let visibleSearchCount = initialSearchLimit;
      let currentSearchPage = 1;
      let currentSearchResults = [];

      if (!input || !target) return;

      let search;
      let pendingRestore = browse?.saved.archive;
      if (pendingRestore) input.value = pendingRestore.query;
      browse?.register('archive', () => pendingRestore ?? ({
        query: input.value, page: currentSearchPage, count: visibleSearchCount,
      }));

      let searchResultTools = null;
      let searchResultMeta = null;
      let searchLoadMoreButton = null;
      let searchPaginationControls = null;
      let searchPrevButton = null;
      let searchPageText = null;
      let searchNextButton = null;

      if (indexUrl && initialSearchLimit > 0) {
        searchResultTools = document.createElement('div');
        searchResultTools.className = 'search-result-tools';
        searchResultTools.hidden = true;

        searchResultMeta = document.createElement('p');
        searchResultMeta.className = 'search-result-meta';

        if (useSearchPagination) {
          searchPaginationControls = document.createElement('div');
          searchPaginationControls.className = 'search-result-pages';

          searchPrevButton = document.createElement('button');
          searchPrevButton.className = 'search-page-btn search-page-btn--prev';
          searchPrevButton.type = 'button';
          searchPrevButton.textContent = '上一页';

          searchPageText = document.createElement('span');
          searchPageText.className = 'search-page-current';

          searchNextButton = document.createElement('button');
          searchNextButton.className = 'search-page-btn search-page-btn--next';
          searchNextButton.type = 'button';
          searchNextButton.textContent = '下一页';

          searchPaginationControls.append(searchPrevButton, searchPageText, searchNextButton);
          searchResultTools.append(searchResultMeta, searchPaginationControls);
        } else {
          searchLoadMoreButton = document.createElement('button');
          searchLoadMoreButton.className = 'search-load-more';
          searchLoadMoreButton.type = 'button';
          searchLoadMoreButton.textContent = '显示更多';

          searchResultTools.append(searchResultMeta, searchLoadMoreButton);
        }

        target.insertAdjacentElement('afterend', searchResultTools);
      }

      const syncClearButton = () => {
        if (!clearButton) return;
        clearButton.hidden = input.value.length === 0;
      };

      const originalMarkup = target.innerHTML;
      let activityMarkup = null;
      const items = Array.from(target.querySelectorAll('[data-filter-item]'));
      let browseLinks = items.map(item => item.querySelector('.archive-card__inner')?.getAttribute('href'));
      let latestRequest = 0;

      const refreshDynamicCounts = () => {
        if (typeof window.refreshWalineCommentCounts === 'function') {
          window.refreshWalineCommentCounts(target);
        }

        if (typeof window.refreshWalinePageviewCounts === 'function') {
          window.refreshWalinePageviewCounts(target);
        }
      };

      const setSearchingState = (isSearching) => {
        if (pagination) {
          pagination.hidden = isSearching;
        }
      };

      const hideSearchResultTools = () => {
        currentSearchResults = [];
        visibleSearchCount = initialSearchLimit;
        currentSearchPage = 1;
        if (!searchResultTools) return;
        searchResultTools.hidden = true;
        if (searchResultMeta) searchResultMeta.textContent = '';
        if (searchLoadMoreButton) searchLoadMoreButton.hidden = true;
        if (searchPaginationControls) searchPaginationControls.hidden = true;
      };

      let showingSearchResults = false;

      const restoreOriginalList = () => {
        // Nothing was replaced: the list on the page is still the original
        // one, so it is neither rebuilt nor counted a second time.
        if (!showingSearchResults) {
          setSearchingState(false);
          if (empty) empty.hidden = true;
          return;
        }
        showingSearchResults = false;
        target.classList.remove('is-search-results');
        target.innerHTML = activityMarkup ?? originalMarkup;
        setSearchingState(false);
        hideSearchResultTools();
        if (empty) empty.hidden = true;
        refreshDynamicCounts();
      };

      const manifestURL = form.dataset.articleCardsUrl;
      const getArticleCards = () => getIndex(manifestURL, 12000);

      const loadArticleActivity = async () => {
        const limit = Number(form.dataset.articleLimit);
        const page = Number(form.dataset.articlePage);
        if (!manifestURL || !Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(page) || page < 1) return;

        try {
          const [{ rankArticleCards }, cards, times] = await Promise.all([
            import('/js/article-activity.js?v=2'),
            getArticleCards(),
            getCommentActivity(),
          ]);
          if (!times || typeof times !== 'object' || Array.isArray(times)) return;

          const start = (page - 1) * limit;
          const ranked = rankArticleCards(cards, times).slice(start, start + limit);
          if (!ranked.length || ranked.some(card => typeof card.html !== 'string')) return;
          if (ranked.length === browseLinks.length && ranked.every((card, i) => card.url === browseLinks[i])) return;

          browseLinks = ranked.map(card => card.url);
          activityMarkup = ranked.map(card => card.html).join('');
          // An activity refresh can arrive while the reader is using search.
          // Apply it to the browse view after they clear their query.
          if (input.value.trim() || categorySelect?.value || showingSearchResults) return;
          target.innerHTML = activityMarkup;
          refreshDynamicCounts();
          browse?.restore();
        } catch {
          // The pre-rendered list remains usable if live comment data is unavailable.
        }
      };

      const filterIndexedItems = (data) => {
        const category = categorySelect?.value;
        return data.filter(item => {
          if (sectionFilter && item.section !== sectionFilter) return false;
          if (category && !categoriesFor(item).includes(category)) return false;
          if (!taxonomyFilter || !termFilter) return true;
          const values = item[taxonomyFilter];
          return Array.isArray(values) && values.includes(termFilter);
        });
      };

      const applyLocalFilter = () => {
        const keyword = input.value.trim().toLowerCase();
        let visibleCount = 0;

        items.forEach((item) => {
          const haystack = (item.dataset.filterText || item.textContent || '').toLowerCase();
          const matched = !keyword || haystack.includes(keyword);
          item.hidden = !matched;
          if (matched) visibleCount += 1;
        });

        if (empty) {
          empty.hidden = visibleCount !== 0;
        }
      };

      const renderLimitedSearchResults = () => {
        showingSearchResults = true;
        target.classList.add('is-search-results');
        const totalCount = currentSearchResults.length;
        const hasLimit = initialSearchLimit > 0;

        if (useSearchPagination && hasLimit) {
          const browsingCategory = categorySelect?.value && !input.value.trim();
          const pageSize = browsingCategory ? Math.max(totalCount, 1) : initialSearchLimit;
          const totalPages = Math.max(Math.ceil(totalCount / pageSize), 1);
          currentSearchPage = Math.min(Math.max(currentSearchPage, 1), totalPages);

          const startIndex = (currentSearchPage - 1) * pageSize;
          const visibleResults = currentSearchResults.slice(startIndex, startIndex + pageSize);

          target.innerHTML = visibleResults.map(item => renderArchiveCard(item, search)).join('');

          if (empty) {
            empty.hidden = totalCount !== 0;
          }

          if (searchResultTools && searchResultMeta) {
            searchResultTools.hidden = totalCount === 0;
            searchResultMeta.textContent =
              totalCount > pageSize
                ? `找到 ${totalCount} 篇匹配文章，当前第 ${currentSearchPage} / ${totalPages} 页。`
                : `找到 ${totalCount} 篇匹配文章。`;

            if (searchPaginationControls) {
              searchPaginationControls.hidden = totalCount <= pageSize;
            }

            if (searchPageText) {
              searchPageText.textContent = `${currentSearchPage} / ${totalPages}`;
            }

            if (searchPrevButton) {
              searchPrevButton.disabled = currentSearchPage <= 1;
            }

            if (searchNextButton) {
              searchNextButton.disabled = currentSearchPage >= totalPages;
            }
          }

          refreshDynamicCounts();
          return;
        }

        const visibleCount = hasLimit
          ? Math.min(Math.max(visibleSearchCount, 0), totalCount)
          : totalCount;
        const visibleResults = currentSearchResults.slice(0, visibleCount);

        target.innerHTML = visibleResults.map(item => renderArchiveCard(item, search)).join('');

        if (empty) {
          empty.hidden = totalCount !== 0;
        }

        if (searchResultTools && searchResultMeta) {
          searchResultTools.hidden = totalCount === 0;
          searchResultMeta.textContent =
            totalCount > visibleCount
              ? `找到 ${totalCount} 篇匹配文章，当前显示 ${visibleCount} 篇。`
              : `找到 ${totalCount} 篇匹配文章。`;

          if (searchLoadMoreButton) {
            searchLoadMoreButton.hidden = !hasLimit || visibleCount >= totalCount;
          }
        }

        refreshDynamicCounts();
      };

      const searchError = document.createElement('p');
      searchError.className = 'empty-state';
      searchError.setAttribute('role', 'status');
      searchError.hidden = true;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'search-page-btn';
      retry.textContent = '重试';
      const errorMessage = document.createTextNode('');
      searchError.append(errorMessage, retry);
      if (indexUrl) target.after(searchError);
      retry.addEventListener('click', () => {
        if (pendingRestore) browse?.resumeRestore();
        applyFilter();
      });

      const applyIndexedFilter = async (saved) => {
        searchError.hidden = true;
        const requestId = latestRequest + 1;
        latestRequest = requestId;

        const keyword = input.value.trim();
        if (!keyword && !categorySelect?.value) {
          restoreOriginalList();
          return true;
        }

        setSearchingState(true);

        try {
          // Browse using the same summaries, dates and read markers as the main archive.
          // If a previous build's manifest is cached, fall back to the full index.
          if (!keyword && manifestURL && categorySelect?.value) {
            const cards = await getArticleCards().catch(() => null);
            if (requestId !== latestRequest) return;
            if (cards?.length && cards.every(card => Array.isArray(card?.readingCategories) && typeof card.html === 'string')) {
              const matches = cards.filter(card => card.readingCategories.includes(categorySelect.value));
              showingSearchResults = true;
              hideSearchResultTools();
              target.classList.remove('is-search-results');
              target.innerHTML = matches.map(card => card.html).join('');
              if (empty) empty.hidden = matches.length !== 0;
              refreshDynamicCounts();
              return true;
            }
          }

          const [data, tools] = await Promise.all([
            loadSectionIndex(form.dataset.searchIndex, indexUrl),
            keyword ? loadLibrarySearch() : null,
          ]);
          if (requestId !== latestRequest) return;

          search = tools?.createSearch(keyword);
          const filtered = filterIndexedItems(data);
          currentSearchResults = search ? search.rank(filtered) : filtered;
          currentSearchPage = saved?.page || 1;
          visibleSearchCount = initialSearchLimit > 0
            ? Math.min(saved?.count || initialSearchLimit, currentSearchResults.length)
            : currentSearchResults.length;

          renderLimitedSearchResults();
          return true;
        } catch (error) {
          if (requestId !== latestRequest) return;
          errorMessage.data = error.name === 'SearchToolsError'
            ? '暂时无法加载搜索功能。' : '暂时无法读取搜索数据。';
          showingSearchResults = true;
          target.replaceChildren();
          hideSearchResultTools();
          if (empty) empty.hidden = true;
          searchError.hidden = false;
        }
      };

      const applyFilter = async () => {
        if (indexUrl) {
          if (!await applyIndexedFilter(pendingRestore)) return;
        } else {
          applyLocalFilter();
        }
        if (pendingRestore) {
          pendingRestore = null;
          browse?.restore();
        }
      };

      let filterTimer;
      const handleFilterInput = () => {
        clearTimeout(filterTimer);
        pendingRestore = null;
        syncClearButton();
        applyFilter();
      };

      form.addEventListener('submit', (event) => {
        event.preventDefault();
        input.value = input.value.trim();
        handleFilterInput();
      });

      const queueFilter = event => {
        clearTimeout(filterTimer);
        pendingRestore = null;
        latestRequest++; // Ignore results for text that is no longer in the input.
        syncClearButton();
        if (event.isComposing && event.type === 'input') return;
        if (!input.value.trim()) handleFilterInput();
        else filterTimer = setTimeout(handleFilterInput, 120);
      };
      input.addEventListener('input', queueFilter);
      input.addEventListener('compositionend', queueFilter);
      if (categorySelect) {
        const category = new URLSearchParams(location.search).get('category');
        if (category && Array.from(categorySelect.options).some(option => option.value === category)) {
          categorySelect.value = category;
          // Don't show the unfiltered first page while the category index loads.
          showingSearchResults = true;
          target.replaceChildren();
        }

        const heading = form.closest('.posts-main')?.querySelector('.interior-page-title');
        const allPostsTitle = heading?.textContent;
        const syncCategoryTitle = () => {
          if (heading) heading.textContent = categorySelect.value || allPostsTitle;
        };
        syncCategoryTitle();
        categorySelect.addEventListener('change', () => {
          syncCategoryTitle();
          const url = new URL(location.href);
          if (categorySelect.value) url.searchParams.set('category', categorySelect.value);
          else url.searchParams.delete('category');
          history.replaceState(history.state, '', url);
          handleFilterInput();
        });
      }

      const scrollToSearchResults = () => {
        if (form && typeof form.scrollIntoView === 'function') {
          form.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      };

      if (searchLoadMoreButton) {
        searchLoadMoreButton.addEventListener('click', () => {
          visibleSearchCount += searchStep || initialSearchLimit || currentSearchResults.length;
          renderLimitedSearchResults();
        });
      }

      if (searchPrevButton) {
        searchPrevButton.addEventListener('click', () => {
          if (currentSearchPage <= 1) return;
          currentSearchPage -= 1;
          renderLimitedSearchResults();
          scrollToSearchResults();
        });
      }

      if (searchNextButton) {
        searchNextButton.addEventListener('click', () => {
          const totalPages = Math.max(Math.ceil(currentSearchResults.length / Math.max(initialSearchLimit, 1)), 1);
          if (currentSearchPage >= totalPages) return;
          currentSearchPage += 1;
          renderLimitedSearchResults();
          scrollToSearchResults();
        });
      }

      if (clearButton) {
        clearButton.addEventListener('click', () => {
          input.value = '';
          handleFilterInput();
          input.focus();
        });
      }

      syncClearButton();
      if (pendingRestore?.query.trim() && indexUrl) {
        showingSearchResults = true;
        target.replaceChildren();
      }
      applyFilter();
      if (manifestURL) {
        loadArticleActivity();
        window.addEventListener('pageshow', (event) => {
          if (event.persisted) loadArticleActivity();
        });
      }
    });

    const interiorToc = document.querySelector('.reading-interior [data-interior-toc]');
    function revealRequirement(hash) {
      if (!hash) return;
      let target;
      try { target = document.getElementById(decodeURIComponent(hash.slice(1))); } catch { return; }
      const fold = target?.closest('.rules-document--join .rules-content > details');
      if (fold) fold.open = true;
    }
    if (document.querySelector('.rules-document--join .rules-content > details')) {
      revealRequirement(window.location.hash);
      window.addEventListener('hashchange', () => revealRequirement(window.location.hash));
    }
    if (interiorToc) {
      // Measure once on open, including the final dimensions of loaded media.
      interiorToc.addEventListener('toggle', () => {
        if (!interiorToc.open) return;
        const bottom = interiorToc.closest('nav')?.getBoundingClientRect().bottom || 0;
        let current;
        for (const link of interiorToc.querySelectorAll('a[href^="#"]')) {
          link.removeAttribute('aria-current');
          let target;
          try { target = document.getElementById(decodeURIComponent(link.hash.slice(1))); } catch { continue; }
          if (!target?.getClientRects().length) continue;
          if (target.getBoundingClientRect().top <= bottom + 40) current = link;
        }
        if (current) {
          current.setAttribute('aria-current', 'location');
          const panel = interiorToc.querySelector('.interior-toc__panel');
          panel.scrollTop += current.getBoundingClientRect().top - panel.getBoundingClientRect().top - panel.clientHeight / 3;
        }
      });
      interiorToc.addEventListener('click', (event) => {
        const link = event.target.closest('a');
        if (link) {
          revealRequirement(link.hash);
          interiorToc.open = false;
        }
      });
      document.addEventListener('click', (event) => {
        if (!interiorToc.contains(event.target)) interiorToc.open = false;
      });
      interiorToc.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !interiorToc.open) return;
        interiorToc.open = false;
        interiorToc.querySelector('summary').focus();
      });
    }

    const desktopSidebar = document.querySelector('.article-layout .sidebar-stack');

    if (desktopSidebar) {
      const desktopSidebarMedia = window.matchMedia('(min-width: 1101px)');

      const sidebarHasOverflow = () =>
        desktopSidebar.scrollHeight > desktopSidebar.clientHeight + 2;

      const syncSidebarScrollState = () => {
        const canScroll = desktopSidebarMedia.matches && sidebarHasOverflow();
        desktopSidebar.classList.toggle('is-scroll-ready', canScroll);
        if (!canScroll) {
          desktopSidebar.classList.remove('is-scroll-active');
        }
      };

      const enableSidebarScroll = () => {
        if (!desktopSidebarMedia.matches) return;
        syncSidebarScrollState();
        if (sidebarHasOverflow()) {
          desktopSidebar.classList.add('is-scroll-active');
        }
      };

      const disableSidebarScroll = (event) => {
        const nextTarget = event?.relatedTarget;
        if (nextTarget && desktopSidebar.contains(nextTarget)) return;
        desktopSidebar.classList.remove('is-scroll-active');
      };

      desktopSidebar.addEventListener('mouseenter', enableSidebarScroll);
      desktopSidebar.addEventListener('mouseover', enableSidebarScroll);
      desktopSidebar.addEventListener('mouseleave', disableSidebarScroll);
      desktopSidebar.addEventListener('focusin', enableSidebarScroll);
      desktopSidebar.addEventListener('focusout', disableSidebarScroll);

      window.addEventListener('resize', syncSidebarScrollState, { passive: true });

      if (typeof ResizeObserver !== 'undefined') {
        const sidebarObserver = new ResizeObserver(syncSidebarScrollState);
        sidebarObserver.observe(desktopSidebar);
        Array.from(desktopSidebar.children).forEach((item) => sidebarObserver.observe(item));
      }

      syncSidebarScrollState();
    }

    const backToTop = document.querySelector('[data-back-to-top]');

    const jumpToComments = document.querySelector('[data-jump-to-comments]');
    const comments = document.getElementById('comments');

    if (backToTop) {
      const page = backToTop.closest('.article-page, .rules-page');
      const narrow = window.matchMedia('(max-width: 1100px)');
      let hideTimer;
      const revealJumps = () => {
        if (!page || !narrow.matches || document.querySelector('dialog[open]')) return;
        if (!page.classList.contains('show-jumps')) page.classList.add('show-jumps');
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => page.classList.remove('show-jumps'), 1200);
      };
      const syncBackToTop = () => {
        const visible = (window.scrollY || document.documentElement.scrollTop || 0) > 320;
        // Read layout before updating either floating control.
        const bounds = jumpToComments && comments && comments.getBoundingClientRect();
        if (backToTop.hidden) backToTop.hidden = false;
        backToTop.classList.toggle('is-visible', visible);
        if (bounds) {
          const outsideComments = bounds.top > window.innerHeight - 80 || bounds.bottom <= 0;
          jumpToComments.classList.toggle('is-visible', outsideComments || document.activeElement === jumpToComments);
        }
      };

      backToTop.addEventListener('click', () => {
        window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
      });

      jumpToComments?.addEventListener('blur', syncBackToTop);
      syncBackToTop();
      revealJumps();
      let jumpFrame = 0;
      window.addEventListener('scroll', () => {
        if (jumpFrame) return;
        jumpFrame = requestAnimationFrame(() => {
          jumpFrame = 0;
          syncBackToTop();
          revealJumps();
        });
      }, { passive: true });
      page?.addEventListener('click', event => {
        if (!event.target.closest('a, button, input, textarea, select, summary, img') && !window.getSelection()?.toString()) revealJumps();
      });
      window.addEventListener('resize', syncBackToTop, { passive: true });
    }


    const homeHero = document.querySelector('[data-home-hero]');
    const homeContent = document.querySelector('[data-home-content]');

    if (homeHero && homeContent && !document.documentElement.classList.contains('skip-home-intro')) {
      let heroDismissed = false;
      let isDismissing = false;

      const fadeDistanceRatio = 0.72;

      const getScrollY = () =>
        window.scrollY ||
        window.pageYOffset ||
        document.documentElement.scrollTop ||
        0;

      const setInstantScrollMode = (enabled) => {
        const root = document.documentElement;
        const body = document.body;

        if (enabled) {
          root.dataset.prevInlineScrollBehavior = root.style.scrollBehavior || '';
          body.dataset.prevInlineScrollBehavior = body.style.scrollBehavior || '';
          root.style.scrollBehavior = 'auto';
          body.style.scrollBehavior = 'auto';
        } else {
          root.style.scrollBehavior = root.dataset.prevInlineScrollBehavior || '';
          body.style.scrollBehavior = body.dataset.prevInlineScrollBehavior || '';
          delete root.dataset.prevInlineScrollBehavior;
          delete body.dataset.prevInlineScrollBehavior;
        }
      };

      const collapseHero = (scrollY, baseOffset) => {
        if (heroDismissed || isDismissing) return;

        isDismissing = true;

        const targetScrollTop = Math.max(Math.round(scrollY - baseOffset), 0);

        setInstantScrollMode(true);
        document.documentElement.classList.add('is-collapsing-home-hero');
        document.body.classList.add('home-hero-dismissed');
        homeHero.classList.add('is-faded');
        homeHero.setAttribute('aria-hidden', 'true');

        window.scrollTo({ top: targetScrollTop, left: 0, behavior: 'auto' });

        requestAnimationFrame(() => {
          heroDismissed = true;
          isDismissing = false;
          document.documentElement.classList.remove('is-collapsing-home-hero');
          setInstantScrollMode(false);
        });
      };

      const syncHeroWithScroll = () => {
        if (heroDismissed || isDismissing) return;

        const scrollY = getScrollY();
        // Remove exactly the height occupied by the cover. On short screens
        // keep all the lines readable until the bottom can enter the viewport.
        const baseOffset = homeHero.getBoundingClientRect().height;
        const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
        const collapseOffset = baseOffset + Math.max(24, Math.min(72, Math.round(viewportHeight * 0.06)));
        const fadeStart = Math.max(0, baseOffset - viewportHeight);
        const fadeDistance = Math.max((baseOffset - fadeStart) * fadeDistanceRatio, 1);
        const progress = Math.min(Math.max((scrollY - fadeStart) / fadeDistance, 0), 1);

        homeHero.style.opacity = String(1 - progress);

        if (progress >= 0.999) {
          homeHero.classList.add('is-faded');
          homeHero.setAttribute('aria-hidden', 'true');
        } else {
          homeHero.classList.remove('is-faded');
          homeHero.removeAttribute('aria-hidden');
        }

        if (scrollY >= collapseOffset) {
          window.removeEventListener('scroll', syncHeroWithScroll);
          window.removeEventListener('resize', handleResize);
          collapseHero(scrollY, baseOffset);
        }
      };

      const handleResize = () => {
        if (heroDismissed || isDismissing) return;
        syncHeroWithScroll();
      };

      window.addEventListener('scroll', syncHeroWithScroll, { passive: true });
      window.addEventListener('resize', handleResize, { passive: true });
      syncHeroWithScroll();
    }
  });
})();
