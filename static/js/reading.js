const prefix = 'femarchive:reading:v1:';
const resumeHash = '#continue-reading';

// Use existing paragraph openings as landmarks without editing the original
// article, or treating old replies as sections written by its author.
export function paragraphStops(lines) {
  const stops = [];
  let distance = 0;
  const stride = Math.max(630, Math.floor(lines.join('').length / 8));
  for (const [index, text] of lines.entries()) {
    if (text === '评论交流区') {
      stops.push(index);
      break;
    }
    if (!text || /^https?:\/\//iu.test(text)) continue;
    if (!stops.length || (distance >= stride && text.length >= 12)) {
      stops.push(index);
      distance = 0;
    }
    distance += text.length;
  }
  return stops;
}

function mountParagraphMenu(menu) {
  const paragraphs = Array.from(document.querySelectorAll('.article-content > p'));
  const lines = paragraphs.map(p => p.textContent.replace(/\s+/gu,' ').trim());
  const boundary = paragraphs.findIndex(p => p.classList.contains('douban-comments-title'));
  if (boundary >= 0) lines.splice(boundary, lines.length, '评论交流区');
  const stops = paragraphStops(lines);
  if (stops.length < 2) { menu.remove(); return; }
  const list = menu.querySelector('ol');
  for (const i of stops) {
    const paragraph = paragraphs[i];
    if (!paragraph.id) paragraph.id = 'reading-paragraph-' + (i + 1);
    paragraph.classList.add('reading-stop');
    const link = document.createElement('a');
    link.href = '#' + encodeURIComponent(paragraph.id);
    const chars = Array.from(lines[i]);
    link.textContent = chars.length > 18 ? chars.slice(0,18).join('') + '…' : lines[i];
    const item = document.createElement('li');
    item.append(link);
    list.append(item);
  }
  menu.hidden = false;
  if (/^#reading-paragraph-\d+$/.test(location.hash)) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

export function readingFraction(top, height, header, viewport) {
  const distance = height - (viewport - header);
  if (distance <= 0) return 0;
  return Math.max(0, Math.min(1, (header - top) / distance));
}

function readRecord(storage, url) {
  const value = storage.getItem(prefix + url);
  if (!value) return {};
  let row;
  try { row = JSON.parse(value); } catch { return {}; }
  const result = {};
  if (Number.isFinite(row?.bookmark)) result.bookmark = row.bookmark;
  const p = row?.progress;
  if (Number.isFinite(p?.at) && Number.isFinite(p.fraction) && p.fraction > 0 && p.fraction <= 1) {
    result.progress = p;
  }
  return result;
}

// Preserve the newest bookmark and reading position independently. Old
// paragraph numbers cannot identify a paragraph in the combined text.
function readCombinedRecord(storage, key, mergedFrom) {
  const current = readRecord(storage, key);
  if (!mergedFrom || mergedFrom === key) return current;
  const old = readRecord(storage, mergedFrom);
  if (!old.bookmark && !old.progress) return current;
  const row = {...current};
  if (old.bookmark > (row.bookmark ?? 0)) row.bookmark = old.bookmark;
  if (old.progress?.at > (row.progress?.at ?? 0)) {
    const {at, fraction} = old.progress;
    row.progress = {at, fraction};
  }
  try {
    storage.setItem(prefix + key, JSON.stringify(row));
    storage.removeItem(prefix + mergedFrom);
  } catch { /* Keep the original record if storage is full. */ }
  return row;
}

// Each article has independent bookmark and progress fields. Reread before
// writing so reading in another tab does not undo a bookmark change.
export function changeRecord(storage, url, field, value) {
  const row = readRecord(storage, url);
  if (value) row[field] = value;
  else delete row[field];
  if (row.bookmark || row.progress) storage.setItem(prefix + url, JSON.stringify(row));
  else storage.removeItem(prefix + url);
  return row;
}

export function readingList(storage, catalog, field) {
  // Only current public index entries supply links and titles. Local data
  // cannot create a destination or bring back a withdrawn article.
  const entries = [];
  // A move changes the destination, but the original key keeps bookmarks and progress together.
  for (const {url, title, historyId = url, mergedFrom} of catalog) {
    if (!/^\/(?:posts|news|figures|group-affairs|lexicon)\/[^?#\\]+\/$/.test(url)) continue;
    const row = readCombinedRecord(storage, historyId, mergedFrom);
    const time = field === 'bookmark' ? row.bookmark : row.progress?.at;
    if (time) entries.push({url, title, historyId, time, progress: row.progress});
  }
  return entries.sort((a, b) => b.time - a.time);
}

function percentage(fraction) {
  return Math.max(1, Math.min(99, Math.round(fraction * 100))) + '%';
}

function progressLabel(progress) {
  if (!progress) return '';
  if (progress.fraction === 1) return '已读完';
  return '读至 ' + percentage(progress.fraction);
}

function mountArticle(actions) {
  const {url, version, historyId = url} = actions.dataset;
  const body = document.querySelector('.article-content');
  const nav = document.querySelector('.publication-interior-nav');
  const bookmark = actions.querySelector('[data-bookmark]');
  const resume = actions.querySelector('[data-reading-resume]');
  const message = actions.querySelector('[data-reading-message]');
  // The same cards are used for dialogue, quotations and parallel translations.
  // Only an explicit comments heading marks the end of the article.
  const end = body.querySelector(':scope > .douban-comments-title');
  const bar = document.createElement('span');
  bar.className = 'reading-progress';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', '正文阅读进度');
  nav.append(bar);
  let progress;
  let timer;
  let pending = false;
  let frame;
  let followLink = Boolean(location.hash);
  let resumePoint = null;
  let alignedY, alignedDistance;

  function refresh() {
    let row;
    try {
      row = readCombinedRecord(localStorage, historyId, actions.dataset.mergedFrom);
    } catch {
      message.textContent = '当前浏览器无法保存书签和进度。';
      return;
    }
    bookmark.setAttribute('aria-pressed', String(Boolean(row.bookmark)));
    bookmark.querySelector('span').textContent = row.bookmark ? '已加书签' : '加入书签';
    bookmark.title = row.bookmark ? '移除书签' : '加入书签';
    progress = row.progress;
    resume.hidden = !progress || progress.fraction === 1;
    if (!resume.hidden) resume.textContent = '续读 ' + percentage(progress.fraction);
  }

  function measure() {
    const rect = body.getBoundingClientRect();
    const bottom = end ? end.getBoundingClientRect().top : rect.bottom;
    const header = nav.getBoundingClientRect().bottom + 8;
    const height = bottom - rect.top;
    const distance = height - (innerHeight - header);
    const fraction = readingFraction(rect.top, height, header, innerHeight);
    return {header, bottom, distance, fraction, top: rect.top};
  }

  let paintedPercent;
  function paint() {
    frame = 0;
    const {fraction, distance} = measure();
    const hidden = distance <= 0;
    if (bar.hidden !== hidden) bar.hidden = hidden;
    if (hidden) return;
    bar.style.transform = 'scaleX(' + fraction + ')';
    const percent = String(Math.floor(fraction * 100));
    if (paintedPercent !== percent) {
      bar.setAttribute('aria-valuenow', percent);
      paintedPercent = percent;
    }
  }

  function cancelSave() {
    clearTimeout(timer);
    pending = false;
  }

  function save() {
    if (!pending) return;
    cancelSave();
    const {fraction, bottom, header} = measure();
    if (fraction < 0.01 || bottom <= header || followLink || resumePoint) return;
    // Record a position within the paragraph too, so changing the screen
    // width does not leave the reader at a different passage.
    const block = Array.from(body.children).findIndex(el => el.getBoundingClientRect().bottom > header);
    const rect = body.children[block]?.getBoundingClientRect();
    const offset = rect?.height ? (header - rect.top) / rect.height : 0;
    try {
      changeRecord(localStorage, historyId, 'progress', {fraction, version, block, offset, at: Date.now()});
      refresh();
    } catch {
      message.textContent = '当前浏览器无法保存阅读进度。';
    }
  }

  // Keep the saved paragraph in place through late image and font layout.
  // Automatic scrolling must not replace the reader's last saved position.
  function alignResumePoint() {
    if (!resumePoint) return;
    const {block, offset, version: savedVersion, fraction} = resumePoint;
    const {top, header, distance} = measure();
    alignedY = window.scrollY;
    alignedDistance = distance;
    if (distance <= 0) return;
    const rect = Number.isInteger(block) ? body.children[block]?.getBoundingClientRect() : null;
    const target = rect?.height && savedVersion === version && Number.isFinite(offset) && offset >= -1 && offset <= 1
      ? rect.top + rect.height * offset
      : top + fraction * distance;
    if (Math.abs(target - header) >= 1) {
      window.scrollBy({top: target - header, behavior: 'instant'});
      alignedY = window.scrollY;
    }
  }

  function continueReading() {
    if (!progress || progress.fraction === 1) return;
    cancelSave();
    followLink = false;
    resumePoint = progress;
    alignResumePoint();
  }

  bookmark.addEventListener('click', () => {
    try {
      save();
      const marked = readRecord(localStorage, historyId).bookmark;
      changeRecord(localStorage, historyId, 'bookmark', marked ? null : Date.now());
      message.textContent = '';
      refresh();
    } catch {
      message.textContent = '书签未保存，请检查浏览器是否允许本站存储数据。';
    }
  });
  resume.addEventListener('click', continueReading);
  actions.hidden = false;
  refresh();
  paint();
  const repaint = () => { if (!frame) frame = requestAnimationFrame(paint); };
  const reflow = () => {
    alignResumePoint();
    repaint();
  };
  new ResizeObserver(reflow).observe(body);
  body.addEventListener('load', reflow, true);
  window.addEventListener('resize', reflow);
  window.addEventListener('scroll', () => {
    repaint();
    if (followLink || document.querySelector('dialog[open]')) return;
    // Native scrollbars and assistive controls can scroll without a pointer
    // or wheel event. Distinguish those moves from our own layout correction.
    if (resumePoint) {
      if (window.scrollY === alignedY) return;
      if (measure().distance !== alignedDistance) {
        alignResumePoint();
        return;
      }
      resumePoint = null;
    }
    clearTimeout(timer);
    pending = true;
    timer = setTimeout(save, 450);
  }, {passive:true});
  // A link directly to a comment, correction or section is not a reading session.
  window.addEventListener('hashchange', () => {
    resumePoint = null;
    followLink = Boolean(location.hash);
  });
  const onReaderInput = () => {
    resumePoint = null;
    followLink = false;
  };
  for (const event of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
    window.addEventListener(event, onReaderInput, {passive:true});
  }
  window.addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
  window.addEventListener('storage', refresh);
  window.addEventListener('pageshow', refresh);
  if (location.hash === resumeHash) {
    history.replaceState(history.state, '', location.pathname + location.search);
    continueReading();
  }
  return {url, save, refresh, continueReading};
}

function mountShelf(dialog) {
  const actions = document.querySelector('[data-reading-actions]');
  const article = actions && mountArticle(actions);
  const items = dialog.querySelector('[data-reading-items]');
  const status = dialog.querySelector('[data-reading-status]');
  const resume = dialog.querySelector('[data-reading-continue]');
  let request = 0;
  const tabs = dialog.querySelectorAll('[data-reading-view]');
  let field = 'bookmark';
  let catalog;

  function render() {
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.readingView === field));
    items.replaceChildren();
    if (resume) resume.hidden = true;
    if (!catalog) return;
    let rows;
    try {
      rows = readingList(localStorage, catalog, field);
      if (resume && field === 'bookmark') {
        const next = readingList(localStorage, catalog, 'progress').find(row => row.progress?.fraction < 1);
        if (next) {
          resume.href = next.url + resumeHash;
          resume.textContent = '继续阅读《' + next.title + '》 · ' + progressLabel(next.progress);
          resume.hidden = false;
          resume.onclick = article?.url === next.url ? event => {
            event.preventDefault();
            dialog.close();
            article.continueReading();
          } : null;
        }
      }
    }
    catch {
      status.textContent = '当前浏览器无法读取书签和进度。';
      return;
    }
    status.textContent = rows.length ? '' : field === 'bookmark' ? '暂无书签。可以在文章标题下方加入书签。' : '暂无阅读进度。';
    for (const row of rows) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      const canResume = row.progress && row.progress.fraction < 1;
      link.href = row.url + (canResume ? resumeHash : '');
      link.textContent = row.title;
      if (row.progress) {
        const label = document.createElement('small');
        label.textContent = progressLabel(row.progress);
        link.append(label);
      }
      if (article?.url === row.url) {
        link.addEventListener('click', event => {
          event.preventDefault();
          dialog.close();
          if (canResume) article.continueReading();
          else window.scrollTo(0,0);
        });
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = field === 'bookmark' ? '移除' : '清除';
      remove.setAttribute('aria-label', remove.textContent + '《' + row.title + '》的' + (field === 'bookmark' ? '书签' : '进度'));
      remove.addEventListener('click', () => {
        const index = Array.from(items.children).indexOf(item);
        try {
          changeRecord(localStorage, row.historyId, field, null);
          article?.refresh();
          render();
          const next = items.children[index] || items.lastElementChild;
          (next?.querySelector('button') || dialog.querySelector('[aria-pressed="true"]')).focus();
        } catch { status.textContent = '未能更新，请检查浏览器存储设置。'; }
      });
      item.append(link, remove);
      items.append(item);
    }
  }

  async function open(button) {
    const menu = button.closest('details');
    if (menu) {
      menu.open = false;
      menu.querySelector('summary')?.focus({preventScroll:true});
    }
    article?.save();
    field = 'bookmark';
    dialog.showModal();
    const version = ++request;
    catalog = null;
    render();
    status.textContent = '正在读取…';
    try {
      const response = await fetch(dialog.dataset.indexUrl, {cache:'no-cache', signal:AbortSignal.timeout(12000)});
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!Array.isArray(data)) throw new Error();
      if (request !== version) return;
      catalog = data;
      render();
    } catch { if (request === version) status.textContent = '暂时无法读取文库目录，请关闭后重试。'; }
  }

  for (const tab of tabs) tab.addEventListener('click', () => {
    field = tab.dataset.readingView;
    render();
  });
  for (const button of document.querySelectorAll('[data-reading-open]')) {
    button.hidden = false;
    button.addEventListener('click', () => open(button));
  }
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });
  window.addEventListener('storage', () => { if (dialog.open) render(); });
}

if (typeof document !== 'undefined') {
  const paragraphMenu = document.querySelector('[data-paragraph-menu]');
  if (paragraphMenu) mountParagraphMenu(paragraphMenu);
  const dialog = document.querySelector('[data-reading-shelf]');
  if (dialog && typeof dialog.showModal === 'function') mountShelf(dialog);
}
