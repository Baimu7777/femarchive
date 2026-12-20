import { updateAnonymousAvatars } from './comment-avatars.js';
import {attachmentCloud, IMAGE_CDN} from './comment-image-path.js';
import {draftHint, LENGTH_HINT} from './comment-limits.js';

let guideNumber = 0;
const guides = new WeakMap();

function showCommentGuide(editor) {
  let guide = guides.get(editor);
  if (!guide?.isConnected) {
    guide = document.createElement('div');
    guide.className = 'comment-guide';
    const id = 'comment-guide-' + ++guideNumber;
    guide.innerHTML = `
      <span id="${id}" aria-live="polite"></span>
      <span id="${id}-images">最多 3 张图，每张不超过 2 MB。</span>
      <button type="button" aria-expanded="false" aria-controls="${id}-more">更多限制</button>
      <div id="${id}-more" hidden>
        <p>支持 JPG、PNG、WebP 和 GIF，每张不超过 1600 万像素。长边超过 1600 像素会缩小，动图只保留第一帧。</p>
        <p>同一 IP 每小时最多尝试上传 10 张图，全站每天最多处理 200 张。上传图片和发表评论需分别验证。</p>
        <p>同一浏览器每分钟最多提交 20 次，同一 IP 每 10 分钟最多提交 30 次。连续评论建议间隔 1 分钟。</p>
      </div>`;
    const button = guide.querySelector('button');
    const more = guide.lastElementChild;
    button.addEventListener('click', () => {
      more.hidden = !more.hidden;
      button.setAttribute('aria-expanded', String(!more.hidden));
      button.textContent = more.hidden ? '更多限制' : '收起说明';
    });
    editor.setAttribute('aria-describedby', [editor.getAttribute('aria-describedby'), id, id+'-images'].filter(Boolean).join(' '));
    editor.after(guide);
    guides.set(editor, guide);
  }
  const counter = editor.closest('.wl-panel')?.querySelector('.wl-text-number');
  const words = Number.parseInt(counter?.textContent, 10);
  const message = draftHint(editor.value, Number.isFinite(words) ? words : editor.value.length);
  const label = guide.firstElementChild;
  if (label.textContent !== message) {
    label.textContent = message;
    label.classList.toggle('is-long', message !== LENGTH_HINT);
  }
}

function monitorAttachments(root) {
  const selector = '.wl-content img, .comment-attachment img';
  const attempts = new WeakMap();
  function failed(image) {
    const src = image.getAttribute('src') || '';
    const attempt = attempts.get(image);
    if (attempt && src === attempt.backup) {
      if (image.hidden) return;
      image.hidden = true;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = '图片加载失败，点击重试';
      retry.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        retry.remove();
        attempts.delete(image);
        image.hidden = false;
        image.src = attempt.source;
      };
      image.after(retry);
      return;
    }
    if (!src.startsWith(IMAGE_CDN + '/')) return;
    const path = src.slice(IMAGE_CDN.length);
    if (!attachmentCloud(path)) return;
    const backup = '/api/comment-images?attachment=' + encodeURIComponent(path);
    attempts.set(image, {source:src, backup});
    image.src = backup;
  }
  function onError(event) {
    if (event.target.matches?.(selector)) failed(event.target);
  }
  // Error events do not bubble. Capture also covers later replies and previews.
  root.addEventListener('error', onError, true);
  for (const image of root.querySelectorAll(selector)) {
    if (image.complete && !image.naturalWidth) failed(image);
  }
  return () => root.removeEventListener('error', onError, true);
}

export function mountCommentControls(root, loginEntry) {
      const stopMonitoring = monitorAttachments(root);
      const onInput = event => {
        if (event.target.matches?.('textarea.wl-editor')) showCommentGuide(event.target);
      };
      root.addEventListener('input', onInput);
      let originalLogin;
      const simplifyControls = () => {
        const form = root.querySelector('.wl-comment');
        if (form?.parentElement && !form.parentElement.classList.contains('archive-comment-flow')) {
          form.parentElement.classList.add('archive-comment-flow');
        }
        for (const editor of root.querySelectorAll('.wl-comment textarea.wl-editor')) showCommentGuide(editor);
        updateAnonymousAvatars(root);
        for (const card of root.querySelectorAll('.wl-card')) {
          const content = card.querySelector(':scope > .wl-content');
          const reply = card.querySelector(':scope > .wl-head .wl-reply');
          if (content && reply) {
            let footer = content.querySelector(':scope > .wl-reply-footer');
            if (!footer) {
              footer = document.createElement('div');
              footer.className = 'wl-reply-footer';
              content.append(footer);
            }
            footer.append(reply);
          }
        }
        for (const item of root.querySelectorAll('li, button, [role="tab"]')) {
          if (item.textContent.trim() === '按热度') item.setAttribute('data-comment-hidden', '');
        }
        for (const button of root.querySelectorAll('button')) {
          const label = button.getAttribute('title') || button.getAttribute('aria-label') || button.textContent.trim();
          if (label === '预览' || label === 'Preview') button.setAttribute('data-comment-hidden', '');
          if (label === '登录' || label === 'Login') {
            originalLogin = button;
            button.setAttribute('data-comment-hidden', '');
          }
        }
        for (const link of root.querySelectorAll('a[title="Markdown Guide"]')) link.setAttribute('data-comment-hidden', '');
        if (loginEntry) loginEntry.hidden = !originalLogin || !root.contains(originalLogin);
      };
      loginEntry?.addEventListener('click', () => originalLogin?.click());
      const observer = new MutationObserver(simplifyControls);
      observer.observe(root, { childList: true, subtree: true, characterData: true });
      simplifyControls();
      return () => { observer.disconnect(); stopMonitoring(); root.removeEventListener('input', onInput); };
}
