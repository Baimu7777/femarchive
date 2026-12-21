export function commentMark(total) {
  if (!Number.isSafeInteger(total) || total <= 0) return '';
  var shown = total > 99 ? '99+' : String(total);
  var label = total + ' 条评论';
  return '<span class="lexicon-talk lexicon-talk--' + shown.length + '" title="' + label + '" aria-label="' + label + '">'
    + '<svg aria-hidden="true" viewBox="0 0 24 24" focusable="false"><path d="M12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 13.8214 2.48697 15.5291 3.33782 17L2.5 21.5L7 20.6622C8.47087 21.513 10.1786 22 12 22Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    + '<span class="lexicon-talk__count">' + shown + '</span></span>';
}

export function paintCommentMark(host, total) {
  host.querySelector('.lexicon-talk')?.remove();
  const html = commentMark(total);
  if (html) host.insertAdjacentHTML('beforeend', html);
}
