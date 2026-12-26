(() => {
  const root = document.querySelector('[data-allsis-directory]');
  if (!root) return;

  const rows = Array.from(root.querySelectorAll('[data-filter-item]'));
  const search = document.getElementById('allsis-filter-input');
  const empty = document.getElementById('allsisEmpty');
  const searchAll = document.getElementById('allsisSearchAll');
  const pagination = document.getElementById('allsisPagination');
  const prev = document.getElementById('allsisPrev');
  const next = document.getElementById('allsisNext');
  const info = document.getElementById('allsisPageInfo');
  const about = document.querySelector('.allsis-about');
  const buttons = Array.from(document.querySelectorAll('[data-allsis-series]'));
  const pageSize = Math.max(parseInt(root.dataset.pageSize, 10) || 30, 1);
  const browse = window.libraryBrowse;

  // 返回文库是普通链接，会打开新的历史记录。仅接续当前标签页刚打开的同一帖（含分页）。
  const returnKey = 'allsis-return';
  function topicId(href) {
    const url = new URL(href);
    if (url.origin === location.origin) return /^\/allsis\/topics\/(\d+)\/(?:\d+\/)?$/.exec(url.pathname)?.[1];
  }
  function takeReturn() {
    try {
      const entry = JSON.parse(sessionStorage.getItem(returnKey));
      sessionStorage.removeItem(returnKey);
      if (entry?.topic && document.referrer && topicId(document.referrer) === entry.topic) return entry;
    } catch { /* 禁用会话存储时仍可使用浏览器后退。 */ }
  }

  const returned = takeReturn();
  const saved = browse?.saved.allsis ?? returned;
  let series = buttons.some(button => button.dataset.allsisSeries === saved?.series) ? saved.series : 'all';
  let page = Number.isInteger(saved?.page) ? saved.page : 1;
  search.value = saved?.query ?? '';
  about.open = Boolean(saved?.aboutOpen);

  const snapshot = () => ({ series, page, query: search.value, aboutOpen: about.open });
  browse?.register('allsis', snapshot);
  root.addEventListener('click', event => {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('a[href]');
    if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
    const topic = topicId(link.href);
    if (!topic) return;
    try {
      sessionStorage.setItem(returnKey, JSON.stringify({ ...snapshot(), topic, y: window.scrollY }));
    } catch { /* 浏览器可能禁用会话存储。 */ }
  });

  function render() {
    const keyword = search.value.trim().toLowerCase();
    const matches = rows.filter(row =>
      (series === 'all' || row.dataset.series === series) &&
      (!keyword || row.dataset.filterText.toLowerCase().includes(keyword))
    );
    const total = Math.max(Math.ceil(matches.length / pageSize), 1);
    page = Math.min(Math.max(page, 1), total);
    const start = (page - 1) * pageSize;
    const visible = new Set(matches.slice(start, start + pageSize));
    for (const row of rows) row.hidden = !visible.has(row);

    empty.hidden = !rows.length || matches.length > 0;
    searchAll.hidden = empty.hidden || series === 'all' || !keyword;
    pagination.hidden = total <= 1;
    info.textContent = `${page} / ${total}`;
    prev.disabled = page <= 1;
    next.disabled = page >= total;
    for (const button of buttons) {
      const selected = button.dataset.allsisSeries === series;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
    }
  }

  function filter(value) {
    series = value;
    page = 1;
    render();
  }
  document.querySelector('.allsis-series-tabs').addEventListener('click', event => {
    const button = event.target.closest('[data-allsis-series]');
    if (button) filter(button.dataset.allsisSeries);
  });
  searchAll.addEventListener('click', () => filter('all'));
  search.addEventListener('input', () => filter(series));
  document.getElementById('allsisFilterForm').addEventListener('submit', event => event.preventDefault());

  function turn(delta) {
    page += delta;
    render();
    root.scrollIntoView({ block: 'start' });
  }
  prev.addEventListener('click', () => turn(-1));
  next.addEventListener('click', () => turn(1));
  render();
  if (saved === returned && Number.isFinite(returned?.y)) {
    requestAnimationFrame(() => window.scrollTo({ top: returned.y, behavior: 'instant' }));
  }
})();
