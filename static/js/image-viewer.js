// Fit is relative to the space left below the controls, including after rotation.
export function fittedWidth(width, height, availableWidth, availableHeight) {
  if (!width || !height) return 0;
  return Math.min(width, availableWidth, availableHeight * width / height);
}

export function originalLink(value, base) {
  if (!value?.trim()) return '';
  try {
    const url = new URL(value, base);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Leave the link out if the original URL cannot be used. */ }
  return '';
}

// Generated previews keep the full-resolution asset in src, including for
// offline downloads. Authored <picture> choices still use the browser's pick.
export function viewerSources(image, anchor, base) {
  const original = image.dataset.responsiveOriginal !== undefined && originalLink(image.src, base);
  return {src: original || image.currentSrc || image.src, href: originalLink(anchor, base) || original || ''};
}

// A browser that cannot decode a preview, or a missing variant, can still
// display the original. Removing srcset makes this a one-time fallback.
export function retryOriginal(image) {
  if (image?.dataset?.responsiveOriginal === undefined || !image.srcset) return;
  image.removeAttribute('srcset');
  image.removeAttribute('sizes');
}

export function shouldOpen(event) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return false;
  return event.type === 'click' ? event.button === 0 : event.key === 'Enter' || event.key === ' ';
}

const pictures = ':is(.article-content, .lexicon-dialog__content, .wl-content, .comment-attachment) img';
const excluded = 'button, a.linkcard, a[download], .wl-avatar, .wl-emoji, [aria-hidden="true"], [contenteditable="true"]';

function mount(dialog) {
  if (!dialog?.showModal) return;
  const viewport = dialog.querySelector('.image-viewer__viewport');
  const picture = viewport.querySelector('img');
  const range = dialog.querySelector('input');
  const value = dialog.querySelector('output');
  const link = dialog.querySelector('a');
  let trigger, drag;

  function prepare(image) {
    if (!image.matches?.(pictures) || image.closest(excluded) || !image.naturalWidth) return;
    image.dataset.viewable = '';
    if (image.closest('a[href]')) return;
    image.tabIndex = 0;
    image.setAttribute('role', 'button');
    image.setAttribute('aria-haspopup', 'dialog');
    image.setAttribute('aria-label', image.alt ? '放大图片，' + image.alt : '放大图片');
  }
  // Also catch lazy pictures, comment attachments and term popups inserted after page load.
  document.addEventListener('load', event => prepare(event.target), true);
  document.querySelectorAll(pictures).forEach(prepare);

  function size() {
    if (!dialog.open || !picture.naturalWidth) return;
    const {clientWidth, clientHeight} = viewport;
    const width = fittedWidth(picture.naturalWidth, picture.naturalHeight, clientWidth, clientHeight);
    const scale = range.valueAsNumber / 100;
    picture.style.width = Math.floor(width * scale) + 'px';
    viewport.classList.toggle('can-pan', viewport.scrollWidth > clientWidth || viewport.scrollHeight > clientHeight);
  }

  function zoom(percent) {
    range.value = percent;
    value.value = range.value + '%';
    range.setAttribute('aria-valuetext', value.value);
    size();
  }

  function open(event) {
    if (!shouldOpen(event) || dialog.open) return;
    let image = event.target;
    if (event.type === 'keydown' && image.matches?.('a[href]') && !image.textContent.trim()) {
      image = image.querySelector('img:only-child');
    }
    if (!image?.matches?.(pictures) || image.closest(excluded) || !image.naturalWidth || image.hidden) return;
    const anchor = image.closest('a[href]');
    const {src, href} = viewerSources(image, anchor?.getAttribute('href'), document.baseURI);
    event.preventDefault();
    trigger = anchor || image;
    link.hidden = !href;
    if (href) link.href = href;
    picture.alt = image.alt;
    picture.src = src;
    dialog.showModal();
    document.documentElement.classList.add('viewing-image');
    zoom(100);
    viewport.scrollTo(0, 0);
  }

  document.addEventListener('click', open);
  document.addEventListener('keydown', open);
  picture.addEventListener('load', size);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(size).observe(viewport);
  else window.addEventListener('resize', size);
  range.addEventListener('input', () => zoom(range.value));
  dialog.querySelector('[data-fit]').addEventListener('click', () => {
    zoom(100);
    viewport.scrollTo(0, 0);
  });

  // Use native touch scrolling. Mouse users can also drag a magnified picture.
  picture.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'mouse' || event.button || !viewport.classList.contains('can-pan')) return;
    picture.setPointerCapture(event.pointerId);
    drag = { x: event.clientX + viewport.scrollLeft, y: event.clientY + viewport.scrollTop };
  });
  picture.addEventListener('pointermove', event => {
    if (drag && picture.hasPointerCapture(event.pointerId)) {
      viewport.scrollTo(drag.x - event.clientX, drag.y - event.clientY);
    }
  });
  picture.addEventListener('lostpointercapture', () => { drag = null; });
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target === dialog || event.target === viewport) dialog.close();
  });
  dialog.addEventListener('close', () => {
    document.documentElement.classList.remove('viewing-image');
    picture.removeAttribute('src');
    picture.style.removeProperty('width');
    link.removeAttribute('href');
    viewport.classList.remove('can-pan');
    if (trigger?.isConnected) trigger.focus({preventScroll: true});
    trigger = drag = null;
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('error', event => retryOriginal(event.target), true);
  document.querySelectorAll('img[data-responsive-original][srcset]').forEach(image => {
    if (image.complete && !image.naturalWidth) retryOriginal(image);
  });
  mount(document.querySelector('[data-image-viewer]'));
}
