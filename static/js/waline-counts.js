// Listing pages only need the two public counters. Loading them must never
// initialise the editor or increment the article's view count.
function threadPath(node, kind) {
  const path = node.dataset.path;
  if (path && kind === 'comments') {
    try { return decodeURI(path); } catch { /* Keep the stored path. */ }
  }
  return path;
}

export async function loadCounts(nodes, server, kind, signal, transport = fetch) {
  const comments = kind === 'comments';
  const targets = new Map();
  for (const node of nodes) {
    const path = threadPath(node, kind);
    if (!path) continue;
    if (!targets.has(path)) targets.set(path, []);
    targets.get(path).push(node);
  }

  const endpoint = comments ? 'comment?type=count&url=' : 'article?type=time&path=';
  const base = server.replace(/\/+$/, '') + '/api/' + endpoint;
  const paths = Array.from(targets.keys());
  const read = async batch => {
    try {
      const url = base + encodeURIComponent(batch.join(',')) + '&lang=zh-CN';
      const response = await transport(url, { signal, credentials: 'omit' });
      if (!response.ok || signal.aborted) return;
      const { errno, data } = await response.json();
      if (errno || signal.aborted) return;
      const values = Array.isArray(data) ? data : [data];
      if (values.length !== batch.length) return;
      values.forEach((value, index) => {
        const count = comments ? value : value?.time;
        if (!Number.isSafeInteger(count) || count < 0) return;
        for (const node of targets.get(batch[index])) node.textContent = String(count);
      });
    } catch {
      // A failed batch leaves the existing numbers and unread state intact.
    }
  };
  const batches = [];
  for (let i = 0; i < paths.length; i += 40) batches.push(read(paths.slice(i, i + 40)));
  await Promise.all(batches);
}

// A tab owns its own short-lived numbers. Pending requests are shared even
// when filters replace the whole list. No comment body or identity is cached.
export function createCounterCache(transport = fetch, clock = Date.now) {
  const entries = new Map();
  const known = new WeakSet();
  return async (nodes, server, kind) => {
    const waiting = [];
    const fresh = [];
    const time = clock();
    for (const node of nodes) {
      const path = threadPath(node, kind);
      if (!path) continue;
      const key = JSON.stringify([server, kind, path]);
      let row = entries.get(key);
      if (!row || row.until <= time) {
        // One stand-in per path, including duplicates within this update.
        row = {dataset: {path:node.dataset.path}, key, until:Infinity};
        fresh.push(row);
        entries.set(key, row);
      }
      waiting.push({node, row});
    }
    if (fresh.length) {
      const job = loadCounts(fresh, server, kind, AbortSignal.timeout(12000), transport).then(() => {
        const expiry = clock() + 30000;
        for (const row of fresh) {
          if (row.textContent === undefined) entries.delete(row.key);
          else row.until = expiry;
          row.pending = null;
        }
      });
      for (const row of fresh) row.pending = job;
    }
    await Promise.all(waiting.map(async ({node,row}) => {
      if (row.pending) await row.pending;
      if (row.textContent !== undefined) {
        node.textContent = row.textContent;
        known.add(node);
      } else if (!known.has(node)) node.textContent = '—';
    }));
  };
}

const update = createCounterCache();
function refresh({ serverURL, selector }, kind) {
  const nodes = Array.from(document.querySelectorAll(selector)).filter(node => {
    // The counter itself may be hidden (term bubble or article read marker).
    // Exclude only invisible listing rows, including the sixth on mobile.
    const row = node.closest('[data-comment-path]');
    return !row || row.getClientRects().length > 0;
  });
  return update(nodes, serverURL, kind);
}

export const commentCount = options => refresh(options, 'comments');
export const pageviewCount = options => refresh(options, 'views');
