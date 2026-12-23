import { createWatch } from './watch.js';
import { loadPresets } from './quick-presets.js';
import { createCommentControls } from './comments.js';
import { installTooltips } from './tooltip.js';
import { createReviewerManager } from './reviewer-manager.js';
import { createSavedViews } from './saved-views.js';
import { createReviewCountsLoader } from './review-counts.js';
import { actionButton, formField, formError, formActions } from './controls.js';
import { html, render as renderTemplate, repeat, nothing } from './vendor/lit-html.js';
import { usernameLink, repositoryLink } from './templates.js';
import { renderRow } from './row.js';
import { stackIndex, stackRows } from './dependencies.js';
import { createPollingSchedule, createBackgroundRefresh, pendingPulls } from './polling.js';
import { createViewedStore, createGroupStateStore, createLatestRequest, mergePullPages, createMergedStore, createPendingChanges } from './state.js';
import { createConflictActions } from './conflicts.js';
import { createIssuePopover } from './issues.js';
import { createLifecycleControls } from './lifecycle.js';
import { createReviewControls } from './reviews.js';
import { element, icon, clipboardFeedback, observeStickyTop } from './ui.js';
import { assignNameColors, NAME_COLOR_COUNT, groupPulls, labels, isOwn, mergeLabels, mergeMethodLabels } from './model.js';
import { queryFromParams, queryPresets, setQueryPreset, normalizeQuery, queryError, matchesQueryState } from './query.js';

const $ = id => document.getElementById(id);
installTooltips();
window.addEventListener('pageshow', e => { if (e.persisted) void loadPresets(); });
observeStickyTop($('sticky-top'));
function showDashboard(visible) {
  $('settings').hidden = !visible;
  $('dashboard').hidden = !visible;
  $('dashboard-controls').hidden = !visible;
  $('summary').hidden = !visible;
}
const params = new URLSearchParams(location.search);
if ([...$('group').options].some(option => option.value === params.get('group'))) $('group').value = params.get('group');
let appliedQuery = queryFromParams(params);
if (!queryError(appliedQuery)) appliedQuery = normalizeQuery(appliedQuery);
let items = [], total = 0, cursor = null, more = false, limited = false, loading = false;
const groupState = createGroupStateStore({
  getItem: key => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
});
const pendingChanges = createPendingChanges();
const { commentChanges, titleEdits, draftChanges, merges, lifecycleChanges, reviewChanges, reviewerChanges } = pendingChanges;
let viewerLogin = '', queryEditor, savedViews;
const loads = createLatestRequest();
const mergedStore = createMergedStore();
const mergeSelections = new Map();
const polling = createPollingSchedule();
const issuePopover = createIssuePopover({ onClose: () => polling.invalidate() });
const conflictActions = createConflictActions(markViewed);
let loadedPages = 1;
let authenticated = false;
const backgroundRefresh = createBackgroundRefresh({
  state: {
    get items() { return items; }, set items(value) { items = value; },
    get total() { return total; }, set total(value) { total = value; },
    get authenticated() { return authenticated; }, get loading() { return loading; },
    get appliedQuery() { return appliedQuery; }, get queryReady() { return Boolean(queryEditor); },
  },
  polling, loads, mergedStore, apiFetch, responseError, savingPull, render, load, updateRefreshButton,
  onUpdate: text => { $('updated').textContent = text; },
});
const { scheduleMergeReadiness, cancelBackgroundRequests, poll, syncActivity } = backgroundRefresh;

const reviewCountsLoader = createReviewCountsLoader({
  async fetchCounts(id, signal) {
    const response = await apiFetch(`/api/pulls/review-counts?${new URLSearchParams({ id })}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]) });
    const data = await response.json();
    if (!response.ok) throw responseError(response, data, 'Could not load review counts.');
    return data;
  },
  onCounts(id, updatedAt, counts) {
    const pr = items.find(item => item.id === id);
    if (!pr || pr.updatedAt !== updatedAt || savingPull(id)) return;
    pr.reviewThreadCounts = counts;
    renderEditorRow(id);
  },
});

function apiFetch(url, options) { return fetch(url, options); }

function updateRefreshButton() {
  const busy = loading || backgroundRefresh.statusLoading;
  $('refresh').disabled = busy;
  const paused = document.hidden || !navigator.onLine;
  const seconds = Math.max(0, Math.ceil((polling.nextAt(pendingPulls(items).length > 0) - Date.now()) / 1000));
  $('refresh-countdown').textContent = busy ? '…' : paused ? 'Ⅱ' : String(seconds);
  const label = busy ? 'Refreshing…' : paused ? 'Refresh (auto refresh paused)' : `Refresh (auto refresh in ${seconds}s)`;
  $('refresh').dataset.tooltip = label;
  $('refresh').setAttribute('aria-label', label);
  $('refresh').setAttribute('aria-busy', String(busy));
}

function savingPull(id) { return pendingChanges.isSaving(id); }
function protectedPull(id) { return pendingChanges.isProtected(id) || issuePopover.pullId === id; }
function responseError(response, data, fallback) {
  const error = new Error(data.error || fallback);
  error.retryAfter = Number(response.headers.get('Retry-After')) || 0;
  return error;
}

const nameColorKey = 'gh-pull.name-colors.v1';
let nameColors = assignNameColors([]);
try { nameColors = assignNameColors([], JSON.parse(localStorage.getItem(nameColorKey))); } catch { /* Session colors still work if storage is unavailable. */ }
const viewedStore = createViewedStore({
  getItem: key => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
});

function updateSummary() {
  $('summary').textContent = `${items.length} loaded · ${total} total${loading ? ' · Loading…' : ''}${limited ? ' · GitHub search returns at most 1,000 results. Narrow your query to see more specific results.' : ''}`;
}

function markViewed(pr) {
  if (viewedStore.mark(pr)) render();
}

window.addEventListener('storage', event => {
  if (viewedStore.storageChanged(event.key)) render();
  if (groupState.storageChanged(event.key)) {
    for (const [key, { section }] of groupCache) section.open = groupState.isOpen(key);
  }
});

// Native details toggle events are queued; flush before a tab closes.
window.addEventListener('pagehide', () => {
  for (const [key, { section }] of groupCache) groupState.setOpen(key, section.open);
});

// Keep conflict resolution, merge availability, and app-access messaging together.
function createMergeAction(pr, prUrl) {
  if (pr.status !== 'OPEN' || !isOwn(pr, viewerLogin)) return nothing;
  if (pr.hasConflicts) return prUrl ? conflictActions.button(pr) : nothing;
  if (!pr.canMerge) return nothing;
  const methods = (pr.mergeMethods ?? [pr.mergeMethod]).filter(method => mergeLabels[method]);
  if (!methods.length) return nothing;
  if (!methods.includes(mergeSelections.get(pr.id))) mergeSelections.delete(pr.id);
  const selected = mergeSelections.get(pr.id) ?? (methods.includes(pr.mergeMethod) ? pr.mergeMethod : methods[0]);
  const disabled = Boolean(pendingChanges.isMergeBusy(pr.id));
  const tone = pr.mergeUnstable ? 'pending' : 'open';
  const warning = pr.mergeUnstable ? 'Checks are not all passing' : '';
  const controls = html`<span class=${`merge-controls${methods.length > 1 ? ' merge-split' : ''} ${tone}`}>
    ${actionButton({ className: `badge ${tone} merge-action`, label: `${mergeLabels[selected]} ${pr.repo} #${pr.number}${warning ? ': ' + warning : ''}`, title: warning || undefined, disabled,
      onClick: () => mergePull(pr, selected), content: merges.get(pr.id)?.saving ? 'Merging…' : `${warning ? '⚠ ' : ''}${mergeLabels[selected]}` })}
    ${methods.length > 1 ? html`<span class=${`merge-method-trigger ${tone}`}><select class="merge-method" data-tooltip="Merge method"
      aria-label=${`Merge method for ${pr.repo} #${pr.number}`} ?disabled=${disabled}
      @change=${event => { mergeSelections.set(pr.id, event.target.value); render(); }}>
      ${methods.map(method => html`<option value=${method} .selected=${method === selected}>${mergeMethodLabels[method]}</option>`)}
    </select></span>` : nothing}
  </span>`;
  return controls;
}

const changeMessages = {
  comment: { failure: 'Could not post the comment. Check GitHub before trying again.', timeout: 'Posting timed out. Check GitHub before trying again to avoid a duplicate comment.' },
  title: { failure: 'Could not update the title. Please retry.', timeout: 'The save timed out. Retry to check and save the title.' },
  reviewers: { failure: 'Could not update reviewers. Refresh to check the current requests.', timeout: 'Reviewer update timed out. Refresh to check whether it succeeded before retrying.' },
  status: { failure: 'Could not change the PR status. Please retry.', timeout: 'Status change timed out. Click the status badge to retry or refresh to check its status.' },
  merge: { failure: 'Merge failed. Refresh to check its status.', timeout: 'Merge timed out. Refresh to check whether GitHub merged it.' },
};

// All mutations share pending/error handling and mark only the confirmed version
// as read. Action callbacks handle the few differences in visible state and focus.
async function changePull(pr, changes, { action, input = {}, apply, message, onSuccess, onError, execute }) {
  const change = changes.get(pr.id) ?? {};
  if (savingPull(pr.id)) return;
  // An older read must not overwrite the mutation's confirmed result.
  loads.cancel(); loading = false;
  cancelBackgroundRequests(true);
  change.saving = true; change.error = '';
  reviewCountsLoader.clear();
  changes.set(pr.id, change); render();
  const messages = changeMessages[action] ?? changeMessages.status;
  try {
    const data = execute ? await execute() : await (async () => {
      const response = await apiFetch(`/api/pulls/${action}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: pr.id, ...input }), signal: AbortSignal.timeout(65_000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || messages.failure);
      return result;
    })();
    mergedStore.reconcile({ ...pr, ...data });
    apply(items.find(item => item.id === pr.id), data);
    changes.delete(pr.id); render();
    markViewed({ id: pr.id, updatedAt: data.updatedAt });
    $('summary').append(document.createTextNode(` · ${message}`));
    if (data.warning) { $('mutation-notice').textContent = data.warning; $('mutation-notice').hidden = false; }
    polling.invalidate();
    onSuccess?.();
  } catch (error) {
    change.saving = false;
    change.error = error.name === 'TimeoutError' ? messages.timeout : error.message;
    render(); onError?.();
  }
}

async function mergePull(pr, mergeMethod) {
  await changePull(pr, merges, {
    action: 'merge', input: { headOid: pr.headOid, mergeMethod, ...(pr.mergeUnstable && { allowUnstable: true }) },
    message: `Merged ${pr.repo} #${pr.number}`,
    onSuccess: () => { void load({ refresh: true, background: true }); },
    apply(current, data) {
      if (!current) return;
      Object.assign(current, data);
      items = items.map(item => mergedStore.reconcile(item));
      if (!matchesQueryState(current, appliedQuery)) {
        items = items.filter(item => item.id !== pr.id);
        total = Math.max(0, total - 1);
      }
    },
  });
}

async function changeDraftStatus(pr) {
  const toDraft = pr.status === 'OPEN';
  await changePull(pr, draftChanges, {
    action: toDraft ? 'draft' : 'ready',
    message: toDraft ? 'PR converted to draft' : 'PR ready for review',
    apply(current, data) {
      if (current) Object.assign(current, { status: data.status, updatedAt: data.updatedAt, review: data.review, canMerge: false, mergePending: !toDraft });
    },
    onSuccess: scheduleMergeReadiness,
  });
}

const lifecycleControls = createLifecycleControls({
  changes: lifecycleChanges, changeDraft: changeDraftStatus,
  onClose(id) { renderEditorRow(id); polling.invalidate(); },
  async submit(pr, draft, action) {
    await changePull(pr, lifecycleChanges, {
      action, input: action === 'close' ? { comment: draft.value } : {},
      message: action === 'close' ? 'Pull request closed' : 'Pull request reopened',
      apply(current, data) {
        mergedStore.confirm(data);
        if (current) Object.assign(current, data);
        items = items.map(item => mergedStore.reconcile(item));
        if (current && !matchesQueryState(current, appliedQuery)) {
          items = items.filter(item => item.id !== current.id); total = Math.max(0, total - 1);
        }
      },
      onSuccess() { lifecycleControls.reset(); scheduleMergeReadiness(); void load({ refresh: true, background: true }); },
      onError: lifecycleControls.recover,
    });
  },
});

const commentControls = createCommentControls({
  changes: commentChanges,
  onClose(id) { renderEditorRow(id); polling.invalidate(); },
  async submit(pr, draft) {
    await changePull(pr, commentChanges, {
      action: 'comment', input: { body: draft.value.trim() }, message: `Comment posted to ${pr.repo} #${pr.number}.`,
      apply(current, data) { if (current) Object.assign(current, data); },
      onSuccess() { commentControls.reset(); focusTitleControl(pr.id, '.comment-count'); },
      onError: commentControls.recover,
    });
  },
});

const reviewControls = createReviewControls({
  changes: reviewChanges,
  onClose(id) { renderEditorRow(id); polling.invalidate(); },
  async submit(pr, draft) {
    await changePull(pr, reviewChanges, {
      action: 'revoke', input: { reviewId: draft.reviewId, message: draft.value.trim() },
      message: 'Approval revoked',
      apply(current, data) { if (current) Object.assign(current, data); },
      onSuccess: () => { reviewControls.reset(); focusTitleControl(pr.id, '.pr-title'); scheduleMergeReadiness(); void load({ refresh: true, background: true }); },
      onError: reviewControls.recover,
    });
  },
});

const reviewerManager = createReviewerManager({
  changes: reviewerChanges,
  renderName(name) {
    if (nameColors[name.toLowerCase()] === undefined) {
      nameColors = assignNameColors([name], nameColors);
      try { localStorage.setItem(nameColorKey, JSON.stringify(nameColors)); } catch { /* Keep session colors. */ }
    }
    return usernameLink(name, 'badge author', nameColors[name.toLowerCase()] * 360 / NAME_COLOR_COUNT);
  },
  onClose(id) { renderEditorRow(id); polling.invalidate(); },
  async search(id, query, signal) {
    const response = await apiFetch(`/api/pulls/reviewers?${new URLSearchParams({ id, q: query })}`, { signal });
    const data = await response.json();
    if (!response.ok) throw responseError(response, data, 'Could not search reviewers.');
    return data;
  },
  async submit(pr, pending) {
    await changePull(pr, reviewerChanges, {
      action: 'reviewers', message: 'Reviewers updated',
      async execute() {
        let data;
        for (const [key, input] of [...pending]) {
          const response = await apiFetch('/api/pulls/reviewers', {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: pr.id, action: input.action, name: input.name, kind: input.kind }),
            signal: AbortSignal.timeout(65_000),
          });
          data = await response.json();
          if (!response.ok) throw new Error(data.error || 'Could not update reviewers.');
          // Keep confirmed changes if a later request fails; retry only the remainder.
          const current = items.find(item => item.id === pr.id);
          if (current) Object.assign(current, mergedStore.reconcile({ ...current, ...data }));
          pending.delete(key);
        }
        return data;
      },
      apply(current, data) { if (current) Object.assign(current, data); },
      onSuccess() { reviewerManager.reset(); focusTitleControl(pr.id, '.reviewer-manage'); scheduleMergeReadiness(); },
      onError: reviewerManager.recover,
    });
  },
});

function focusTitleControl(id, selector) {
  [...$('results').querySelectorAll('.pr-row')].find(row => row.dataset.prId === id)?.querySelector(selector)?.focus();
}

function titleEditor(pr) {
  const draft = titleEdits.get(pr.id);
  const close = () => {
    if (draft.saving) return;
    titleEdits.delete(pr.id); render(); focusTitleControl(pr.id, '.edit-title'); polling.invalidate();
  };
  const submit = async event => {
    event.preventDefault();
    if (draft.saving || !draft.value.trim() || draft.value.trim() === draft.expectedTitle) return;
    await changePull(pr, titleEdits, {
      action: 'title', input: { title: draft.value.trim(), expectedTitle: draft.expectedTitle }, message: 'Title updated',
      apply(current, data) { if (current) Object.assign(current, { title: data.title, updatedAt: data.updatedAt }); },
      onSuccess: () => focusTitleControl(pr.id, '.edit-title'),
      onError: () => focusTitleControl(pr.id, '.title-editor input'),
    });
  };
  return html`<form class="title-editor" aria-label=${`Edit title of ${pr.repo} #${pr.number}`} @submit=${submit}
    @keydown=${event => { if (event.key === 'Escape') { event.preventDefault(); close(); } }}>
    ${formField({ label: 'Pull request title', value: draft.value, maxLength: 256, disabled: draft.saving,
      onInput: value => { draft.value = value; renderEditorRow(pr.id); } })}
    ${formActions({ saving: draft.saving, disabled: !draft.value.trim() || draft.value.trim() === draft.expectedTitle,
      submitLabel: 'Save', pendingLabel: 'Saving…', onCancel: close })}
    ${formError(draft.error, 'title-error')}
  </form>`;
}

// Row containers survive regrouping; Lit owns and diffs everything inside.
const rowElements = new Map();
const groupCache = new Map();
let indexedItems, index, highlightedKey, flashTimer, flashing;
function highlight(key) {
  highlightedKey = key;
  for (const { entry, node } of rowElements.values()) entry.classList.toggle('stack-lit', !!node.highlight && node.stackKey === key);
}
for (const type of ['pointerover', 'focusin', 'pointerout', 'focusout']) $('results').addEventListener(type, event => {
  const target = type.endsWith('out') ? event.relatedTarget : event.target;
  const row = target?.closest?.('.dependency-node');
  const key = row?.dataset.stackKey;
  if (highlightedKey !== key) highlight(key);
});
function jump(id) {
  const entry = rowElements.get(id)?.entry;
  if (!entry?.isConnected) return;
  entry.closest('details').open = true;
  entry.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  entry.querySelector('.pr-title')?.focus({ preventScroll: true });
  clearTimeout(flashTimer); flashing?.classList.remove('stack-flash');
  flashing = entry; entry.classList.add('stack-flash');
  flashTimer = setTimeout(() => { entry.classList.remove('stack-flash'); flashing = null; }, 1600);
}
const watch = createWatch({ render, jumpTo(pr) {
  if (rowElements.has(pr.id)) { jump(pr.id); return; }
  // A notification must not replace the current query or persist new filters.
  window.open(`https://github.com/${pr.repo.split('/').map(encodeURIComponent).join('/')}/pull/${encodeURIComponent(pr.number)}`, '_blank', 'noopener,noreferrer');
}, row: id => rowElements.get(id)?.entry });
const rowContext = () => ({ watch, jump, groupBy: $('group').value, viewedStore, markViewed, viewerLogin, draftChanges, merges, titleEdits,
  changeDraftStatus, render, focusTitleControl, createMergeAction, issuePopover, titleEditor, commentControl: commentControls.button, reviewControl: reviewControls.button, reviewerManager: reviewerManager.button, lifecycleControl: lifecycleControls.button, savingPull, nameColors });
function renderEditorRow(id) {
  const row = rowElements.get(id);
  if (row) renderTemplate(renderRow(row.node, row.gutter, rowContext()), row.entry);
}


// Keep retained nodes mounted; moving a node only when its order changes also
// preserves browser-managed focus and popover state on ordinary refreshes.
function place(parent, child, before) {
  if (child === before) return;
  if (child.parentElement === parent && parent.moveBefore) parent.moveBefore(child, before);
  else {
    const focused = child.contains(document.activeElement) ? document.activeElement : null;
    const selection = focused && typeof focused.selectionStart === 'number'
      ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
    parent.insertBefore(child, before);
    focused?.focus({ preventScroll: true });
    if (selection) focused.setSelectionRange(...selection);
  }
}

function render() {
  if (indexedItems !== items) { index = stackIndex(items); indexedItems = items; }
  const gutter = [...index.values()].some(n => n.parent || n.missing) ? 64 : 0;
  document.querySelector('.pr-column-header').classList.toggle('with-stack-gutter', !!gutter);
  const { count, groups } = groupPulls(items, { group: $('group').value, sort: ['review', 'updated', 'created', 'oldest'].includes($('sort').value) ? $('sort').value : 'query' });
  updateSummary();
  const focused = document.activeElement;
  const selection = typeof focused?.selectionStart === 'number' ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
  const results = $('results'), activeGroups = new Set(), activeRows = new Set();
  let nextSection = results.firstElementChild;
  const ctx = rowContext();
  for (const [name, prs] of groups) {
    const key = `${$('group').value}:${name}`;
    activeGroups.add(key);
    let group = groupCache.get(key);
    if (!group) {
      const section = element('details', undefined, 'pr-group');
      section.open = groupState.isOpen(key);
      section.addEventListener('toggle', () => {
        if (section.isConnected) groupState.setOpen(key, section.open);
      });
      const heading = element('summary'), list = element('ul', undefined, 'pr-list');
      section.append(heading, list);
      group = { section, heading, list };
      groupCache.set(key, group);
    }
    const { section, heading, list } = group;
    place(results, section, nextSection);
    nextSection = section.nextElementSibling;
    renderTemplate(html`${$('group').value === 'repo' ? repositoryLink(name)
      : $('group').value === 'author' ? usernameLink(name, 'group-author', nameColors[name.toLowerCase()] * 360 / NAME_COLOR_COUNT) : labels[name] ?? name} <span class="group-count">(${prs.length})</span>`, heading);
    list.classList.toggle('has-dependency-lanes', !!gutter);
    const entries = stackRows(prs, index).map(node => {
      const entry = rowElements.get(node.pr.id)?.entry ?? element('li', undefined, 'dependency-node');
      entry.classList.toggle('watch-unseen', watch.unseen.has(node.pr.id));
      entry.dataset.stackKey = node.stackKey;
      entry.classList.toggle('stack-lit', !!node.highlight && node.stackKey === highlightedKey);
      rowElements.set(node.pr.id, { entry, node, gutter });
      activeRows.add(node.pr.id);
      renderTemplate(renderRow(node, gutter, ctx), entry);
      return { id: node.pr.id, entry };
    });
    renderTemplate(repeat(entries, row => row.id, row => row.entry), list);
  }
  for (const [id, { entry }] of rowElements) if (!activeRows.has(id)) {
    renderTemplate(nothing, entry); entry.remove(); rowElements.delete(id);
  }
  for (const [key, group] of groupCache) if (!activeGroups.has(key)) {
    group.section.remove(); groupCache.delete(key);
  }
  if (issuePopover.isOpen && !activeRows.has(issuePopover.pullId)) issuePopover.close();
  if (focused?.isConnected && document.activeElement !== focused) {
    focused.focus({ preventScroll: true });
    if (selection) focused.setSelectionRange(...selection);
  }
  if (conflictActions.popover.isOpen && !document.querySelector('.conflict-action[aria-expanded="true"]')) conflictActions.popover.close();
  conflictActions.popover.reposition();
  watch.reconcile(); issuePopover.reposition();
  commentControls.reconcile(activeRows); reviewerManager.reconcile(activeRows, items); reviewControls.reconcile(activeRows); lifecycleControls.reconcile(activeRows);
  results.querySelector('.empty')?.remove();
  if (!count && !loading) results.append(element('p', 'No pull requests found for this query.', 'empty'));
  results.setAttribute('aria-busy', String(loading));
  reviewCountsLoader.update(items.filter(pr => !savingPull(pr.id)), viewerLogin);
  $('more').hidden = !more; $('more').disabled = loading;
  updateRefreshButton();
}

async function resolveParents(params, request, viewer) {
  try {
    const res = await apiFetch(`/api/pulls?${params}`, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(35000)]) });
    if (!res.ok) return;
    const data = await res.json();
    if (!loads.isCurrent(request) || viewer !== viewerLogin || data.viewer !== viewer) return;
    const byId = new Map(data.items.map(p => [p.id,p]));
    items = items.map(p => byId.get(p.id)?.baseBranch === p.baseBranch && byId.has(p.id) ? mergedStore.reconcile({ ...p, ...byId.get(p.id) }) : p);
    render();
  } catch { /* Unknown bases stay navigable without delaying results. */ }
}
async function load({ append = false, refresh = false, background = false } = {}) {
  if (!authenticated || !queryEditor) return;
  if (queryError(appliedQuery)) {
    updateQueryControls();
    $('summary').textContent = 'Enter a valid query to load pull requests.';
    polling.succeeded('list');
    updateRefreshButton();
    return;
  }
  cancelBackgroundRequests(true);
  const mergeErrorsToClear = new Map(refresh && !background ? [...merges].filter(([, change]) => !change.saving) : []);
  const request = loads.start();
  const pollRevision = polling.revision;
  if (!append && !refresh) { loadedPages = 1; items = []; total = 0; cursor = null; more = false; limited = false; }
  loading = true; $('error').hidden = true;
  if (refresh) {
    // Keep the current rows mounted until fresh data is ready.
    updateSummary();
    updateRefreshButton();
    $('results').setAttribute('aria-busy', 'true');
    $('more').disabled = true;
  } else render();
  const query = new URLSearchParams({ q: appliedQuery });
  if (append && cursor) query.set('cursor', cursor);
  if (refresh && !background) query.set('refresh', '1');
  try {
    let data, fetchedItems = [], pages = 0;
    const parentPages = [];
    do {
      const response = await apiFetch(`/api/pulls?${query}`, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(35_000)]) });
      data = await response.json();
      if (!response.ok) throw responseError(response, data, 'Could not load pull requests.');
      if (data.deferredParents) { const params = new URLSearchParams(query); params.delete('refresh'); params.set('parents','1'); parentPages.push(params); }
      fetchedItems.push(...data.items); pages++;
      if (!refresh || pages >= loadedPages || !data.pageInfo.hasNextPage) break;
      query.set('cursor', data.pageInfo.endCursor);
    } while (loads.isCurrent(request));
    data.items = fetchedItems;
    if (!loads.isCurrent(request)) return;
    if (viewedStore.selectAccount(data.viewer)) {
      groupState.selectAccount(data.viewer);
      for (const group of groupCache.values()) group.section.remove();
      groupCache.clear();
      queryEditor?.clearRepositoryCache();
      issuePopover.close(); conflictActions.popover.close(); reviewerManager.reset(); reviewControls.reset(); lifecycleControls.reset(); commentControls.reset();
      mergedStore.clear();
      $('mutation-notice').hidden = true; $('mutation-notice').textContent = '';
      pendingChanges.clear(); mergeSelections.clear();
    }
    polling.succeeded('list', pollRevision);
    // Preserve confirmed mutations if search indexing briefly returns an older version.
    if (background) {
      const previous = new Map(items.map(pr => [pr.id, pr]));
      data.items = data.items.map(pr => Date.parse(previous.get(pr.id)?.updatedAt) > Date.parse(pr.updatedAt) ? previous.get(pr.id) : pr);
    }
    // Preserve only active rows; unrelated PRs can continue refreshing.
    const protectedItems = new Map(items.filter(pr => protectedPull(pr.id)).map(pr => [pr.id, pr]));
    data.items = data.items.map(pr => savingPull(pr.id) ? protectedItems.get(pr.id) ?? pr : mergedStore.reconcile(pr));
    let retainedMissing = 0;
    for (const [index, pr] of items.entries()) {
      if (protectedItems.has(pr.id) && !data.items.some(item => item.id === pr.id)) {
        data.items.splice(Math.min(index, data.items.length), 0, pr);
        retainedMissing++;
      }
    }
    // These rows remain visible locally until protection ends and we refetch.
    if (!append) data.total += retainedMissing;
    const excluded = new Set(data.items.filter(pr => !matchesQueryState(pr, appliedQuery)).map(pr => pr.id));
    data.items = data.items.filter(pr => !excluded.has(pr.id));
    data.total = Math.max(0, data.total - excluded.size);
    loadedPages = append ? loadedPages + 1 : pages;
    if (viewerLogin && viewerLogin !== data.viewer) savedViews?.reset({ reload: true });
    viewerLogin = data.viewer;
    watch.selectAccount(viewerLogin);
    items = mergePullPages(items, data.items, append);
    const complete = !data.pageInfo.hasNextPage && !data.limited;
    items = items.map(p => ({ ...p, dependencySearchComplete: complete }));
    for (const params of parentPages) void resolveParents(params, request, data.viewer);
    for (const pr of data.items) {
      const previous = mergeErrorsToClear.get(pr.id);
      if (previous && merges.get(pr.id) === previous) merges.delete(pr.id);
    }
    nameColors = assignNameColors(items.flatMap(pr => [pr.author, ...(pr.reviewers ?? []).map(reviewer => reviewer.name)]), nameColors);
    try { localStorage.setItem(nameColorKey, JSON.stringify(nameColors)); } catch { /* Keep assignments stable for this session. */ }
    total = data.total; cursor = data.pageInfo.endCursor; more = data.pageInfo.hasNextPage;
    limited = data.limited;
    if (limited && items.length >= 1000) more = false;
    $('updated').textContent = `Fetched ${new Date().toLocaleTimeString()}.`;
  } catch (error) {
    if (!loads.isCurrent(request) || error.name === 'AbortError') return;
    polling.failed(error.retryAfter);
    $('error').replaceChildren(element('span', error.message + ' '));
    const retry = element('button', 'Retry'); retry.type = 'button';
    retry.addEventListener('click', () => load({ append, refresh: true }));
    $('error').append(retry); $('error').hidden = false;
  } finally {
    if (loads.isCurrent(request)) {
      loading = false;
      render();
      scheduleMergeReadiness();
    }
  }
}

const lastQueryKey = 'gh-pull:last-query';
function restoreFilters() {
  if (['q', 'group', 'scope', 'state', 'sort', 'search'].some(key => params.has(key))) return;
  try {
    const stored = JSON.parse(localStorage.getItem(lastQueryKey));
    if (!stored || queryError(stored.query) || ![...$('group').options].some(option => option.value === stored.group)) return;
    appliedQuery = normalizeQuery(stored.query);
    $('group').value = stored.group;
  } catch { /* Missing or unavailable storage leaves the default query usable. */ }
}
function saveFilters() {
  const query = new URLSearchParams({ q: appliedQuery, group: $('group').value });
  history.replaceState(null, '', `?${query}`);
  if (!queryError(appliedQuery)) {
    try { localStorage.setItem(lastQueryKey, JSON.stringify({ query: appliedQuery, group: $('group').value })); }
    catch { /* Searching still works when browser storage is unavailable. */ }
  }
}
async function initializeQueryEditor() {
  if (queryEditor) return;
  restoreFilters();
  if (!queryError(appliedQuery)) saveFilters();
  const { createQueryEditor } = await import('./query-editor.js');
  queryEditor = createQueryEditor({
    parent: $('query-editor'), value: appliedQuery, getItems: () => items,
    getRepositories: async scope => {
      const response = await apiFetch(`/api/repositories?${new URLSearchParams({ q: scope })}`, { signal: AbortSignal.timeout(35_000) });
      const data = await response.json();
      if (!response.ok) throw responseError(response, data, 'Could not load repository suggestions.');
      return data;
    },
    onChange: updateQueryControls, onSubmit: applyQuery,
  });
  savedViews = createSavedViews({ enabled: true, getQuery: () => queryEditor.value, getAppliedQuery: () => appliedQuery, getGroup: () => $('group').value, onOpen: () => queryEditor.closeSuggestions(),
    apply: (query, group, draft = query) => { $('group').value = group; queryEditor.setValue(query); applyQuery(); queryEditor.setValue(draft); updateQueryControls(); render(); },
    request: async input => {
      const response = await apiFetch('/api/saved-views', input ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: AbortSignal.timeout(35_000) } : { signal: AbortSignal.timeout(35_000) });
      const data = await response.json();
      if (!response.ok) throw responseError(response, data, 'Could not save views.');
      return data;
    },
  });
  updateQueryControls();
}
function updateQueryControls() {
  savedViews?.update();
  const value = queryEditor.value;
  for (const [control, preset] of Object.entries(queryPresets(value))) $(control).value = preset;
  const error = queryError(value);
  const hint = value !== appliedQuery ? 'Unapplied changes · Enter to search' : 'Enter to search';
  if ($('query-hint').textContent !== hint) $('query-hint').textContent = hint;
  const feedback = error || '';
  if ($('query-feedback').textContent !== feedback) $('query-feedback').textContent = feedback;
  $('query-help').hidden = Boolean(error);
  $('query-feedback').hidden = !error;
  $('query-feedback').classList.toggle('query-error', Boolean(error));
  $('query-editor').classList.toggle('invalid', Boolean(error));
  $('query-submit').disabled = Boolean(error);
}
function applyQuery() {
  if (queryError(queryEditor.value)) { updateQueryControls(); return; }
  const next = normalizeQuery(queryEditor.value);
  const changed = next !== appliedQuery;
  appliedQuery = next;
  queryEditor.setValue(next);
  updateQueryControls(); saveFilters();
  load({ refresh: !changed });
}
$('filters').addEventListener('submit', event => { event.preventDefault(); applyQuery(); });
for (const id of ['scope', 'state', 'sort']) $(id).addEventListener('change', () => {
  queryEditor.setValue(setQueryPreset(queryEditor.value, id, $(id).value));
  applyQuery();
});
$('group').addEventListener('change', () => { saveFilters(); savedViews?.update(); render(); });
$('refresh').addEventListener('click', () => load({ refresh: true }));
$('more').addEventListener('click', () => load({ append: true }));
setInterval(poll, 1000);
document.addEventListener('visibilitychange', syncActivity);
window.addEventListener('online', syncActivity);
window.addEventListener('offline', syncActivity);
window.addEventListener('focus', poll);
// Returning from a mouse-opened tab should not leave the link focused.
// Keyboard activation (detail === 0) keeps focus for continued navigation.
document.addEventListener('click', event => {
  if (event.detail > 0) event.target.closest('a[target="_blank"]')?.blur();
});
window.addEventListener('pagehide', backgroundRefresh.closeEvents);
window.addEventListener('pageshow', syncActivity);

$('update-copy-symbol').append(icon('copy', 14));
clipboardFeedback($('copy-update-command'), {
  text: $('update-command').textContent,
  symbol: $('update-copy-symbol'),
  feedback: $('update-copy-feedback'),
  success: 'Update command copied',
});

let updateTimer;
let extensionUpdatesEnabled = false;
document.addEventListener('visibilitychange', checkExtensionUpdate);
window.addEventListener('focus', checkExtensionUpdate);
window.addEventListener('online', checkExtensionUpdate);
async function checkExtensionUpdate() {
  if (!extensionUpdatesEnabled || document.hidden) return;
  try {
    const response = await fetch('/api/updates');
    if (!response.ok) return;
    const { update } = await response.json();
    $('update-notice').hidden = !update;
    if (update) {
      $('update-release').textContent = `gh-pull ${update.version}`;
      $('update-release').href = update.url;
    }
  } catch { /* Update checks must not interrupt the dashboard. */ }
}

async function initializeSession() {
  $('session-retry').hidden = true;
  $('session-status').hidden = false;
  $('session-status').textContent = 'Connecting…';
  try {
    const response = await fetch('/api/session');
    if (!response.ok) throw new Error('Could not connect. Please retry.');
    const session = await response.json();
    clearInterval(updateTimer);
    extensionUpdatesEnabled = session.mode === 'local' && Boolean(session.version?.label);
    if (extensionUpdatesEnabled) {
      void checkExtensionUpdate();
      updateTimer = setInterval(checkExtensionUpdate, 5 * 60 * 1000);
    }
    const version = $('deployed-version');
    version.replaceChildren();
    version.hidden = !session.version;
    if (session.version) {
      const commit = element(session.version.url ? 'a' : 'span', session.version.label ?? session.version.sha.slice(0, 7));
      commit.dataset.tooltip = session.version.label ? `Installed version: ${session.version.label}` : `Deployed commit: ${session.version.sha}`;
      if (session.version.url) {
        commit.href = session.version.url;
        commit.target = '_blank'; commit.rel = 'noopener noreferrer';
      }
      const separator = element('span', ' | ');
      separator.setAttribute('aria-hidden', 'true');
      version.append('version ', commit, separator);
    }
    authenticated = session.authenticated;
    showDashboard(false);
    $('links-hint').hidden = !authenticated;
    $('refresh').hidden = !authenticated;
    $('session-status').hidden = true;
    if (authenticated) {
      await loadPresets();
      await initializeQueryEditor();
      showDashboard(true);
      await load();
      syncActivity();
    }
  } catch {
    authenticated = false; reviewCountsLoader.clear(); savedViews?.reset();
    showDashboard(false);
    $('refresh').hidden = true;
    $('session-status').hidden = false;
    $('session-status').textContent = 'Could not connect. Please retry.';
    $('session-retry').hidden = false;
  }
}
$('session-retry').addEventListener('click', initializeSession);
initializeSession();
