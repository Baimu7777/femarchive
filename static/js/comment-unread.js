const day = 24 * 60 * 60 * 1000;
// Old count baselines cannot tell whether replies from the reported incident were read.
const legacyReviewStart = Date.parse('2026-11-29T00:00:00-08:00');

export function unreadReplyLabel(count, previousCount, latestTime, readTime, firstVisit, legacyBaseline = false) {
  if (readTime !== null) return latestTime > readTime ? '新回应' : '';

  const initialThreshold = firstVisit - day;
  const threshold = legacyBaseline ? Math.min(initialThreshold, legacyReviewStart) : initialThreshold;
  if (latestTime > threshold) return '新回应';

  const unread = count !== null && previousCount !== null ? count - previousCount : 0;
  return unread > 0 ? unread + ' 条新回应' : '';
}
