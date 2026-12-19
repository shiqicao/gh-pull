const label = { APPROVED: 'approved', CHANGES_REQUESTED: 'requested changes', COMMENTED: 'reviewed' };
export function changes(pr, watch, viewer) {
  const messages = new Set();
  for (const e of pr.events) {
    if (
      !Number.isFinite(Date.parse(e.at)) ||
      !e.actor ||
      e.bot ||
      e.actor.toLowerCase() === viewer.toLowerCase() ||
      Date.parse(e.at) < (watch.seen ? Math.floor(watch.start / 1000) * 1000 : watch.start) ||
      watch.seen?.includes(e.id)
    )
      continue;
    const action =
      e.type === 'PullRequestReview'
        ? label[e.state]
        : {
            IssueComment: 'commented',
            Thread: 'opened a review thread',
            ClosedEvent: pr.state === 'MERGED' ? null : 'closed the PR',
            MergedEvent: 'merged the PR',
            ReadyForReviewEvent: 'marked ready for review',
          }[e.type];
    if (action) messages.add(`${e.actor} ${action}`);
  }
  if (watch.head && (pr.head !== watch.head || pr.ci !== watch.ci)) {
    if (pr.ci === 'SUCCESS') messages.add('Checks passed');
    if (['ERROR', 'FAILURE'].includes(pr.ci)) messages.add('Checks failed');
  }
  if (watch.mergeable && watch.mergeable !== 'CONFLICTING' && pr.mergeable === 'CONFLICTING')
    messages.add('Merge conflict appeared');
  return [...messages];
}
