// Listing pages only need the two public counters. Loading them must never
// initialise the editor or increment the article's view count.
export async function loadCounts(nodes, server, kind, signal, transport = fetch) {
  const comments = kind === 'comments';
  const targets = new Map();
  for (const node of nodes) {
    let path = node.dataset.path;
    if (!path) continue;
    if (comments) {
      try { path = decodeURI(path); } catch { /* Keep the stored path. */ }
    }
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

function refresh({ serverURL, selector }, kind) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  loadCounts(document.querySelectorAll(selector), serverURL, kind, controller.signal)
    .finally(() => clearTimeout(timer));
  return () => controller.abort();
}

export const commentCount = options => refresh(options, 'comments');
export const pageviewCount = options => refresh(options, 'views');
