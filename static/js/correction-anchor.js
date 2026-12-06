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

export function locateQuote(body, quote) {
  if (!validQuote(quote)) return -1;
  let best = -1, bestScore = -1;
  for (let start = body.indexOf(quote.text); start !== -1; start = body.indexOf(quote.text, start + 1)) {
    const before = quote.before && body.slice(Math.max(0, start - quote.before.length), start) === quote.before;
    const after = quote.after && body.slice(start + quote.text.length).startsWith(quote.after);
    const score = Number(Boolean(before)) + Number(Boolean(after));
    if (score > bestScore) {
      bestScore = score;
      best = start;
    } else if (score === bestScore) best = -1;
  }
  return best;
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
  if (!/^\/(?:posts|lexicon|news)\/[a-z0-9-]+\/$/i.test(path)) return '/#feedback';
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

function rangeAt(root, start, length) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const end = start + length;
  let offset = 0, started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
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
      const offset = start.toString().length;
      selectedText = range.toString();
      selected = makeQuote(body.textContent, offset, offset + selectedText.length);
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
  window.addEventListener('scroll', selectionChanged, {passive:true,capture:true});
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
    const start = locateQuote(body.textContent, quote);
    const range = start >= 0 && rangeAt(body, start, quote.text.length);
    if (!range) {
      notice.textContent = '原文可能已修改，找不到这段引用：' + quote.text;
      notice.hidden = false;
      notice.scrollIntoView({block:'center'});
      return;
    }
    if (globalThis.CSS?.highlights && typeof Highlight === 'function') CSS.highlights.set('report-correction', new Highlight(range));
    else {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    range.startContainer.parentElement.scrollIntoView({block:'center'});
  }
  window.addEventListener('hashchange', jump);
  if (document.readyState === 'complete') jump();
  else window.addEventListener('load', jump, {once:true});
}
