// Waline's visible word count excludes attachments. The bridge limits the
// complete request as well, so the word count below is guidance, not a cap.
export const MAX_REQUEST_BYTES = 20_000;
export const MAX_REQUEST_UNITS = 16_000;
export const TOO_LARGE = '这条评论太长，请分段发表。';
export const LENGTH_HINT = '建议每条不超过 5500 字。';

export function commentSizeError(comment, raw) {
  if (typeof comment === 'string' && comment.length > 10_000) return TOO_LARGE;
  if (raw.length > MAX_REQUEST_UNITS || new TextEncoder().encode(raw).byteLength > MAX_REQUEST_BYTES) {
    return TOO_LARGE;
  }
  return '';
}

export function draftHint(text, words) {
  if (text.length < 3000) return LENGTH_HINT;
  // Warn even for punctuation, pasted links and emoji that Waline omits
  // from its word count. Leave the text editable in all cases.
  const draft = JSON.stringify(text);
  if (commentSizeError(text, draft)) return TOO_LARGE;
  if (words > 5500) return '已超过建议的 5500 字，可分段发表。';
  if (words >= 5000) return '接近 5500 字了，长文可分段发表。';
  if (text.length >= 9000 || new TextEncoder().encode(draft).byteLength >= 16500) {
    return '这条评论较长，建议分段发表。';
  }
  return LENGTH_HINT;
}
