(() => {
  // One entry per visit. Direct links and new tabs start with the default list.
  const readers = new Map();
  const previous = history.state?.libraryBrowse;
  let saved = previous?.url === location.href ? previous : {};
  let pending = Number.isFinite(saved.y);
  let outgoing;

  function save() {
    if (!readers.size) return;
    const snapshot = { url: location.href, y: window.scrollY, anchor: outgoing };
    for (const [name, read] of readers) snapshot[name] = read();
    try {
      history.replaceState({ ...history.state, libraryBrowse: snapshot }, '');
      saved = snapshot;
    } catch {
      // Browsers can disable history writes during navigation.
    }
  }

  // The same article can also appear in another list on the homepage.
  // Keep its offset within the viewport, scoped to the list it came from.
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('a[href]');
    if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
    const to = new URL(link.href, location.href);
    if (to.origin !== location.origin || (to.pathname === location.pathname && to.search === location.search)) return;
    // Fixed navigation and overlays don't move with the list.
    const inList = link.closest('.publication-home-section, .publication-feeds, .archive-grid, .lexicon-list');
    outgoing = inList ? {
      id: link.closest('[id]')?.id,
      href: link.getAttribute('href'),
      top: link.getBoundingClientRect().top,
    } : undefined;
    save();
  });
  window.addEventListener('pagehide', save);

  function resumeRestore() {
    pending = saved.url === location.href && Number.isFinite(saved.y);
  }

  // Lists may arrive after pageshow, or move when recent comments load.
  // Never pull the reader back after they've started interacting again.
  function restore() {
    if (!pending) return;
    requestAnimationFrame(() => {
      if (!pending || saved.url !== location.href) return;
      const anchor = saved.anchor;
      let top = saved.y;
      if (anchor) {
        const links = anchor.id ? document.getElementById(anchor.id)?.querySelectorAll('a[href]') : document.links;
        const matches = Array.from(links || []).filter(a => a.getAttribute('href') === anchor.href && a.getClientRects().length);
        // Missing section or ambiguous target: keep the original scroll offset.
        if (matches.length === 1) top = window.scrollY + matches[0].getBoundingClientRect().top - anchor.top;
      }
      window.scrollTo({top, behavior: 'instant'});
    });
  }

  for (const name of ['pointerdown', 'touchstart', 'keydown', 'wheel', 'hashchange']) {
    window.addEventListener(name, () => { pending = false; outgoing = undefined; }, {passive: true});
  }
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      resumeRestore();
      outgoing = undefined;
    }
    restore();
  });

  window.libraryBrowse = {
    register(name, read) { readers.set(name, read); },
    get saved() { return saved; },
    restore,
    resumeRestore,
  };
})();
