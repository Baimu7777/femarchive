import { latestArticleComments } from './article-activity.js?v=2';
import { paintCommentMark } from './lexicon-talk.js';

const previewSize = 5;

export function commentedArticles(pages, times) {
  function lastReply(path) {
    try {
      const time = times[decodeURI(path).replace(/\/+$/, '') + '/'];
      return Number.isSafeInteger(time) && time > 0 ? time : 0;
    } catch { return 0; }
  }

  // A single library entry may have replies under both its old and current paths.
  return pages.map(page => ({page, time: Math.max(lastReply(page.url), lastReply(page.thread))}))
    .filter(entry => entry.time)
    .sort((a, b) => b.time - a.time)
    .slice(0, previewSize)
    .map(entry => entry.page);
}

async function readCommentTimes(server) {
  const options = {signal: AbortSignal.timeout(12000), credentials: 'omit', redirect: 'error'};
  try {
    if (window.readLibraryActivity) return await window.readLibraryActivity();
    const response = await fetch('/api/article-activity', options);
    if (!response.ok) throw Object.assign(new Error('Activity unavailable'), {status: response.status});
    const times = await response.json();
    if (!times || typeof times !== 'object' || Array.isArray(times)) throw new Error('Invalid activity');
    return times;
  } catch (error) {
    // A plain Hugo preview has no serverless route.
    if (error.status !== 404) throw error;
  }
  const feed = await fetch(server.replace(/\/+$/, '') + '/api/comment?type=recent&count=0', options);
  if (!feed.ok) throw new Error('Comments unavailable');
  const {errno, data} = await feed.json();
  if (errno || !Array.isArray(data)) throw new Error('Invalid comment feed');
  return latestArticleComments(data);
}

function commentRow(page) {
  const li = document.createElement('li');
  const link = document.createElement('a');
  link.href = page.url + '#comments';
  link.textContent = page.title;
  li.append(link);
  return li;
}

export function setupEditorPicks(panel, list) {
  const items = list.children;
  const controls = panel.querySelector('.publication-pick-controls');
  if (!controls || items.length < 2) return;
  const doc = panel.ownerDocument;
  const view = doc.defaultView;
  const position = controls.querySelector('[data-position]');
  const reducedMotion = view.matchMedia('(prefers-reduced-motion: reduce)');
  const hover = view.matchMedia('(hover: hover)');
  let inView = !view.IntersectionObserver;
  let current = 0;
  let timer;
  const previous = view.libraryBrowse?.saved.pick;
  if (previous > 0 && previous < items.length) {
    items[0].hidden = true;
    current = previous;
    items[current].hidden = false;
  }
  view.libraryBrowse?.register('pick', () => current);

  let turn;
  function finishTurn() {
    if (!turn) return;
    turn.exit.onfinish = null;
    turn.enter.onfinish = null;
    turn.exit.cancel();
    turn.enter.cancel();
    turn.outgoing.hidden = true;
    turn.outgoing.inert = false;
    turn = null;
  }

  function schedule() {
    view.clearTimeout(timer);
    if (reducedMotion.matches || panel.hidden || doc.hidden) finishTurn();
    if (reducedMotion.matches || panel.hidden || doc.hidden || !inView || list.contains(doc.activeElement)) return;
    if (hover.matches && list.matches(':hover')) return;
    timer = view.setTimeout(() => move(1), 5000);
  }

  function move(step) {
    finishTurn();
    const outgoing = items[current];
    current = (current + step + items.length) % items.length;
    const incoming = items[current];
    incoming.hidden = false;
    if (!reducedMotion.matches && incoming.animate) {
      // Keep only the incoming link interactive, even during rapid reversals.
      outgoing.inert = true;
      const exit = outgoing.animate([
        {opacity: 1, transform: 'translateX(0)'},
        {opacity: 0, transform: 'translateX(' + (-step * 16) + '%)'},
      ], {duration: 190, easing: 'ease-in', fill: 'forwards'});
      const enter = incoming.animate([
        {opacity: 0, transform: 'translateX(' + (step * 23) + '%)'},
        {opacity: 1, transform: 'translateX(0)'},
      ], {delay: 175, duration: 440, easing: 'cubic-bezier(.2,.7,.25,1)', fill: 'backwards'});
      turn = {outgoing, exit, enter};
      exit.onfinish = () => { outgoing.hidden = true; };
      enter.onfinish = finishTurn;
    } else {
      outgoing.hidden = true;
    }
    updatePosition();
    schedule();
  }

  function updatePosition() {
    position.textContent = (current + 1) + ' / ' + items.length;
  }

  controls.querySelector('[data-step="-1"]').addEventListener('click', () => move(-1));
  controls.querySelector('[data-step="1"]').addEventListener('click', () => move(1));
  for (const event of ['focusin', 'focusout', 'mouseenter', 'mouseleave']) {
    list.addEventListener(event, schedule);
  }
  doc.addEventListener('visibilitychange', schedule);
  reducedMotion.addEventListener('change', schedule);
  if (view.IntersectionObserver) {
    new view.IntersectionObserver(([entry]) => {
      inView = entry.intersectionRatio >= 0.5;
      schedule();
    }, {threshold: 0.5}).observe(panel);
  }
  controls.hidden = false;
  updatePosition();
  schedule();
  return shown => shown ? move(1) : schedule();
}

function setupPanel(tab) {
  const panel = document.getElementById(tab.getAttribute('aria-controls'));
  const list = panel.querySelector('ul');
  const status = panel.querySelector('[role="status"]');
  if (!status) return {tab, panel, onVisibilityChange: setupEditorPicks(panel, list)};
  let loading = false;
  let loadedAt = 0;

  async function loadComments() {
    if (loading || Date.now() - loadedAt < 60000) return;
    loading = true;
    status.hidden = false;
    status.textContent = '正在读取评论…';
    try {
      const server = document.body.dataset.walineServerUrl;
      if (!server) throw new Error('Comments disabled');
      const times = await readCommentTimes(server);
      const pages = JSON.parse(document.querySelector('[data-home-threads]').textContent);
      const rows = commentedArticles(pages, times);
      list.replaceChildren(...rows.map(commentRow));
      status.hidden = rows.length > 0;
      status.textContent = rows.length ? '' : '暂无公开评论。';
      loadedAt = Date.now();
    } catch {
      status.textContent = '评论暂时无法加载，请再点「最新评论」重试。';
    } finally {
      loading = false;
      window.libraryBrowse?.restore();
    }
  }

  return {tab, panel, loadComments};
}

function mountFeeds(root) {
  const entries = Array.from(root.querySelectorAll('[role="tab"]'), setupPanel);

  function select(active) {
    for (const entry of entries) {
      const selected = entry === active;
      if (entry.panel.hidden === selected) {
        entry.panel.hidden = !selected;
        entry.onVisibilityChange?.(selected);
      }
      entry.tab.tabIndex = selected ? 0 : -1;
      entry.tab.setAttribute('aria-selected', String(selected));
    }
    active.loadComments?.();
  }

  entries.forEach((entry, i) => {
    entry.tab.addEventListener('click', () => select(entry));
    entry.tab.addEventListener('keydown', event => {
      const count = entries.length;
      const keys = {ArrowLeft: (i + count - 1) % count, ArrowRight: (i + 1) % count, Home: 0, End: count - 1};
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      const next = entries[keys[event.key]];
      select(next);
      next.tab.focus();
    });
  });

  function revealTarget() {
    const target = entries.find(entry => '#' + entry.tab.id === location.hash);
    if (target) select(target);
  }
  const browse = window.libraryBrowse;
  const selected = entries.find(entry => entry.tab.id === browse?.saved.feed);
  if (selected) select(selected);
  else revealTarget();
  browse?.register('feed', () => entries.find(entry => !entry.panel.hidden)?.tab.id);
  window.addEventListener('hashchange', revealTarget);
}

if (typeof document !== 'undefined' && document.documentElement.classList.contains('reading-edition')) {
  document.querySelectorAll('.publication-feeds').forEach(mountFeeds);

  // Reuse the homepage count request, drawing only the lexicon's inline bubble.
  for (const count of document.querySelectorAll('.publication-lexicon-marks .waline-comment-count')) {
    const paint = () => paintCommentMark(count.parentElement, Number(count.textContent));
    new MutationObserver(paint).observe(count, { childList: true, characterData: true, subtree: true });
    paint();
  }
}
