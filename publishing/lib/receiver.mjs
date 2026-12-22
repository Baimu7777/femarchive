import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { fail, response, failure, uuid, sha, articlePath, imagePath, SECTIONS } from './errors.mjs';
import { validateArticle, assertNoPrivateValues, assertNoPrivateText, publicBody, readDocument, writeDocument, articleURL, articleFields } from './document.mjs';
import { containsUnlistedHost, libraryOrigin } from './public-hosts.mjs';
import { pageTermLinks } from './page-term-links.mjs';
import { legacyPostFields } from './legacy-post.mjs';
import { validExistingPostPath } from '../existing-posts.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const termRegistryPath = 'data/website-publication-terms.json';
const tagRegistryPath = 'data/website-publication-tags.json';
// The last public number handed out, per section and year. Numbers are never
// derived from how many files exist, so a deleted article's number is not
// given out again, and the file is written in the same commit as the article
// that takes the next one.
const slugRegistryPath = 'data/website-publication-slugs.json';
const SLUG_SECTIONS = { posts: '1', news: '2', figures: '3', 'group-affairs': '4' };
const yearOf = iso => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: '2-digit' }).format(new Date(iso));
export const validSlugRegistry = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(section => Object.hasOwn(SLUG_SECTIONS, section))
  && Object.values(value).every(years => years && typeof years === 'object' && !Array.isArray(years)
    && Object.entries(years).every(([year, last]) => /^\d{2}$/.test(year) && Number.isSafeInteger(last) && last >= 0 && last < 1_000_000));
/** YY + section digit + a sequence of at least three digits that simply grows
 *  past 999 rather than being cut. The year is the archive's first
 *  publication year (China time), never a news item's own date. */
export function allocateSlug(registry, section, date) {
  const year = yearOf(date), last = registry[section]?.[year] ?? 0, next = last + 1;
  return { slug: `${year}${SLUG_SECTIONS[section]}${String(next).padStart(3, '0')}`,
    registry: { ...registry, [section]: { ...(registry[section] ?? {}), [year]: next } } };
}
const slugRegistryBytes = registry => Buffer.from(`${JSON.stringify(registry, null, 2)}\n`);
// One confirmed batch, one commit: twenty articles plus both registries stay
// well inside a single tree and the request body limit below.
const MAX_BATCH_ITEMS = 20;
// Every image of one confirmed send is written in the same commit as the rest
// of that send's images, so twenty pictures no longer cost twenty trees,
// twenty commits and twenty updates of a branch that is released once. The
// body stays small enough for one function request; a heavier selection is
// split by the sender into as few groups as these bounds allow.
const MAX_BATCH_ASSETS = 20;
const MAX_BATCH_ASSET_BYTES = 4 * 1024 * 1024;
const validRegistryTags = value => Array.isArray(value) && value.length <= 1000 && value.every(tag => typeof tag === 'string' && tag.length > 0 && tag.length <= 100 && tag.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(tag)) && new Set(value).size === value.length;
let imageModule;
// Loaded on demand. A disabled receiver and every non-image operation must not
// depend on the native image module resolving in the deployment runtime; a
// module-scope import answers each request with a platform error instead of a
// generic 503.
async function imageProcessor() {
  if (!imageModule) { try { imageModule = (await import('sharp')).default; } catch { fail(503); } }
  return imageModule;
}
const canonical = value => JSON.stringify(value, Object.keys(value).sort());
async function limitedBody(request, limit) {
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) fail(413);
  if (!request.body) fail();
  const reader = request.body.getReader(), chunks = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); fail(413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  if (!size && limit > 0) fail();
  return Buffer.concat(chunks, size);
}
const validToken = token => typeof token === 'string' && /^[A-Za-z0-9_-]{32,256}$/.test(token);
export function privateForumHosts(origins, repository) {
  if (!Array.isArray(origins) || !origins.length) return null;
  try {
    const publicHost = new URL(repository.publicOrigin).hostname;
    return [...new Set(origins.map(origin => {
      const url = new URL(origin);
      if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin || url.hostname === publicHost) fail(503);
      // Local services share the loopback host, so an explicit port
      // distinguishes a private preview from the public site's own preview.
      const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      return loopback && url.port ? url.host : url.hostname;
    }))];
  } catch { return null; }
}
export function createReceiver({ token, repository, receipts, catalog, importedArticles = {}, importedPosts = {}, forumOrigins }) {
  const imports = importedPosts && typeof importedPosts === 'object' && !Array.isArray(importedPosts) ? Object.entries(importedPosts) : [];
  const validImports = Boolean(importedPosts) && typeof importedPosts === 'object' && !Array.isArray(importedPosts) && imports.length <= 500 && imports.every(([id, post]) => uuid(id) && post && validExistingPostPath(post.path) && sha(post.revision) && typeof post.title === 'string' && post.title.length <= 200 && !/[\r\n]/.test(post.title)
    && (post.section === undefined || ['posts', 'news'].includes(post.section)) && post.path.startsWith(`content/${post.section ?? 'posts'}/`)
    && (post.slug === undefined || /^\d{6,}$/.test(post.slug))) && new Set(imports.map(([, post]) => post.path)).size === imports.length;
  // A hand-written file is adopted only in the section it was registered in.
  const importedIn = (id, section) => Boolean(validImports) && Object.hasOwn(importedPosts, id) && (importedPosts[id].section ?? 'posts') === section;
  // Only the canonical library can rely on the built-in shared-domain policy alone.
  // Explicit settings are additive and must always pass validation.
  const forumHosts = !validToken(token) ? null
    : forumOrigins === undefined && repository?.publicOrigin === libraryOrigin ? []
    : privateForumHosts(forumOrigins, repository);
  const configured = validToken(token) && repository && receipts && catalog && Array.isArray(catalog.categories) && Array.isArray(catalog.sharedTags) && validImports && forumHosts;
  const managedPath = (id, section) => importedIn(id, section) ? importedPosts[id].path : articlePath(id, section);
  const expected = Buffer.from(`Bearer ${token}`);
  async function authenticate(request) {
    if (!configured) fail(503);
    const actual = Buffer.from(request.headers.get('authorization') ?? '');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) fail(401);
    // Node's server-side undici also emits sec-fetch-mode:cors; that header
    // alone does not establish browser provenance. Browsers supply site/dest.
    if (['origin', 'cookie', 'referer', 'sec-fetch-site', 'sec-fetch-dest', 'sec-fetch-user'].some(h => request.headers.has(h))) fail(403);
  }
  const readHead = async () => repository.readHead ? repository.readHead() : (await repository.snapshot()).head;
  async function managed(id, section, getHead = readHead) {
    let record = await receipts.getArticle(id);
    if (!record && importedIn(id, section)) {
      const post = importedPosts[id];
      const file = await repository.read(post.path, await getHead());
      if (!file || file.revision !== post.revision) fail(409, 'IMPORTED_POST_CHANGED');
      record = await receipts.saveArticle(id, { path: post.path });
    }
    // The administrator import registry only covers legacy lexicon articles.
    if (!record && (!section || section === 'lexicon') && Object.hasOwn(importedArticles, id)) {
      const revision = importedArticles[id];
      if (!sha(revision)) fail(503);
      const file = await repository.read(articlePath(id), await getHead());
      if (!file || file.revision !== revision) fail(409, 'IMPORTED_POST_CHANGED');
      record = await receipts.saveArticle(id, { path: articlePath(id) });
    }
    if (!record) fail(404);
    if (record.path !== managedPath(id, section)) fail(503);
    return record;
  }
  // A reviewed Git blob is already authorized for reading at this exact
  // path and revision. A GET must not adopt it for future writes or depend
  // on receipt storage. Later versions require an existing publication.
  async function readArticleFile(id, section, getHead) {
    if (!importedIn(id, section)) {
      await managed(id, section, getHead);
      return repository.read(managedPath(id, section), await getHead());
    }
    const post = importedPosts[id];
    const file = await repository.read(post.path, await getHead());
    if (file?.revision !== post.revision) {
      const record = await receipts.getArticle(id);
      if (!record) fail(409, 'IMPORTED_POST_CHANGED');
      if (record.path !== post.path) fail(503);
    }
    return file;
  }
  async function assetsFor(value) {
    const selected = [];
    for (const receipt of value.assets) {
      const record = await receipts.getAsset(receipt);
      if (!record) fail();
      if (!imagePath(record.path) || !sha(record.revision)) fail();
      selected.push(record);
    }
    return selected;
  }
  async function validateAssets(selected, head) {
    for (const record of selected) {
      const file = await repository.read(`static${record.path}`, head);
      if (!file || file.revision !== record.revision) fail(409, 'ASSET_MISSING');
    }
  }
  // Every published term's identifier appears in the term registry, so one
  // publication checks the same identifiers several times. Within one request
  // each is looked up once, sixteen at a time.
  const lookups = new Map();
  const isPrivate = id => { if (!lookups.has(id)) lookups.set(id, receipts.isPrivateIdentifier(id)); return lookups.get(id); };
  async function rejectPrivate(ids) {
    const list = [...ids];
    for (let index = 0; index < list.length; index += 16) if ((await Promise.all(list.slice(index, index + 16).map(isPrivate))).some(Boolean)) fail();
  }
  async function publicArtifacts(fields, forbidden) {
    // Include generated bytes because an update can preserve website-owned
    // front matter that was never present in the incoming draft.
    await rejectPrivate(assertNoPrivateText(fields, [...forbidden, ...forumHosts], containsUnlistedHost));
  }
  async function slugRegistry(head) {
    const file = await repository.read(slugRegistryPath, head);
    // Without the registry there is nothing to continue from, and starting
    // over at 001 would hand out numbers that are already public.
    if (!file) fail(409, 'SLUG_REGISTRY_INVALID');
    let registry;
    try { registry = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes)); } catch { fail(409, 'SLUG_REGISTRY_INVALID'); }
    if (!validSlugRegistry(registry)) fail(409, 'SLUG_REGISTRY_INVALID');
    return { registry, revision: file.revision };
  }
  const numbered = value => !value.articleId && Object.hasOwn(SLUG_SECTIONS, value.section ?? '');
  async function tagRegistry(head) {
    const file = await repository.read(tagRegistryPath, head);
    if (!file) return { tags: [], revision: null };
    // Outside the try: a refusal thrown inside it was caught by its own catch
    // and reported as an unreadable registry, hiding the size that refused it.
    if (file.bytes.length > 256 * 1024) fail(409, 'TAG_REGISTRY_FULL');
    let tags;
    try {
      tags = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes));
    } catch { fail(409, 'TAG_REGISTRY_INVALID'); }
    if (!validRegistryTags(tags)) fail(409, 'TAG_REGISTRY_INVALID');
    return { tags, revision: file.revision };
  }
  // A record may also carry the other names the entry is written about under,
  // so a mention of one links to it. A record without them stays byte-exact.
  const validAliases = value => Array.isArray(value) && value.length <= 20 && value.every(name => typeof name === 'string' && name.trim() && name.length <= 50 && !/[\u0000-\u001f\u007f]/.test(name)) && new Set(value).size === value.length;
  function normalizeTerms(terms, baseline = false, reason = 'TERM_REGISTRY_INVALID') {
    if (!Array.isArray(terms)) fail(409, reason);
    if (terms.length > 1000) fail(409, 'TERM_REGISTRY_FULL');
    const ids = new Set();
    return terms.map(term => {
      const shape = term && typeof term === 'object' && !Array.isArray(term) ? Object.keys(term).sort().join(',') : '';
      if (!['articleId,title,url', 'aliases,articleId,title,url'].includes(shape) || !uuid(term.articleId) || ids.has(term.articleId) || typeof term.title !== 'string' || !term.title.trim() || term.title.length > 300 || /[\u0000-\u001f\u007f]/.test(term.title) || typeof term.url !== 'string') fail(409, reason);
      if ('aliases' in term && !validAliases(term.aliases)) fail(409, reason);
      ids.add(term.articleId);
      const url = baseline && term.url.startsWith('/') ? articleURL(repository.publicOrigin, term.articleId, { url: term.url }) : term.url;
      if (!url.startsWith(`${repository.publicOrigin}/`)) fail(409, reason);
      const publicURL = articleURL(repository.publicOrigin, term.articleId, { url: url.slice(repository.publicOrigin.length) });
      if (publicURL !== url) fail(409, reason);
      return { articleId: term.articleId, title: term.title, ...(term.aliases?.length ? { aliases: [...term.aliases] } : {}), url };
    });
  }
  const termFields = term => [term.articleId, term.title, ...(term.aliases ?? []), term.url];
  function availableTerms(records) {
    const terms = new Map(normalizeTerms(catalog.terms ?? [], true).map(term => [term.articleId, term]));
    for (const term of records) terms.set(term.articleId, term);
    return [...terms.values()];
  }
  /** The term records this article's own body may link, its own left out. */
  const linkableTerms = (terms, articleId) => terms.filter(term => term.articleId !== articleId)
    .map(term => ({ names: [term.title, ...(term.aliases ?? [])], path: new URL(term.url).pathname }));
  // A legacy entry may choose any same-origin permalink. Use the known Hugo
  // section from the imports, catalog or current batch when one is available.
  const catalogLexicon = new Set((Array.isArray(catalog?.terms) ? catalog.terms : []).map(term => term?.articleId));
  const batchSections = new WeakMap();
  const sectionOf = term => batchSections.get(term) ?? importedPosts?.[term.articleId]?.section
    ?? (Object.hasOwn(importedArticles, term.articleId) || catalogLexicon.has(term.articleId) ? 'lexicon' : undefined);
  const pageMatchers = new WeakMap();
  async function publicationDocument(value, selected, terms, previous, plan, forbidden) {
    const body = publicBody(value.html, value.comments, selected.map(a => a.path), value.presentation, value.commentImages, linkableTerms(terms, plan.articleId), value.commentKinds ?? null, value.commentOrphans ?? null);
    const bytes = writeDocument(value, body, previous, plan), document = readDocument(bytes);
    const url = articleURL(repository.publicOrigin, plan.articleId, document.metadata, value.section);
    // A tag retained from a previous revision or text in a browser-linked
    // caption can add a destination that is absent from the Markdown bytes.
    const selfPath = value.section ? undefined : new URL(url).pathname;
    let matchPage = selfPath ? undefined : pageMatchers.get(terms);
    if (!matchPage) {
      matchPage = pageTermLinks(availableTerms(terms), repository.publicOrigin, selfPath, sectionOf);
      if (!selfPath) pageMatchers.set(terms, matchPage);
    }
    const targets = matchPage(document, url);
    await publicArtifacts([...targets].flatMap(termFields), forbidden);
    return { bytes, url };
  }
  async function termRegistry(head, checkWholeRegistry = true) {
    const file = await repository.read(termRegistryPath, head);
    if (!file) return { terms: [], revision: null };
    if (file.bytes.length > 512 * 1024) fail(409, 'TERM_REGISTRY_FULL');
    let terms;
    try {
      terms = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes));
    } catch { fail(409, 'TERM_REGISTRY_INVALID'); }
    const normalized = normalizeTerms(terms);
    if (checkWholeRegistry) await publicArtifacts(normalized.flatMap(termFields), []);
    return { terms: normalized, revision: file.revision };
  }
  function termsWith(terms, articleId, value, url) {
    const entry = { articleId, title: value.title, ...(value.aliases?.length ? { aliases: [...value.aliases] } : {}), url };
    batchSections.set(entry, value.section ?? 'lexicon');
    return [...terms.filter(term => term.articleId !== articleId), entry];
  }
  const termRegistryBytes = terms => Buffer.from(`${JSON.stringify(normalizeTerms(terms, false, 'TERM_RECORD_INVALID'), null, 2)}\n`);
  // A figure's page is not a lexicon term: her name in another article is
  // never turned into a link, and the forum's term list does not carry her.
  const untermed = section => section === 'posts' || section === 'group-affairs' || section === 'figures';
  function publicationTerms(value, registry, articleId, url) {
    if (untermed(value.section)) return null;
    return termRegistryBytes(termsWith(registry.terms, articleId, value, url));
  }
  function tagAdditions(value, registryTags, previous) {
    const metadata = previous ? readDocument(previous).metadata : {};
    const previousTags = Array.isArray(metadata.tags) ? metadata.tags.filter(tag => typeof tag === 'string') : [];
    const allowed = new Set([...catalog.sharedTags, ...registryTags, ...previousTags, ...(value.newTags ?? [])]);
    if (value.tags.some(tag => !allowed.has(tag))) fail();
    // A legacy caller does not own website tags. Declared additions only become
    // vocabulary when this publication actually writes the selected tag set.
    return !previous || value.replaceTags === true ? (value.newTags ?? []).filter(tag => !catalog.sharedTags.includes(tag) && !registryTags.includes(tag)) : [];
  }
  function tagRegistryBytes(tags) {
    if (!validRegistryTags(tags)) fail(409, 'TAG_RECORD_INVALID');
    return Buffer.from(`${JSON.stringify(tags, null, 2)}\n`);
  }
  function publicationTags(value, registry, previous) {
    const additions = tagAdditions(value, registry.tags, previous);
    if (!additions.length) return null;
    return tagRegistryBytes([...registry.tags, ...additions]);
  }
  async function finish(kind, key, plan, buildFiles) {
    const result = await receipts.getResult(kind, key);
    if (result) return result;
    let candidate = await receipts.getCandidate(kind, key);
    if (!candidate) candidate = await receipts.saveCandidate(kind, key, await repository.prepare(plan.base, await buildFiles()));
    if (candidate.base !== plan.base.head || !sha(candidate.revisions?.[plan.path])) fail(503);
    if (plan.tagRegistryDigest && !sha(candidate.revisions?.[tagRegistryPath])) fail(503);
    if (plan.termRegistryDigest && !sha(candidate.revisions?.[termRegistryPath])) fail(503);
    if (plan.slugRegistryDigest && !sha(candidate.revisions?.[slugRegistryPath])) fail(503);
    await repository.apply(candidate);
    if (kind === 'asset') {
      await receipts.saveAsset(plan.receipt, { path: plan.publicPath, revision: candidate.revisions[plan.path] });
      return receipts.saveResult(kind, key, { receipt: plan.receipt, path: plan.publicPath });
    }
    await receipts.saveArticle(plan.articleId, { path: plan.path });
    return receipts.saveResult(kind, key, { articleId: plan.articleId, revision: candidate.revisions[plan.path], url: plan.url });
  }
  async function finishBatch(key, plan, buildFiles) {
    const result = await receipts.getResult('publish', key);
    if (result) return result;
    let candidate = await receipts.getCandidate('publish', key);
    if (!candidate) candidate = await receipts.saveCandidate('publish', key, await repository.prepare(plan.base, await buildFiles()));
    if (candidate.base !== plan.base.head || plan.items.some(item => !sha(candidate.revisions?.[item.path]))) fail(503);
    if (plan.tagRegistryDigest && !sha(candidate.revisions?.[tagRegistryPath])) fail(503);
    if (plan.termRegistryDigest && !sha(candidate.revisions?.[termRegistryPath])) fail(503);
    if (plan.slugRegistryDigest && !sha(candidate.revisions?.[slugRegistryPath])) fail(503);
    await repository.apply(candidate);
    for (const item of plan.items) await receipts.saveArticle(item.articleId, { path: item.path });
    return receipts.saveResult('publish', key, { items: plan.items.map(item => ({ articleId: item.articleId, revision: candidate.revisions[item.path], url: item.url })) });
  }
  async function publish(request, key) {
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') ?? '')) fail();
    let value;
    try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await limitedBody(request, 512 * 1024))); }
    catch (error) { if (error.status) throw error; fail(); }
    validateArticle(value, catalog);
    const candidateIds = assertNoPrivateValues(value, [key, ...value.assets, ...forumHosts], containsUnlistedHost);
    if (value.articleId === key || value.assets.includes(value.articleId)) fail();
    // Unselected receipts and prior request keys remain private across all
    // persisted stages; candidate UUIDs come from the same reversible views.
    await rejectPrivate(candidateIds);
    const selected = await assetsFor(value);
    const fingerprint = digest(canonical(value));
    const plan = await receipts.reserve('publish', key, fingerprint, async () => {
      const articleId = value.articleId ?? randomUUID(), path = managedPath(articleId, value.section);
      if (value.articleId) await managed(articleId, value.section);
      const base = await repository.snapshot();
      const previous = await repository.read(path, base.head);
      if (value.articleId ? previous?.revision !== value.expectedRevision : previous !== null) fail(409, value.articleId ? 'ARTICLE_CHANGED' : 'ARTICLE_EXISTS');
      const terms = await termRegistry(base.head, !untermed(value.section));
      const registry = await tagRegistry(base.head), tagBytes = publicationTags(value, registry, previous?.bytes);
      await validateAssets(selected, base.head);
      const date = new Date().toISOString();
      const slugs = numbered(value) ? await slugRegistry(base.head) : null;
      const numberedAs = slugs ? allocateSlug(slugs.registry, value.section, date) : null;
      const allocated = { articleId, path, base, date, expectedRevision: value.expectedRevision ?? null, tagRegistryRevision: registry.revision, tagRegistryDigest: tagBytes ? digest(tagBytes) : null,
        ...(numberedAs ? { slug: numberedAs.slug, slugRegistryRevision: slugs.revision, slugRegistryDigest: digest(slugRegistryBytes(numberedAs.registry)) } : {}) };
      const { bytes, url } = await publicationDocument(value, selected, terms.terms, previous?.bytes, allocated, [key, ...value.assets]);
      const termBytes = publicationTerms(value, terms, articleId, url);
      await publicArtifacts([bytes.toString('utf8'), path, url, ...(tagBytes ? [tagBytes.toString('utf8')] : []), ...(termBytes ? [termBytes.toString('utf8')] : [])], [key, ...value.assets]);
      return { ...allocated, documentDigest: digest(bytes), url, termRegistryRevision: terms.revision, termRegistryDigest: termBytes ? digest(termBytes) : null };
    });
    if (!uuid(plan.articleId) || plan.path !== managedPath(plan.articleId, value.section)) fail(503);
    return finish('publish', key, plan, async () => {
      const previous = await repository.read(plan.path, plan.base.head);
      if (plan.expectedRevision ? previous?.revision !== plan.expectedRevision : previous !== null) fail(409, plan.expectedRevision ? 'ARTICLE_CHANGED' : 'ARTICLE_EXISTS');
      const terms = await termRegistry(plan.base.head, !untermed(value.section)), termBytes = Object.hasOwn(plan, 'termRegistryDigest') ? publicationTerms(value, terms, plan.articleId, plan.url) : null;
      if (Object.hasOwn(plan, 'termRegistryDigest') && (terms.revision !== plan.termRegistryRevision || (termBytes ? digest(termBytes) : null) !== plan.termRegistryDigest)) fail(409, 'TERM_REGISTRY_CHANGED');
      const registry = await tagRegistry(plan.base.head), tagBytes = publicationTags(value, registry, previous?.bytes);
      if (Object.hasOwn(plan, 'tagRegistryDigest')) {
        if (registry.revision !== plan.tagRegistryRevision || (tagBytes ? digest(tagBytes) : null) !== plan.tagRegistryDigest) fail(409, 'TAG_REGISTRY_CHANGED');
      } else if (tagBytes) fail(409, 'LEGACY_PLAN'); // Legacy plans may resume only without adding a new public file.
      await validateAssets(selected, plan.base.head);
      const { bytes } = await publicationDocument(value, selected, terms.terms, previous?.bytes, plan, [key, ...value.assets]);
      if (digest(bytes) !== plan.documentDigest) fail(409, 'DOCUMENT_CHANGED');
      let slugBytes = null;
      if (plan.slug) {
        const slugs = await slugRegistry(plan.base.head), numberedAs = allocateSlug(slugs.registry, value.section, plan.date);
        slugBytes = slugRegistryBytes(numberedAs.registry);
        if (slugs.revision !== plan.slugRegistryRevision || numberedAs.slug !== plan.slug || digest(slugBytes) !== plan.slugRegistryDigest) fail(409, 'SLUG_REGISTRY_CHANGED');
      }
      await publicArtifacts([bytes.toString('utf8'), plan.path, plan.url, ...(tagBytes ? [tagBytes.toString('utf8')] : []), ...(termBytes ? [termBytes.toString('utf8')] : [])], [key, ...value.assets]);
      return [{ path: plan.path, bytes }, ...(tagBytes ? [{ path: tagRegistryPath, bytes: tagBytes }] : []), ...(termBytes ? [{ path: termRegistryPath, bytes: termBytes }] : []), ...(slugBytes ? [{ path: slugRegistryPath, bytes: slugBytes }] : [])];
    });
  }
  // One confirmed batch becomes exactly one commit. Every article, the term
  // registry and the tag registry are written into a single tree, so twenty
  // items cost one tree, one commit and one branch update instead of twenty
  // of each, and `data/website-publication-terms.json` is rewritten once.
  async function publishBatch(request, key) {
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') ?? '')) fail();
    let envelope;
    try { envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await limitedBody(request, 2 * 1024 * 1024))); }
    catch (error) { if (error.status) throw error; fail(); }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) || Object.keys(envelope).sort().join(',') !== 'confirmed,items,version'
      || envelope.version !== 1 || envelope.confirmed !== true || !Array.isArray(envelope.items) || !envelope.items.length || envelope.items.length > MAX_BATCH_ITEMS) fail();
    const items = envelope.items;
    // Every receipt in the batch is private to every item: one article's body
    // must not carry another's, and none of them may carry the batch key.
    const batchReceipts = items.flatMap(item => Array.isArray(item?.assets) ? item.assets.filter(value => typeof value === 'string') : []);
    const forbidden = [key, ...batchReceipts];
    const prepared = [];
    for (const value of items) {
      validateArticle(value, catalog);
      const candidateIds = assertNoPrivateValues(value, [...forbidden, ...forumHosts], containsUnlistedHost);
      if (value.articleId === key || batchReceipts.includes(value.articleId)) fail();
      await rejectPrivate(candidateIds);
      prepared.push({ value, selected: await assetsFor(value) });
    }
    // Two items writing the same article would collapse into one tree entry,
    // and the second would silently replace the first.
    const checkWholeRegistry = items.some(item => !untermed(item.section));
    const targets = items.filter(item => item.articleId).map(item => item.articleId);
    if (new Set(targets).size !== targets.length) fail(409, 'DUPLICATE_ARTICLE');
    const fingerprint = digest(items.map(canonical).join('\u0000'));
    // Reserved in the same private namespace as a single publication, so
    // request keys stay one closed set and no extra private lookup appears.
    const plan = await receipts.reserve('publish', key, fingerprint, async () => {
      const base = await repository.snapshot(), date = new Date().toISOString();
      const terms = await termRegistry(base.head, checkWholeRegistry), registry = await tagRegistry(base.head);
      const slugs = prepared.some(({ value }) => numbered(value)) ? await slugRegistry(base.head) : null;
      let termList = terms.terms, tagList = registry.tags, slugList = slugs?.registry;
      const planned = [], documents = [];
      // Resolve independent update baselines in bounded groups. The repository
      // caches by immutable commit, so validation below reuses the same bytes.
      for (let offset = 0; offset < prepared.length; offset += 4) {
        await Promise.all(prepared.slice(offset, offset + 4).map(async ({ value, selected }) => {
          if (value.articleId) {
            await managed(value.articleId, value.section, () => base.head);
            await repository.read(managedPath(value.articleId, value.section), base.head);
          }
          await validateAssets(selected, base.head);
        }));
      }
      for (const [index, { value, selected }] of prepared.entries()) {
        const articleId = value.articleId ?? randomUUID(), path = managedPath(articleId, value.section);
        if (value.articleId) await managed(articleId, value.section, () => base.head);
        const previous = await repository.read(path, base.head);
        if (value.articleId ? previous?.revision !== value.expectedRevision : previous !== null) fail(409, value.articleId ? 'ARTICLE_CHANGED' : 'ARTICLE_EXISTS', index);
        tagList = [...tagList, ...tagAdditions(value, tagList, previous?.bytes)];
        await validateAssets(selected, base.head);
        let slug;
        // Numbers go out in the order of the batch, each after the last.
        if (numbered(value)) ({ slug, registry: slugList } = allocateSlug(slugList, value.section, date));
        const allocated = { articleId, path, date, expectedRevision: value.expectedRevision ?? null, ...(slug ? { slug } : {}) };
        const { bytes, url } = await publicationDocument(value, selected, termList, previous?.bytes, allocated, forbidden);
        if (!untermed(value.section)) termList = termsWith(termList, articleId, value, url);
        planned.push({ ...allocated, documentDigest: digest(bytes), url }); documents.push(bytes);
      }
      const tagBytes = tagList.length > registry.tags.length ? tagRegistryBytes(tagList) : null;
      const termBytes = termList === terms.terms ? null : termRegistryBytes(termList);
      await publicArtifacts([...documents.map(bytes => bytes.toString('utf8')), ...planned.flatMap(item => [item.path, item.url]),
        ...(tagBytes ? [tagBytes.toString('utf8')] : []), ...(termBytes ? [termBytes.toString('utf8')] : [])], forbidden);
      const slugBytes = slugs ? slugRegistryBytes(slugList) : null;
      return { base, date, items: planned,
        ...(slugs ? { slugRegistryRevision: slugs.revision, slugRegistryDigest: digest(slugBytes) } : {}),
        tagRegistryRevision: registry.revision, tagRegistryDigest: tagBytes ? digest(tagBytes) : null,
        termRegistryRevision: terms.revision, termRegistryDigest: termBytes ? digest(termBytes) : null };
    });
    if (!Array.isArray(plan.items) || plan.items.length !== items.length) fail(503);
    plan.items.forEach((item, index) => { if (!uuid(item.articleId) || item.path !== managedPath(item.articleId, items[index].section)) fail(503); });
    return finishBatch(key, plan, async () => {
      const terms = await termRegistry(plan.base.head, checkWholeRegistry), registry = await tagRegistry(plan.base.head);
      const slugs = plan.slugRegistryDigest ? await slugRegistry(plan.base.head) : null;
      let termList = terms.terms, tagList = registry.tags, slugList = slugs?.registry;
      const files = [];
      for (const [index, { value, selected }] of prepared.entries()) {
        const target = plan.items[index];
        const previous = await repository.read(target.path, plan.base.head);
        if (target.expectedRevision ? previous?.revision !== target.expectedRevision : previous !== null) fail(409, target.expectedRevision ? 'ARTICLE_CHANGED' : 'ARTICLE_EXISTS', index);
        if (numbered(value)) {
          if (!slugList) fail(409, 'SLUG_REGISTRY_CHANGED', index);
          let slug;
          ({ slug, registry: slugList } = allocateSlug(slugList, value.section, plan.date));
          if (slug !== target.slug) fail(409, 'SLUG_REGISTRY_CHANGED', index);
        }
        tagList = [...tagList, ...tagAdditions(value, tagList, previous?.bytes)];
        await validateAssets(selected, plan.base.head);
        const { bytes } = await publicationDocument(value, selected, termList, previous?.bytes, target, forbidden);
        if (digest(bytes) !== target.documentDigest) fail(409, 'DOCUMENT_CHANGED', index);
        if (!untermed(value.section)) termList = termsWith(termList, target.articleId, value, target.url);
        files.push({ path: target.path, bytes });
      }
      const tagBytes = tagList.length > registry.tags.length ? tagRegistryBytes(tagList) : null;
      const termBytes = termList === terms.terms ? null : termRegistryBytes(termList);
      if (registry.revision !== plan.tagRegistryRevision || (tagBytes ? digest(tagBytes) : null) !== plan.tagRegistryDigest) fail(409, 'TAG_REGISTRY_CHANGED');
      if (terms.revision !== plan.termRegistryRevision || (termBytes ? digest(termBytes) : null) !== plan.termRegistryDigest) fail(409, 'TERM_REGISTRY_CHANGED');
      const slugBytes = slugs ? slugRegistryBytes(slugList) : null;
      if (slugs && (slugs.revision !== plan.slugRegistryRevision || digest(slugBytes) !== plan.slugRegistryDigest)) fail(409, 'SLUG_REGISTRY_CHANGED');
      await publicArtifacts([...files.map(file => file.bytes.toString('utf8')), ...plan.items.flatMap(item => [item.path, item.url]),
        ...(tagBytes ? [tagBytes.toString('utf8')] : []), ...(termBytes ? [termBytes.toString('utf8')] : [])], forbidden);
      return [...files, ...(tagBytes ? [{ path: tagRegistryPath, bytes: tagBytes }] : []), ...(termBytes ? [{ path: termRegistryPath, bytes: termBytes }] : []), ...(slugBytes ? [{ path: slugRegistryPath, bytes: slugBytes }] : [])];
    });
  }
  async function processImage(bytes) {
    const image = await imageProcessor();
    try {
      const input = image(bytes, { limitInputPixels: 16_000_000, failOn: 'warning', animated: false });
      const metadata = await input.metadata();
      if (metadata.format !== 'webp' || (metadata.pages ?? 1) !== 1 || !metadata.width || !metadata.height || metadata.width * metadata.height > 16_000_000) fail();
      // sharp strips EXIF/XMP/ICC by default. Never use keepMetadata here.
      const processed = await input.rotate().webp({ quality: 85 }).toBuffer();
      if (processed.length > 4 * 1024 * 1024) fail(413);
      return processed;
    } catch (error) { if (error.status) throw error; fail(); }
  }
  async function asset(request, key) {
    if (request.headers.get('x-publishing-confirmed') !== '1' || request.headers.get('content-type')?.toLowerCase() !== 'image/webp') fail();
    const bytes = await limitedBody(request, 4 * 1024 * 1024);
    const processed = await processImage(bytes);
    const plan = await receipts.reserve('asset', key, digest(bytes), async () => {
      const receipt = randomUUID(), publicPath = `/images/articles/${randomUUID()}.webp`, path = `static${publicPath}`;
      await publicArtifacts([publicPath], [key, receipt]);
      const base = await repository.snapshot();
      if (await repository.read(path, base.head)) fail(409, 'ASSET_PATH_TAKEN');
      return { receipt, publicPath, path, base, imageDigest: digest(processed) };
    });
    if (!uuid(plan.receipt) || !imagePath(plan.publicPath) || plan.path !== `static${plan.publicPath}` || digest(processed) !== plan.imageDigest) fail(503);
    return finish('asset', key, plan, async () => [{ path: plan.path, bytes: processed }]);
  }
  /** Every image in one request, one commit. Each keeps its own request key,
   *  and that key's result is recorded too, so a later single upload of the
   *  same image is recognised instead of writing a second copy. */
  async function finishAssetBatch(key, plan, processed) {
    const result = await receipts.getResult('asset', key);
    if (result) return result;
    let candidate = await receipts.getCandidate('asset', key);
    if (!candidate) candidate = await receipts.saveCandidate('asset', key, await repository.prepare(plan.base, plan.items.map((item, index) => ({ path: item.path, bytes: processed[index] }))));
    if (candidate.base !== plan.base.head || plan.items.some(item => !sha(candidate.revisions?.[item.path]))) fail(503);
    await repository.apply(candidate);
    for (const item of plan.items) {
      await receipts.saveAsset(item.receipt, { path: item.publicPath, revision: candidate.revisions[item.path] });
      await receipts.saveResult('asset', item.requestKey, { receipt: item.receipt, path: item.publicPath });
    }
    return receipts.saveResult('asset', key, { images: plan.items.map(item => ({ receipt: item.receipt, path: item.publicPath })) });
  }
  async function assetBatch(request, key) {
    if (request.headers.get('x-publishing-confirmed') !== '1') fail();
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') ?? '')) fail();
    let envelope;
    try { envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await limitedBody(request, 6 * 1024 * 1024))); }
    catch (error) { if (error.status) throw error; fail(); }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) || Object.keys(envelope).sort().join(',') !== 'confirmed,images,version'
      || envelope.version !== 1 || envelope.confirmed !== true || !Array.isArray(envelope.images) || !envelope.images.length || envelope.images.length > MAX_BATCH_ASSETS) fail();
    const requested = envelope.images;
    if (requested.some(entry => !entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).sort().join(',') !== 'requestKey,webp'
      || !uuid(entry.requestKey) || entry.requestKey === key || typeof entry.webp !== 'string' || !entry.webp.length)) fail();
    if (new Set(requested.map(entry => entry.requestKey)).size !== requested.length) fail();
    const keys = requested.map(entry => entry.requestKey);
    const processed = [], fingerprints = [];
    let total = 0;
    for (const entry of requested) {
      const bytes = Buffer.from(entry.webp, 'base64');
      if (bytes.length < 12) fail();
      total += bytes.length;
      if (total > MAX_BATCH_ASSET_BYTES) fail(413);
      fingerprints.push(entry.requestKey + ':' + digest(bytes));
      processed.push(await processImage(bytes));
    }
    const plan = await receipts.reserve('asset', key, digest(fingerprints.join('\u0000')), async () => {
      const base = await repository.snapshot();
      const items = requested.map(entry => {
        const receipt = randomUUID(), publicPath = `/images/articles/${randomUUID()}.webp`;
        return { requestKey: entry.requestKey, receipt, publicPath, path: `static${publicPath}` };
      });
      await publicArtifacts(items.map(item => item.publicPath), [key, ...keys, ...items.map(item => item.receipt)]);
      for (const item of items) if (await repository.read(item.path, base.head)) fail(409, 'ASSET_PATH_TAKEN');
      return { base, items, imageDigests: processed.map(digest) };
    });
    if (!Array.isArray(plan.items) || plan.items.length !== requested.length || !Array.isArray(plan.imageDigests) || plan.imageDigests.length !== processed.length
      || plan.items.some((item, index) => !uuid(item.receipt) || !imagePath(item.publicPath) || item.path !== `static${item.publicPath}` || item.requestKey !== keys[index])
      || plan.imageDigests.some((value, index) => value !== digest(processed[index]))) fail(503);
    return finishAssetBatch(key, plan, processed);
  }
  /** Removing an article has the same shape as publishing one: the baseline is
   *  confirmed first, the file and its term record go in one commit, and the
   *  result is kept, so resending the same key answers without deleting twice. */
  async function remove(request, key) {
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') ?? '')) fail();
    let value;
    try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await limitedBody(request, 4096))); }
    catch (error) { if (error.status) throw error; fail(); }
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'articleId,confirmed,expectedRevision,section,version'
      || value.version !== 1 || value.confirmed !== true || !uuid(value.articleId) || value.articleId === key
      || !sha(value.expectedRevision) || !SECTIONS.includes(value.section)) fail();
    await rejectPrivate([value.articleId]);
    await managed(value.articleId, value.section);
    const removalPlan = async base => {
      const path = managedPath(value.articleId, value.section);
      const previous = await repository.read(path, base.head);
      if (!previous) fail(404);
      if (previous.revision !== value.expectedRevision) fail(409, 'ARTICLE_CHANGED');
      const terms = await termRegistry(base.head);
      const remaining = terms.terms.filter(term => term.articleId !== value.articleId);
      return { path, terms, termBytes: remaining.length === terms.terms.length ? null : termRegistryBytes(remaining) };
    };
    const plan = await receipts.reserve('publish', key, digest(canonical(value)), async () => {
      const base = await repository.snapshot();
      const { path, terms, termBytes } = await removalPlan(base);
      return { base, path, articleId: value.articleId, expectedRevision: value.expectedRevision, removal: true,
        termRegistryRevision: terms.revision, termRegistryDigest: termBytes ? digest(termBytes) : null };
    });
    if (plan.removal !== true || plan.articleId !== value.articleId || plan.path !== managedPath(value.articleId, value.section)) fail(503);
    const result = await receipts.getResult('publish', key);
    if (result) return result;
    let candidate = await receipts.getCandidate('publish', key);
    if (!candidate) {
      const { termBytes, terms } = await removalPlan(plan.base);
      if (terms.revision !== plan.termRegistryRevision || (termBytes ? digest(termBytes) : null) !== plan.termRegistryDigest) fail(409, 'TERM_REGISTRY_CHANGED');
      candidate = await receipts.saveCandidate('publish', key, await repository.prepare(plan.base,
        [{ path: plan.path, bytes: null }, ...(termBytes ? [{ path: termRegistryPath, bytes: termBytes }] : [])]));
    }
    if (candidate.base !== plan.base.head) fail(503);
    await repository.apply(candidate);
    return receipts.saveResult('publish', key, { articleId: plan.articleId, removed: true });
  }
  return async request => {
    try {
      await authenticate(request);
      const params = new URL(request.url).searchParams, operation = params.get('operation');
      const allowed = operation === 'article' ? ['operation', 'articleId', 'section'] : ['operation'];
      if ([...params.keys()].some(k => !allowed.includes(k) || params.getAll(k).length !== 1) || !['catalog', 'terms', 'term-titles', 'articles', 'article', 'check-receipts', 'asset', 'asset-batch', 'publish', 'publish-batch', 'delete', 'release'].includes(operation)) fail();
      if (request.method !== (['catalog', 'terms', 'term-titles', 'articles', 'article'].includes(operation) ? 'GET' : 'POST')) fail(405);
      if (operation === 'check-receipts') {
        if (request.headers.get('x-publishing-check') !== 'receipts') fail();
        // An empty POST may arrive with a zero-length stream instead of null.
        if (request.body) {
          try { await limitedBody(request, 0); } catch { fail(); }
        }
        await receipts.check();
        return response({ receipts: 'ok' });
      }
      // Keep all files in this read at the same revision, including unreleased
      // publications. A list with all public numbers needs no repository lookup.
      let head;
      const getHead = () => head ??= readHead();
      if (operation === 'release') return response(repository.release ? await repository.release() : { released: false });
      if (operation === 'articles') {
        const articles = [];
        for (const [articleId, post] of imports) {
          const section = post.section ?? 'posts';
          // The registry carries each file's title and public number, so the
          // list costs no read per file; an entry registered without them is
          // read as before.
          if (post.slug) { articles.push({ articleId, title: post.title, url: articleURL(repository.publicOrigin, articleId, { slug: post.slug }, section) }); continue; }
          const file = await repository.read(post.path, await getHead());
          if (!file) continue;
          const document = readDocument(file.bytes);
          articles.push({ articleId, title: typeof document.metadata.title === 'string' ? document.metadata.title : post.title, url: articleURL(repository.publicOrigin, articleId, document.metadata, section) });
        }
        await publicArtifacts(articles.flatMap(article => [article.title, article.url]), []);
        return response({ articles });
      }
      if (operation === 'terms' || operation === 'term-titles') {
        const registry = await termRegistry(await getHead(), operation === 'terms');
        const terms = availableTerms(registry.terms);
        if (operation === 'term-titles') {
          const titles = [...new Set(terms.map(term => term.title))];
          await publicArtifacts(titles, []);
          return response({ titles });
        }
        const publicTerms = terms.map(({ title, url }) => ({ title, url }));
        await publicArtifacts(publicTerms.flatMap(term => [term.title, term.url]), []);
        return response({ terms: publicTerms });
      }
      if (operation === 'catalog') {
        const registry = await tagRegistry(await getHead());
        const sharedTags = [...new Set([...catalog.sharedTags, ...registry.tags])];
        await publicArtifacts(sharedTags, []);
        return response({ categories: [...catalog.categories], sharedTags });
      }
      if (operation === 'article') {
        const id = params.get('articleId'), section = params.get('section') ?? 'lexicon'; if (!uuid(id) || !SECTIONS.includes(section)) fail();
        const file = await readArticleFile(id, section, getHead);
        if (!file) fail(404);
        const document = readDocument(file.bytes);
        const fields = importedIn(id, section) ? legacyPostFields(document, section, importedPosts[id], file.revision, repository.publicOrigin) ?? articleFields(document, section) : articleFields(document, section);
        return response({ articleId: id, revision: file.revision, url: articleURL(repository.publicOrigin, id, document.metadata, section), ...fields });
      }
      const key = request.headers.get('idempotency-key'); if (!uuid(key)) fail();
      if (operation === 'publish-batch') return response(await publishBatch(request, key));
      if (operation === 'asset-batch') return response(await assetBatch(request, key));
      if (operation === 'delete') return response(await remove(request, key));
      return response(operation === 'publish' ? await publish(request, key) : await asset(request, key));
    } catch (error) { return failure(error.status, error.reason, error.item); }
  };
}
