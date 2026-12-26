const marker = '<!--archive-correction:v1:';
const hashPrefix = '#report-quote=';
const quoteLimit = 240;
const contextSize = 32;
const publicPath = value => typeof value === 'string' &&
  /^\/(?:[a-z0-9_%.-]+\/)*[a-z0-9_%.-]*$/i.test(value) && !value.includes('..') &&
  !/%(?:2f|5c|00|2e)/i.test(value) && value.length <= 300;

function validQuote(quote) {
  return quote && typeof quote.text === 'string' && quote.text.trim() && quote.text.length <= quoteLimit &&
    typeof quote.before === 'string' && quote.before.length <= contextSize &&
    typeof quote.after === 'string' && quote.after.length <= contextSize;
}

export function makeQuote(body, start, end) {
  const selected = body.slice(start, end);
  const text = selected.trim().slice(0, quoteLimit).replace(/[\uD800-\uDBFF]$/, '');
  if (!text) return null;
  start += selected.length - selected.trimStart().length;
  return {text, before:body.slice(Math.max(0, start - contextSize), start),
    after:body.slice(start + text.length, start + text.length + contextSize)};
}

export function locateQuoteRange(body, quote, appendix = '') {
  if (!validQuote(quote)) return null;
  const {text, before, after} = quote;
  // Old dialog reports sometimes include the related list in their trailing
  // context. It can confirm a match, but the selection must stay in the body.
  const source = body + appendix;
  if (!before.trim() || !after.trim()) {
    // With no boundary on one side, only an unchanged, unique passage is safe.
    const original = before + text + after;
    const exact = source.indexOf(original);
    const start = exact + before.length;
    if (exact < 0 || exact !== source.lastIndexOf(original) || start + text.length > body.length) return null;
    return {start, length:text.length};
  }

  // Check both boundaries even if the old spelling survives in another copy.
  let match = null;
  for (let left = body.indexOf(before); left >= 0; left = body.indexOf(before, left + 1)) {
    const start = left + before.length;
    const nearby = source.slice(start, start + quoteLimit + after.length);
    let length = nearby.indexOf(after);
    if (length < 0) continue;
    if (nearby.startsWith(text + after)) length = text.length;
    else if (length !== nearby.lastIndexOf(after)) return null;
    if (match || start + length > body.length || !nearby.slice(0, length).trim()) return null;
    match = {start, length};
  }
  return match;
}

export function locateQuote(body, quote) {
  return locateQuoteRange(body, quote)?.start ?? -1;
}

const validArea = area => area === 'title' || area === 'body';

function encodeQuote(quote) {
  return encodeURIComponent(JSON.stringify({text:quote.text, before:quote.before, after:quote.after,page:publicPath(quote.page)?quote.page:undefined,area:validArea(quote.area)?quote.area:undefined}));
}

function decodeQuote(value) {
  if (!value || value.length > 6000) return null;
  try {
    const quote = JSON.parse(decodeURIComponent(value));
    return validQuote(quote) ? {text:quote.text,before:quote.before,after:quote.after,...(publicPath(quote.page)?{page:quote.page}:{}),...(validArea(quote.area)?{area:quote.area}:{})} : null;
  } catch { return null; }
}

export function reportLink(path, quote) {
  if (validQuote(quote) && publicPath(quote.page)) return quote.page + hashPrefix + encodeQuote(quote);
  if (!/^\/(?:posts|lexicon|news|figures)\/[a-z0-9-]+\/$/i.test(path)) return '/#feedback';
  return validQuote(quote) ? path + hashPrefix + encodeQuote(quote) : path;
}

export function packReport(text, quote) {
  return validQuote(quote) ? marker + encodeQuote(quote) + '-->\n' + text : text;
}

export function unpackReport(original) {
  if (original.startsWith(marker)) {
    const end = original.indexOf('-->\n', marker.length);
    const quote = end > 0 ? decodeQuote(original.slice(marker.length, end)) : null;
    if (quote) return {text:original.slice(end + 4), quote};
  }
  return {text:original, quote:null};
}

// Copy feedback changes while the user is reading. Keep it out of both
// selection offsets and the DOM range used to highlight a saved report.
function questionButton(root) {
  const button = root.querySelector('.join-questions-copy');
  if (!button) return null;
  const before = document.createRange();
  before.selectNodeContents(root);
  before.setEndBefore(button);
  return {button, at:before.toString().length, size:button.textContent.length};
}

export function locateQuestionQuote(text, quote, at) {
  const current = locateQuoteRange(text, quote);
  if (current) return current;
  // Reconstruct the old context at the exact site of the button only.
  let found = null;
  for (const label of ['一键复制','已复制','请手动复制']) {
    const match = locateQuoteRange(text.slice(0, at) + label + text.slice(at), quote);
    if (!match) continue;
    if (match.start >= at + label.length) match.start -= label.length;
    else if (match.start + match.length > at) continue;
    if (found && (found.start !== match.start || found.length !== match.length)) return null;
    found = match;
  }
  return found;
}

function questionText(root, ui) {
  const text = root.textContent;
  return ui ? text.slice(0,ui.at) + text.slice(ui.at + ui.size) : text;
}

function rangeAt(root, start, length, ui) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const end = start + length;
  let offset = 0, started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (ui?.button.contains(node)) continue;
    const next = offset + node.length;
    if (!started && next > start) {
      range.setStart(node, start - offset);
      started = true;
    }
    if (started && next >= end) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset = next;
  }
  return null;
}

export function revealQuote(target) {
  for (let parent = target.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === 'DETAILS') parent.open = true;
  }
  target.scrollIntoView({block:'center'});
}

export function mountCorrectionSelection(articleBody, openReport) {
  const pageBody = document.body;
  const actions = document.createElement('div');
  actions.className = 'report-selection-action';
  actions.setAttribute('role', 'group');
  actions.setAttribute('aria-label', '选中文字操作');
  actions.hidden = true;
  const copy = document.createElement('button');
  const correction = document.createElement('button');
  copy.type = correction.type = 'button';
  copy.textContent = '复制';
  correction.textContent = '纠错';
  actions.append(copy, correction);
  document.body.append(actions);
  const notice = document.createElement('p');
  notice.className = 'report-location-notice';
  notice.hidden = true;
  notice.setAttribute('role', 'status');
  const main = document.querySelector('main');
  (main || pageBody).prepend(notice);
  let selected, selectedText, selectedEditor, frame;
  const selectionChanged = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const selection = window.getSelection();
      actions.hidden = true;
      selected = null;
      selectedText = '';
      copy.textContent = '复制';
      copy.removeAttribute('aria-label');
      if (!selection || selection.isCollapsed || !selection.rangeCount) return;
      const range = selection.getRangeAt(0);
      const containsRange = element => element?.contains(range.startContainer) && element.contains(range.endContainer);
      const startElement = range.startContainer.nodeType === Node.ELEMENT_NODE
        ? range.startContainer : range.startContainer.parentElement;
      const dialog = startElement?.closest('dialog[open]');
      if (dialog && !containsRange(dialog)) return;
      const dialogTitle = dialog?.querySelector('[data-lexicon-title]');
      const dialogContent = dialog?.querySelector('[data-lexicon-content]');
      const body = containsRange(dialogTitle) ? dialogTitle
        : containsRange(dialogContent) ? dialogContent
        : containsRange(articleBody) ? articleBody : dialog || pageBody;
      const selectable = node => {
        const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
        return body.contains(node) && !element?.closest('form, [contenteditable], [data-waline], #feedback, #report-problem');
      };
      if (!selectable(range.startContainer) || !selectable(range.endContainer)) return;
      const start = document.createRange();
      start.selectNodeContents(body);
      start.setEnd(range.startContainer, range.startOffset);
      const ui = questionButton(body);
      if (ui && range.intersectsNode(ui.button)) return;
      let offset = start.toString().length;
      if (ui && offset >= ui.at + ui.size) offset -= ui.size;
      selectedText = range.toString();
      const end = offset + selectedText.length;
      const related = body === dialogContent && body.querySelector('.publication-term-articles');
      const content = questionText(body, ui);
      const bodyEnd = related ? content.length - related.textContent.length : content.length;
      selected = makeQuote(end <= bodyEnd ? content.slice(0, bodyEnd) : content, offset, end);
      if (!selected) return;
      selectedEditor = dialog?.querySelector('[data-feedback-editor]');
      if (selectedEditor?.dataset.page) {
        selected.page = selectedEditor.dataset.page;
        if (body === dialogTitle) selected.area = 'title';
        if (body === dialogContent) selected.area = 'body';
      } else if (body === pageBody) selected.page = location.pathname;
      const host = dialog || pageBody;
      if (actions.parentElement !== host) host.append(actions);
      const rect = range.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) return;
      actions.style.left = Math.max(78, Math.min(window.innerWidth - 78, (rect.left + rect.right) / 2)) + 'px';
      actions.style.top = Math.max(96, rect.top - 8) + 'px';
      actions.hidden = false;
    });
  };
  document.addEventListener('selectionchange', selectionChanged);
  window.addEventListener('scroll', () => {
    // A normal scroll has no selection toolbar to reposition.
    if (selected || !actions.hidden) selectionChanged();
  }, {passive:true,capture:true});
  actions.addEventListener('pointerdown', event => event.preventDefault());
  copy.addEventListener('click', async () => {
    const text = selectedText;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      if (selectedText === text) copy.textContent = '已复制';
    } catch {
      if (selectedText === text) {
        copy.textContent = '请用系统复制';
        copy.setAttribute('aria-label', '无法直接复制，请使用系统复制');
      }
    }
  });
  correction.addEventListener('click', () => {
    if (!selected) return;
    openReport(selected, selectedEditor);
    actions.hidden = true;
    window.getSelection()?.removeAllRanges();
  });

  function jump() {
    globalThis.CSS?.highlights?.delete('report-correction');
    notice.hidden = true;
    if (!location.hash.startsWith(hashPrefix)) return;
    const quote = decodeQuote(location.hash.slice(hashPrefix.length));
    if (!quote) return;
    const targetArea = quote.area === 'title' ? document.querySelector('.article-hero__title')
      : quote.area === 'body' ? articleBody : null;
    const body = targetArea || (quote.page ? pageBody : articleBody || pageBody);
    const related = quote.area === 'body' && document.querySelector('.publication-term-articles');
    const ui = questionButton(body);
    const match = ui ? locateQuestionQuote(questionText(body, ui), quote, ui.at)
      : locateQuoteRange(body.textContent, quote, related?.textContent);
    const range = match && rangeAt(body, match.start, match.length, ui);
    if (!range) {
      notice.textContent = '原文可能已修改，找不到这段引用：' + quote.text;
      notice.hidden = false;
      notice.scrollIntoView({block:'center'});
      return;
    }
    revealQuote(range.startContainer.parentElement);
    if (globalThis.CSS?.highlights && typeof Highlight === 'function') CSS.highlights.set('report-correction', new Highlight(range));
    else {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }
  window.addEventListener('hashchange', jump);
  if (document.readyState === 'complete') jump();
  else window.addEventListener('load', jump, {once:true});
}
