import { html, nothing, guard, directive, Directive, AsyncDirective } from './vendor/lit-html.js';
import { icon } from './ui.js';

export const iconTemplate = (name, size = 16) => guard([name, size], () => icon(name, size));
export const badge = (text, kind, title = nothing) => html`<span class=${`badge ${kind.toLowerCase()}`} data-tooltip=${title} aria-description=${title}>${text}</span>`;
export function githubUrl(value, suffix = '') {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'github.com') return nothing;
    if (suffix) { url.pathname = `${url.pathname.replace(/\/$/, '')}/${suffix}`; url.search = ''; url.hash = ''; }
    return url.href;
  } catch { return nothing; }
}
// Use CSSOM even on the first render; styleMap initially writes a style
// attribute, which is still blocked by a strict style-src-attr policy.
const stackPalette = ['#f0aaff', '#ff9bce', '#ffa28b', '#e3b341', '#b9cb60', '#56d364', '#56d4a5', '#39c5cf', '#74baff', '#79c0ff', '#abaeff', '#d2a8ff'];
export const authorHue = directive(class extends AsyncDirective {
  render() { return nothing; }
  update(part, [hue]) {
    if (hue === undefined) part.element.style.removeProperty('--author-hue');
    else part.element.style.setProperty('--author-hue', String(hue));
    const color = stackPalette[Math.round(hue / 30) % stackPalette.length];
    if (color) part.element.style.setProperty('--stack-author-dark', color);
    else part.element.style.removeProperty('--stack-author-dark');
    return nothing;
  }
});
export function usernameLink(name, className = '', hue) {
  const classes = `${className} username-link`;
  if (name === 'deleted-user' || !/^[a-z\d](?:[a-z\d-]*[a-z\d])?$/i.test(name)) return html`<span class=${classes} ${authorHue(hue)}>${name}</span>`;
  return html`<a class=${classes} ${authorHue(hue)}
    href=${`https://github.com/${encodeURIComponent(name)}`} target="_blank" rel="noopener noreferrer"
    aria-label=${`${name}'s GitHub profile (opens in a new tab)`}>${name}</a>`;
}
export function reviewerAvatar(name, state, hue, kind, interactive = true) {
  const label = name.replace(/\[bot\]$/i, '').split('/').at(-1);
  const parts = label.split(/[-_]+/).filter(Boolean);
  const initials = (parts.length > 1 ? parts.map(part => part[0]).join('') : label).slice(0, 2).toUpperCase();
  const square = kind === 'bot' || kind === 'team' || name.includes('/') || /\[bot\]$/i.test(name);
  const classes = `author reviewer-avatar reviewer-${state.toLowerCase()}${square ? ' reviewer-square' : ''}`;
  return interactive && /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/i.test(name)
    ? html`<a class=${classes} ${authorHue(hue)} href=${`https://github.com/${encodeURIComponent(name)}`} target="_blank" rel="noopener noreferrer" aria-label=${`${name}'s GitHub profile (opens in a new tab)`}>${initials}</a>`
    : html`<span class=${classes} ${authorHue(hue)} tabindex=${interactive ? '0' : nothing} aria-label=${interactive ? name : nothing}>${initials}</span>`;
}

// Color strength halves daily, background weekly, saturation and brightness every six hours.
// Recomputed on render alongside the relative age label. Use CSSOM for CSP.
export const ageTint = directive(class extends Directive {
  render() { return nothing; }
  update(part, [value, now = Date.now()]) {
    const days = Math.max(0, (now - new Date(value).getTime()) / 86_400_000);
    const decay = Number.isFinite(days) ? 2 ** (-days / 0.25) : 0;
    const strength = Number.isFinite(days) ? 100 * 2 ** (-days) : 0;
    part.element.style.setProperty('--age-tint', `${strength.toFixed(3)}%`);
    const background = Number.isFinite(days) ? 100 * 2 ** (-days / 7) : 0;
    part.element.style.setProperty('--age-background', `${background.toFixed(3)}%`);
    const saturation = decay;
    part.element.style.setProperty('--age-saturation', saturation.toFixed(4));
    const brightness = 0.7 + 0.3 * decay;
    part.element.style.setProperty('--age-brightness', brightness.toFixed(4));
    part.element.style.setProperty('--age-brightness-percent', `${(100 * brightness).toFixed(3)}%`);
    return nothing;
  }
});

export const repositoryLink = repo => html`<a class="repo-link" href=${`https://github.com/${repo.split('/').map(encodeURIComponent).join('/')}`}
  target="_blank" rel="noopener noreferrer" aria-label=${`${repo} repository (opens in a new tab)`}>${repo}</a>`;

// The listener is installed once per button. Its inputs stay current, and the
// temporary clipboard indicator lives outside Lit's child expression markers.
class ClipboardDirective extends AsyncDirective {
  render() { return nothing; }
  update(part, [text, success, title]) {
    this.title = title;
    if (this.text !== text) this.restore();
    this.text = text; this.success = success;
    if (!this.button) {
      this.button = part.element;
      this.click = async () => {
        this.restore();
        const revision = this.revision;
        const symbol = this.button.querySelector('.copy-symbol');
        const feedback = this.button.closest('.pr-row').querySelector('[role="status"]');
        const indicator = this.button.querySelector('.copy-feedback-symbol');
        this.reset = () => { symbol.hidden = false; indicator.hidden = true; indicator.textContent = ''; this.button.dataset.tooltip = this.title; feedback.textContent = ''; };
        let copied = true;
        try { await navigator.clipboard.writeText(this.text); } catch { copied = false; }
        if (revision !== this.revision) return;
        symbol.hidden = true; indicator.hidden = false;
        indicator.textContent = copied ? '✓' : '!';
        this.button.dataset.tooltip = copied ? this.success : 'Could not copy. Allow clipboard access and retry.';
        if (!this.isConnected) { this.restore(); return; }
        feedback.textContent = this.button.dataset.tooltip;
        this.timer = setTimeout(() => this.restore(), 2000);
      };
      this.button.addEventListener('click', this.click);
    }
    return nothing;
  }
  restore() { this.revision = (this.revision ?? 0) + 1; clearTimeout(this.timer); this.reset?.(); this.reset = null; }
  disconnected() { this.restore(); }
}
export const copyFeedback = directive(ClipboardDirective);

export const reviewStatus = (symbol, kind) => html`<span class=${`badge ${kind} review-status`} aria-hidden="true">${symbol}</span>`;
