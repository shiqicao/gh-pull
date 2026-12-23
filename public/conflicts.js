import { createPopover } from './popover.js';
import { githubUrl } from './templates.js';
import { html, render } from './vendor/lit-html.js';
import { conflictPrompt } from './model.js';

export function createConflictActions(markViewed) {
  const popover = createPopover({ id: 'conflict-actions', role: 'menu', maxWidth: 360 });
  const { panel } = popover;
  let session = 0, timer;
  panel.addEventListener('beforetoggle', event => {
    if (event.newState === 'closed') { session++; clearTimeout(timer); }
  });
  panel.addEventListener('keydown', event => {
    const items = [...panel.querySelectorAll('[role=menuitem]')];
    const i = items.indexOf(document.activeElement);
    const next = { ArrowDown: (i + 1) % items.length, ArrowUp: (i + items.length - 1) % items.length, Home: 0, End: items.length - 1 }[event.key];
    if (next !== undefined) { event.preventDefault(); items[next].focus(); }
  });
  function prepare(pr, button) {
    popover.attach(button);
    const current = ++session, prompt = conflictPrompt(pr);
    panel.setAttribute('aria-label', `Resolve the merge conflict on #${pr.number}`);
    function content(message = '', copied = false) {
      render(html`<div class="conflict-heading"><strong>Merge conflict with ${pr.baseBranch}</strong><small>#${pr.number} · ${pr.branch}</small></div>
        <button autofocus type="button" role="menuitem" @click=${copy}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5"/><path d="M4.5 6.5l2 1.75-2 1.75M8.5 10h3"/></svg>
          <span><strong aria-live="polite" class=${copied ? 'copied' : ''}>${message || 'Copy agent prompt'}</strong>
          <small>Paste into Claude Code or another coding agent to update the branch and resolve the conflicts locally.</small></span>
        </button><pre aria-hidden="true">${prompt}</pre>
        <a role="menuitem" href=${githubUrl(pr.url, 'conflicts')} target="_blank" rel="noopener noreferrer"
          @click=${() => { popover.close(); markViewed(pr); }}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.75"/><circle cx="4.5" cy="12.5" r="1.75"/><circle cx="11.5" cy="8" r="1.75"/><path d="M4.5 5.25v5.5M4.5 8h5.25"/></svg>
          <span><strong>Resolve on GitHub <svg class="external" viewBox="0 0 16 16" aria-hidden="true"><path d="M9 3h4v4M13 3L7 9M11 9.5V13H3V5h3.5"/></svg></strong><small>Opens GitHub's conflict editor in a new tab. It handles simple text conflicts; complex ones need a local checkout.</small></span>
        </a>`, panel);
    }
    async function copy() {
      try { await navigator.clipboard.writeText(prompt); }
      catch { if (session === current) content('Could not copy. Allow clipboard access and retry.'); return; }
      if (session !== current) return;
      content('✓ Copied to clipboard', true);
      clearTimeout(timer);
      timer = setTimeout(() => popover.close(), 1500);
    }
    content();
  }
  return { popover, button: pr => html`<button type="button" class="conflict-action" title="Resolve merge conflict"
    aria-label=${`Merge conflict on #${pr.number}. Show ways to resolve it`} aria-haspopup="menu" aria-controls=${panel.id}
    aria-expanded=${String(popover.pullId === pr.id)} .popoverTargetElement=${panel} @click=${e => prepare(pr, e.currentTarget)}>
    Conflict<svg width="8" height="8" viewBox="0 0 8 8" fill="currentColor" aria-hidden="true"><path d="M1 2.5h6L4 6z"/></svg></button>` };
}
