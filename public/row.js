import { tooltip } from './tooltip.js';
import { hovercard } from './hovercard.js';
import { iconButton, formError } from './controls.js';
import { html, nothing, repeat } from './vendor/lit-html.js';
import { labels, reviewLabels, reviewStates, relativeTime, NAME_COLOR_COUNT, isOwn } from './model.js';
import { iconTemplate as icon, badge, githubUrl, usernameLink, repositoryLink, ageTint, copyFeedback, reviewerAvatar, authorHue } from './templates.js';

function rail(node, ctx) {
  const { chain, pr, localKids, missing, crossParent } = node, depth = chain.length;
  if (!node.parent && !node.children.length && !missing) return html`<div class="dependency-gutter" aria-hidden="true"></div>`;
  const x = level => 14 + level * 16;
  const stem = (level, top, height, extra = '') => html`<i class=${'stack-stem ' + extra} style=${`left:${x(level)-1}px;top:${top}%;height:${height}%`}></i>`;
  const tone = ['FAILURE', 'ERROR'].includes(pr.checks) ? 'failed' : ['PENDING', 'EXPECTED'].includes(pr.checks) ? 'running' : pr.review === 'APPROVED' ? 'ready' : pr.review === 'CHANGES_REQUESTED' ? 'failed' : pr.review === 'NONE' ? 'running' : 'review';
  return html`<div class="dependency-gutter" aria-hidden="true" ${authorHue(crossParent ? ctx.nameColors[crossParent.author.toLowerCase()] * 360 / NAME_COLOR_COUNT : undefined)}>
    ${chain.slice(0,-1).map((last,i) => last ? nothing : stem(i,0,100))}
    ${depth ? stem(Math.min(depth-1,2),0,chain.at(-1) ? 50 : 100) : nothing}
    ${depth && depth <= 2 ? html`<i class="stack-elbow" style=${`left:${x(depth-1)}px`}></i>` : nothing}
    ${localKids ? stem(Math.min(depth,2),50,50) : nothing}
    ${missing || crossParent ? stem(0,0,50,'dependency-external' + (crossParent ? ' stack-colored' : '')) : nothing}
    ${missing ? html`<i class="stack-open-circle"></i>` : nothing}
    <i class=${`dependency-dot ${tone}${pr.status === 'DRAFT' ? ' draft' : ''}`} style=${`left:${x(Math.min(depth,2))-6}px`}></i>
    ${depth > 2 ? html`<small>+${depth-2}</small>` : nothing}
  </div>`;
}
function dependency(node, ctx) {
  const chip = (pr, up) => {
    const group = labels[pr[ctx.groupBy]] ?? pr[ctx.groupBy];
    const tip = `${up ? 'Stacked on ' : ''}#${pr.number} by ${pr.author}${up ? '' : ' is stacked on this PR'}, in the ${group} group. Jump to it.`;
    return html`<button type="button" class="dependency-chip" @click=${() => ctx.jump(pr.id)} data-tooltip=${tip} aria-label=${tip}><span>${up ? '↑' : '↓'} #</span><span>${pr.number}</span><span class="stack-separator">·</span><span class="group-author" ${authorHue(ctx.nameColors[pr.author.toLowerCase()] * 360 / NAME_COLOR_COUNT)}>${pr.author}</span></button>`;
  };
  if (!node.missing && !node.crossParent && !node.crossKids.length) return nothing;
  const missing = node.missing, target = missing?.target, reason = missing?.reason;
  const ref = target ? '#' + target.number : node.pr.baseBranch;
  const amber = reason === 'closed' || reason === 'merged';
  const tip = amber ? `${ref} was ${reason}; this PR still targets its branch. Opens on GitHub.` : `${ref}${target?.author ? ' by '+target.author : ''} is ${reason}. Opens on GitHub.`;
  const repo = node.pr.repo.split('/').map(encodeURIComponent).join('/');
  const extra = node.crossKids.slice(2);
  return html`${node.crossParent ? chip(node.crossParent,true) : nothing}
    ${missing ? html`<a class=${'dependency-chip stack-missing' + (amber ? ' inactive' : '')} aria-label=${tip} data-tooltip=${tip} href=${`https://github.com/${repo}/${target ? 'pull/'+target.number : 'compare/'+encodeURIComponent(node.pr.baseBranch)}`} target="_blank" rel="noopener noreferrer">${target ? html`<span>↑ #</span><span>${target.number}</span>` : html`↑ ${ref}`} · ${reason}<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M9 3h4v4M13 3L7 9M11 9.5V13H3V5h3.5"/></svg></a>` : nothing}
    ${node.crossKids.slice(0,2).map(k => chip(k.pr,false))}
    ${extra.length ? html`<span class="stack-more" tabindex="0" data-tooltip=${extra.map(k => `#${k.pr.number} · ${k.pr.author}`).join(', ')}>+${extra.length} more</span>` : nothing}`;
}
function checkUrl(value, fallback) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol)) return url.href;
  } catch {}
  return fallback;
}
function checks(pr) {
  const pending = pr.checks === 'PENDING' && pr.checkCounts?.total > 0;
  const label = `${labels[pr.checks] ?? pr.checks}${pending ? ` · ${pr.checkCounts.passed}/${pr.checkCounts.total}` : ''}`;
  const symbol = { SUCCESS: 'check', FAILURE: 'cross', PENDING: 'clock' }[pr.checks] ?? 'dash';
  const content = html`${icon(symbol, 16)}<span class="sr-only">${label}</span>`;
  const failed = pr.checks === 'FAILURE' || pr.checks === 'ERROR' ? pr.failedChecks : null;
  const items = failed?.items ?? [];
  const hasFailures = items.length || failed?.total > 0;
  const fallbackUrl = githubUrl(pr.url, 'checks');
  const details = hasFailures
    ? html`<strong>${label}</strong><ul class="ci-failed-checks">${items.map(check => html`<li><a href=${checkUrl(check.url, fallbackUrl)} target="_blank" rel="noopener noreferrer" data-view-pr>${check.name.length > 80 ? `${check.name.slice(0, 79)}…` : check.name}<span class="sr-only"> (opens in a new tab)</span></a></li>`)}</ul>${failed.total > items.length ? html`<a href=${fallbackUrl} target="_blank" rel="noopener noreferrer" data-view-pr>+${failed.total - items.length} more<span class="sr-only"> (opens in a new tab)</span></a>` : failed.truncated ? html`<a href=${fallbackUrl} target="_blank" rel="noopener noreferrer" data-view-pr>More checks on GitHub<span class="sr-only"> (opens in a new tab)</span></a>` : nothing}`
    : `${label} · View checks (opens in a new tab)`;
  return githubUrl(pr.url) !== nothing
    ? html`<a class=${`ci-indicator ${pr.checks.toLowerCase()}`} href=${fallbackUrl} target="_blank" rel="noopener noreferrer" data-view-pr ${hasFailures ? hovercard(details) : tooltip(details)} aria-label=${`${label}: view checks for ${pr.title} (opens in a new tab)`}>${content}</a>`
    : html`<span class=${`ci-indicator ${pr.checks.toLowerCase()}`} data-tooltip=${label} aria-label=${label}>${content}</span>`;
}

function metadata(pr, ctx) {
  const age = relativeTime(pr.updatedAt), diff = `${pr.additions} additions, ${pr.deletions} deletions`;
  const threads = pr.reviewThreadCounts;
  const unresolved = threads ? threads.unresolved ?? threads.total - threads.resolved : 0;
  const excluded = threads ? threads.total - threads.resolved - unresolved : 0;
  const threadTitle = threads?.total > 0 ? `${unresolved} unresolved of ${threads.total} review threads`
    : threads || pr.commentCount === 0 ? 'No review threads'
    : threads === null ? 'Review thread counts unavailable' : 'Review thread counts loading';
  const commentTitle = `${threadTitle}${excluded > 0 ? `; ${excluded} unanswered author ${excluded === 1 ? 'thread' : 'threads'} excluded` : ''}; ${pr.commentCount ?? 0} total comments`;
  const threadCount = threads?.total > 0 ? html`<span class="comment-summary" aria-hidden="true"><span class="comment-bubble">${icon('comment', 16)}${unresolved > 0 ? html`<span class="comment-unresolved">${unresolved}</span>` : nothing}</span><span class="comment-total">${threads.total}</span></span>`
    : html`<span class="empty-value" aria-hidden="true">—</span>`;
  return html`<div class="meta">
    <span class="pr-ci">${checks(pr)}</span>
    <span class="pr-review">${pr.review !== 'NONE' ? badge(reviewLabels[pr.review] ?? pr.review, pr.review, pr.review === 'REVIEW_BYPASS_AVAILABLE' ? 'GitHub requires reviews for this branch, but your account can bypass branch protections.' : reviewLabels[pr.review]) : html`<span class="empty-value" aria-label="No review status">—</span>`}</span>
    <span class="diff-counts" data-tooltip=${diff} aria-label=${diff}><span class="additions">+${pr.additions}</span><span class="deletions">−${pr.deletions}</span></span>
    ${ctx.commentControl(pr, threadCount, commentTitle, Boolean(ctx.savingPull(pr.id)))}
    <time class="updated-time" ${ageTint(pr.updatedAt)} datetime=${pr.updatedAt} data-tooltip=${`Updated ${new Date(pr.updatedAt).toLocaleString()}`} aria-label=${`Updated ${age}`}><span class="age-content">${age === 'just now' ? 'now' : age.replace(/ ago$/, '')}</span></time>
  </div>`;
}

function reviewerList(pr, ctx) {
  const { nameColors, reviewControl, reviewerManager, savingPull, viewerLogin } = ctx;
  const order = { CHANGES_REQUESTED: 0, REQUESTED: 1, COMMENTED: 2, DISMISSED: 3, APPROVED: 4 };
  const sorted = [...(pr.reviewers ?? [])].sort((a, b) => (order[a.state] ?? 5) - (order[b.state] ?? 5) || a.name.localeCompare(b.name));
  const manage = isOwn(pr, viewerLogin) && ['OPEN', 'DRAFT'].includes(pr.status) && reviewerManager;
  const hasReviewers = sorted.length > 0 || pr.reviewersTruncated || manage;
  return html`<div class="reviewers" role=${hasReviewers ? 'group' : nothing} aria-label=${hasReviewers ? 'Reviewers' : nothing}>
    <div class="reviewer-avatars">${repeat(sorted, r => r.name, reviewer => {
      const description = reviewStates[reviewer.state]?.[0] ?? reviewer.state;
      const avatar = reviewerAvatar(reviewer.name, reviewer.state, nameColors[reviewer.name.toLowerCase()] * 360 / NAME_COLOR_COUNT, reviewer.kind, !reviewer.canRevoke);
      return html`<span class="reviewer" aria-label=${`${reviewer.name}: ${description}`} ${tooltip(html`<strong class="reviewer-tooltip-name group-author" ${authorHue(nameColors[reviewer.name.toLowerCase()] * 360 / NAME_COLOR_COUNT)}>${reviewer.name}</strong><span class=${`reviewer-tooltip-status reviewer-${reviewer.state.toLowerCase()}`}><i aria-hidden="true"></i>${description}</span>${reviewer.canRevoke ? html`<span class="reviewer-tooltip-hint" aria-hidden="true">Click for approval options</span>` : nothing}`)}>${reviewer.canRevoke ? reviewControl(pr, reviewer, avatar) : avatar}</span>`;
    })}</div>
    ${pr.reviewersTruncated && githubUrl(pr.url) !== nothing ? html`<a class="reviewers-more" href=${githubUrl(pr.url)} target="_blank" rel="noopener noreferrer" data-view-pr data-tooltip="View all reviewers on GitHub" aria-label="View all reviewers on GitHub">All ↗</a>` : nothing}
    ${manage ? reviewerManager(pr, Boolean(savingPull(pr.id))) : nothing}
  </div>`;
}

export function renderRow(node, gutter, ctx) {
  const { pr } = node;
  const { viewedStore, markViewed, viewerLogin, draftChanges, merges, titleEdits,
    render, focusTitleControl, createMergeAction, issuePopover, titleEditor, lifecycleControl, nameColors } = ctx;
  const hasUpdates = viewedStore.hasUpdates(pr), own = isOwn(pr, viewerLogin);
  const url = githubUrl(pr.url), hasUrl = url !== nothing;
  const author = name => usernameLink(name, 'badge author', nameColors[name.toLowerCase()] * 360 / NAME_COLOR_COUNT);
  const onOpen = event => {
    if (((event.type === 'click' && event.button === 0) || (event.type === 'auxclick' && event.button === 1)) && event.target.closest('a[data-view-pr][href]')) markViewed(pr);
  };
  const edit = () => {
    if (!titleEdits.has(pr.id)) titleEdits.set(pr.id, { value: pr.title, expectedTitle: pr.title, saving: false, error: '' });
    render(); focusTitleControl(pr.id, '.title-editor input');
  };
  const commitChange = viewedStore.commitChange(pr);
  const commitLabel = `${pr.commitCount} ${pr.commitCount === 1 ? 'commit' : 'commits'}`;
  const commitHint = commitChange === null ? 'View commits' : commitChange > 0 ? `Commit count increased by ${commitChange} since last viewed` : 'Head commit changed since last viewed';
  const filesKnown = Number.isInteger(pr.changedFiles) && pr.changedFiles >= 0;
  return html`${gutter ? rail(node, ctx) : nothing}
    <div class=${`pr-row${hasUpdates ? ' has-updates' : ''}`} data-pr-id=${pr.id} @click=${onOpen} @auxclick=${onOpen}>
      <div class="pr-content"><div class="title-line">
        ${node.parent ? html`<span class="sr-only">Merges into #${node.parent.pr.number}: ${node.parent.pr.title}</span>` : nothing}
        ${own && (['OPEN', 'DRAFT'].includes(pr.status) || pr.canReopen) ? lifecycleControl(pr, Boolean(ctx.savingPull(pr.id))) : badge(labels[pr.status], pr.status)}
        <div class="pr-identity">
          <a class="pr-reference" href=${url} target="_blank" rel="noopener noreferrer" data-view-pr data-tooltip=${`${pr.repo} #${pr.number}`} aria-label=${`${pr.repo} #${pr.number} (opens in a new tab)`}><span>${pr.repo.split('/').pop()}</span><span class="pr-number">#${pr.number}</span></a>
        </div>
        <div class="pr-title-cell">
          <div class="pr-title-heading"><a class="pr-title" href=${url} target="_blank" rel="noopener noreferrer" data-view-pr ${tooltip(html`<span class="title-tooltip-text">${pr.title}</span>`, { align: 'start' })} aria-label=${`${hasUpdates ? 'New updates: ' : ''}${pr.title} (opens in a new tab)`}>${pr.title}</a>
            ${hasUrl ? iconButton({ icon: 'copy', className: 'copy-link', title: 'Copy PR link', label: `Copy link to ${pr.title}`, copy: { text: url, success: 'PR link copied' } }) : nothing}
            ${own ? iconButton({ icon: 'edit', className: 'edit-title', title: 'Edit PR title', label: `Edit title of ${pr.title}`, disabled: Boolean(titleEdits.get(pr.id)?.saving || merges.get(pr.id)?.saving), onClick: edit }) : nothing}
            ${ctx.watch?.button(pr)}
            ${pr.hasConflicts ? createMergeAction(pr, hasUrl ? url : null) : nothing}
          </div>
          <div class="pr-branch-line">
            ${pr.branch ? html`<button class="branch-copy" type="button" data-tooltip=${`Copy branch name: ${pr.branch}`} aria-label=${`Copy branch name: ${pr.branch}`}
              ${copyFeedback(pr.branch, 'Branch name copied', `Copy branch name: ${pr.branch}`)}><span class="branch-name">${pr.branch}</span><span class="branch-copy-symbol" aria-hidden="true"><span class="copy-symbol">${icon('copy', 12)}</span><span class="copy-feedback-symbol" hidden></span></span></button>` : nothing}
            <span class="pr-change-links">${hasUrl ? html`<a class="pr-files" href=${githubUrl(pr.url, 'files')} target="_blank" rel="noopener noreferrer" data-view-pr data-tooltip=${gutter ? `View code changes: +${pr.additions} −${pr.deletions} (opens in a new tab)` : 'View code changes (opens in a new tab)'} aria-label=${`View code changes for ${pr.title}${filesKnown ? `, ${pr.changedFiles} ${pr.changedFiles === 1 ? 'file' : 'files'} changed` : ''} (opens in a new tab)`}>${filesKnown ? html`<span class="file-count">${pr.changedFiles}</span> ${pr.changedFiles === 1 ? 'file' : 'files'}` : 'files'}</a>` : nothing}
            ${hasUrl && Number.isInteger(pr.commitCount) ? html`<a class=${`pr-commits${commitChange !== null ? ' changed' : ''}`} href=${githubUrl(pr.url, 'commits')} target="_blank" rel="noopener noreferrer" data-view-pr data-tooltip=${commitHint} aria-label=${`${commitLabel}: ${commitHint} (opens in a new tab)`}>${commitLabel}${commitChange === null ? '' : commitChange > 0 ? ` (+${commitChange})` : ' ↻'}</a>` : nothing}</span>
          </div>
          ${ctx.groupBy !== 'author' ? html`<div class="pr-author">${author(pr.author)}</div>` : nothing}
          <div class="pr-extras">${dependency(node, ctx)}${pr.hasConflicts ? nothing : createMergeAction(pr, hasUrl ? url : null)}${issuePopover.button(pr)}${pr.labels.map(label => badge(label, 'label'))}</div>
        </div>
      </div>
      ${metadata(pr, ctx)}
      ${formError(merges.get(pr.id)?.error, 'draft-error')}${formError(draftChanges.get(pr.id)?.error, 'draft-error')}
      ${titleEdits.has(pr.id) && own ? titleEditor(pr) : nothing}<span class="sr-only" role="status"></span></div>
      ${reviewerList(pr, ctx)}
    </div>`;
}
