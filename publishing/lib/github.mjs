import { fail, sha, uuid, imagePath } from './errors.mjs';
import { validExistingPostPath } from '../existing-posts.mjs';

export function validateGitConfig({ owner, repo, branch, publicOrigin }) {
  if (![owner, repo].every(v => typeof v === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/.test(v) && !v.includes('..'))) fail(503);
  if (typeof branch !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9_/-]{0,150}$/.test(branch) || branch.includes('//') || branch.endsWith('/')) fail(503);
  const url = new URL(publicOrigin);
  if (url.protocol !== 'https:' || url.origin !== publicOrigin || url.username || url.password || url.port || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) || /\.(?:local|internal|localhost)$/.test(url.hostname) || /^[\d.]+$/.test(url.hostname)) fail(503);
}
const defaultWritablePath = value => ['data/website-publication-tags.json', 'data/website-publication-terms.json', 'data/website-publication-slugs.json'].includes(value) || (uuid(/^content\/(?:lexicon|posts|group-affairs|news|figures)\/(.+)\.md$/.exec(value)?.[1])) || (value.startsWith('static') && imagePath(value.slice(6)));

// `branch` is what the website builds from. With a `stagingBranch`, every
// publication is committed there instead, where no deployment runs, and
// `release()` moves the production branch to it in one push: a batch of
// twenty items then builds the website once instead of twenty times.
export function createGitHubRepository({ token, owner, repo, branch, stagingBranch, publicOrigin, approvedPostPaths = [], fetch: transport = globalThis.fetch }) {
  validateGitConfig({ owner, repo, branch, publicOrigin });
  if (stagingBranch !== undefined) validateGitConfig({ owner, repo, branch: stagingBranch, publicOrigin });
  if (stagingBranch === branch) stagingBranch = undefined;
  if (!token) fail(503);
  if (!Array.isArray(approvedPostPaths) || approvedPostPaths.length > 500 || !approvedPostPaths.every(validExistingPostPath)) fail(503);
  const approvedPaths = new Set(approvedPostPaths);
  const writablePath = value => defaultWritablePath(value) || approvedPaths.has(value);
  const root = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/`;
  const branchPath = branch.split('/').map(encodeURIComponent).join('/');
  async function api(path, method = 'GET', body, missing = false, accept = 'application/vnd.github+json') {
    let result;
    try {
      result = await transport(`${root}${path}`, { method, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20000), headers: { authorization: `Bearer ${token}`, accept, 'content-type': 'application/json', 'x-github-api-version': '2022-11-28', 'user-agent': 'website-publisher' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch { fail(503, 'GITHUB_UNAVAILABLE'); }
    if (result.status === 404 && missing) return null;
    if ([409, 422].includes(result.status)) fail(409);
    if (result.status === 401) fail(503, 'GITHUB_AUTH');
    if (result.status === 429 || (result.status === 403 && (result.headers.get('x-ratelimit-remaining') === '0' || result.headers.has('retry-after')))) fail(503, 'GITHUB_RATE_LIMIT');
    if (result.status === 403) fail(503, method === 'GET' ? 'GITHUB_READ_DENIED' : 'GITHUB_WRITE_DENIED');
    if (!result.ok) fail(503, 'GITHUB_UNAVAILABLE');
    if (result.status === 204) return null;
    try { return await result.json(); } catch { fail(503, 'GITHUB_UNAVAILABLE'); }
  }
  const validSHA = value => { if (!sha(value)) fail(503); return value; };
  const refPath = name => name.split('/').map(encodeURIComponent).join('/');
  const headOf = async name => {
    const ref = await api(`git/ref/heads/${refPath(name)}`, 'GET', undefined, true);
    return ref ? validSHA(ref.object.sha) : null;
  };
  const productionHead = async () => (await headOf(branch)) ?? fail(503, 'GITHUB_BRANCH_UNAVAILABLE');
  // When only one side has new work, a read already has the complete revision.
  // A write must also move staging there. Truly diverged histories still need
  // GitHub's protected merge before either side can supply a common baseline.
  async function stagingHead(forWrite) {
    const production = await productionHead();
    const staging = await headOf(stagingBranch);
    if (!staging) {
      if (forWrite) await api('git/refs', 'POST', { ref: `refs/heads/${stagingBranch}`, sha: production });
      return production;
    }
    if (staging === production) return staging;
    const comparison = await api(`compare/${production}...${staging}`);
    if (comparison.status === 'ahead') return staging;
    if (comparison.status === 'behind') {
      if (forWrite) await api(`git/refs/heads/${refPath(stagingBranch)}`, 'PATCH', { sha: production, force: false });
      return production;
    }
    if (comparison.status !== 'diverged') fail(503, 'GITHUB_UNAVAILABLE');
    const merged = await api('merges', 'POST', { base: stagingBranch, head: production, commit_message: 'Merge website changes into pending publications' });
    return merged ? validSHA(merged.sha) : validSHA(await headOf(stagingBranch));
  }
  const writeBranch = stagingBranch ?? branch;
  async function currentHead() {
    if (!stagingBranch) return productionHead();
    return (await headOf(writeBranch)) ?? stagingHead(true);
  }
  const snapshotOf = async head => {
    const commit = await api(`git/commits/${head}`);
    return { head, tree: validSHA(commit.tree.sha) };
  };
  const reads = new Map();
  async function readFile(path, head) {
    if (!writablePath(path)) fail(503); validSHA(head);
    const key = `${head}:${path}`;
    if (!reads.has(key)) {
      const pending = readUncached(path, head);
      reads.set(key, pending);
      pending.catch(() => reads.delete(key));
    }
    return reads.get(key);
  }
  async function readUncached(path, head) {
      if (!writablePath(path)) fail(503); validSHA(head);
      const file = await api(`contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${head}`, 'GET', undefined, true, 'application/vnd.github.object+json');
      if (!file) return null;
      if (file.type !== 'file' && file.type !== 'blob') fail(409);
      const revision = validSHA(file.sha);
      if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > 8 * 1024 * 1024) fail(503);
      // Contents object media omits bytes above 1 MiB. Construct a fixed-repo
      // blob endpoint from the validated SHA; never follow download_url/git_url.
      const blob = file.encoding === 'none' ? await api(`git/blobs/${revision}`) : file;
      if (validSHA(blob.sha) !== revision || blob.encoding !== 'base64' || blob.size !== file.size || typeof blob.content !== 'string' || blob.content.length > 12 * 1024 * 1024) fail(503);
      const bytes = Buffer.from(blob.content, 'base64');
      if (bytes.length !== file.size) fail(503);
      return { revision, bytes };
  }
  return {
    publicOrigin,
    /** Publish everything waiting on the staging branch in one push. */
    async release() {
      if (!stagingBranch) return { released: false };
      const staging = await stagingHead(true), production = await productionHead();
      if (staging === production) return { released: false };
      await api(`git/refs/heads/${branchPath}`, 'PATCH', { sha: staging, force: false });
      return { released: true };
    },
    async readHead() { return stagingBranch ? stagingHead(false) : productionHead(); },
    async snapshot() {
      return snapshotOf(stagingBranch ? await stagingHead(true) : await productionHead());
    },
    read: readFile,
    async prepare(base, files) {
      validSHA(base.head); validSHA(base.tree);
      // Abort before creating blobs if an intervening branch edit is visible.
      if (await currentHead() !== base.head) fail(409, 'BRANCH_MOVED');
      const tree = [], revisions = {};
      // Bound GitHub writes while uploading independent blobs concurrently.
      for (const file of files) if (!writablePath(file.path)) fail(503);
      for (let offset = 0; offset < files.length; offset += 4) {
        const entries = await Promise.all(files.slice(offset, offset + 4).map(async file => {
          // A removal carries no bytes: its tree entry clears the path instead
          // of naming a blob, so one commit can delete while it writes.
          if (file.bytes === null) return { path: file.path, mode: '100644', type: 'blob', sha: null };
          const blob = await api('git/blobs', 'POST', { content: file.bytes.toString('base64'), encoding: 'base64' });
          revisions[file.path] = validSHA(blob.sha);
          return { path: file.path, mode: '100644', type: 'blob', sha: blob.sha };
        }));
        tree.push(...entries);
      }
      const newTree = await api('git/trees', 'POST', { base_tree: base.tree, tree });
      const identity = { name: 'Website Editor', email: 'editor@website.invalid' };
      const commit = await api('git/commits', 'POST', { message: 'Update website content', author: identity, committer: identity, parents: [base.head], tree: validSHA(newTree.sha) });
      return { base: base.head, commit: validSHA(commit.sha), revisions };
    },
    async apply(candidate) {
      validSHA(candidate.base); validSHA(candidate.commit);
      const head = await currentHead();
      if (head === candidate.commit) return;
      if (head !== candidate.base) {
        const comparison = await api(`compare/${candidate.commit}...${head}`);
        if (comparison.status === 'ahead' || comparison.status === 'identical') return;
        fail(409);
      }
      // A competing child of base cannot fast-forward to this candidate. Never
      // rebuild against a newer head; callers must read and reconfirm instead.
      await api(`git/refs/heads/${refPath(writeBranch)}`, 'PATCH', { sha: candidate.commit, force: false });
    },
  };
}
