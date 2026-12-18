import { changes } from './watch-events.js';
import { html, render as paint, nothing } from './vendor/lit-html.js';

const modes = [
  ['once', 'Once', 'Next relevant change, then off'],
  ['always', 'Always', 'Every relevant change, until you stop it or the PR closes'],
  ['off', 'Off', 'No alerts for this PR'],
];
const permission = () => globalThis.Notification?.permission ?? 'unsupported';
const bell = (on, blocked) =>
  html`<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M8 1.75a4 4 0 0 0-4 4v2.5L2.75 10.5h10.5L12 8.25v-2.5a4 4 0 0 0-4-4z" fill=${on && !blocked ? 'currentColor' : 'none'}></path><path d="M6.4 12.75a1.7 1.7 0 0 0 3.2 0"></path><path d="M2.25 1.75l11.5 12.5" display=${blocked ? 'inline' : 'none'}></path></svg>`;
const loop = html`<svg width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.3 3.1A2.4 2.4 0 1 0 6.4 5"></path><path d="M6.6 1.2v2H4.6"></path></svg>`;
export function createWatch({ render, row, jumpTo }) {
  const pill = document.getElementById('watch-pill'),
    panel = document.createElement('div'),
    unseen = new Set(),
    title = document.title;
  panel.className = 'watch-panel';
  panel.popover = 'auto';
  document.body.append(panel);
  let account,
    watches = new Map(),
    trigger,
    checking = false;
  const key = () => `gh-pull:watch:${account}`;
  function read() {
    try {
      return new Map(JSON.parse(localStorage.getItem(key()) ?? '[]'));
    } catch {
      return new Map();
    }
  }
  function update() {
    pill.hidden = !account;
    pill.classList.toggle('active', !!watches.size);
    paint(
      html`${bell(false, false)}${watches.size ? `Watching ${watches.size} · keep this tab open` : 'No PRs watched'}`,
      pill,
    );
    document.title = unseen.size ? `(${unseen.size}) gh-pull` : title;
  }
  function save() {
    try {
      localStorage.setItem(key(), JSON.stringify([...watches]));
    } catch {
      /* Session-only when storage is unavailable. */
    }
    update();
  }
  function close() {
    if (panel.matches(':popover-open')) {
      trigger?.setAttribute('aria-expanded', 'false');
      panel.hidePopover();
    }
  }
  panel.addEventListener('toggle', () => {
    if (!panel.matches(':popover-open')) trigger?.setAttribute('aria-expanded', 'false');
  });
  function show(anchor, kind, name, content) {
    const toggle = trigger === anchor && panel.matches(':popover-open');
    close();
    if (toggle) return;
    trigger = anchor;
    panel.dataset.kind = kind;
    panel.setAttribute('role', kind === 'modes' ? 'menu' : 'dialog');
    panel.setAttribute('aria-label', name);
    paint(content, panel);
    panel.showPopover({ source: anchor });
    anchor.setAttribute('aria-expanded', 'true');
    position();
    panel.querySelector('button')?.focus({ preventScroll: true });
  }
  function position() {
    if (!panel.matches(':popover-open')) return;
    if (!trigger?.isConnected) { close(); return; }
    const r = (trigger.closest('.watch-split') ?? trigger).getBoundingClientRect();
    panel.style.left = `${Math.max(4, Math.min(innerWidth - panel.offsetWidth - 4, r.left - 8))}px`;
    panel.style.top = `${r.bottom + 6 + panel.offsetHeight < innerHeight ? r.bottom + 6 : Math.max(4, r.top - panel.offsetHeight - 6)}px`;
  }
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      trigger?.focus({ preventScroll: true });
      return;
    }
    if (e.key === 'Tab' && panel.dataset.kind === 'modes') {
      close();
      trigger?.focus({ preventScroll: true });
      return;
    }
    if (panel.dataset.kind !== 'modes' || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const buttons = [...panel.querySelectorAll('button')],
      i = buttons.indexOf(document.activeElement);
    buttons[
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? buttons.length - 1
          : (i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
    ].focus();
  });
  for (const event of ['resize', 'scroll'])
    window.addEventListener(
      event,
      (e) => {
        if (!panel.contains(e.target instanceof Node ? e.target : null)) position();
      },
      true,
    );
  function blocked(anchor) {
    if (permission() === 'unsupported') {
      show(
        anchor,
        'blocked',
        'In-page alerts only',
        html`<strong>In-page alerts only</strong><small>This browser cannot show desktop notifications. Active watches still show a row highlight and tab count here.</small><button class="got-it" @click=${close}>Got it</button>`,
      );
      return;
    }
    show(
      anchor,
      'blocked',
      'Notifications are blocked',
      html`<strong>Notifications are blocked for this site</strong><ol><li>Click the site icon at the left of the address bar.</li><li>Open Site settings, then Notifications.</li><li>Choose Allow, then reload this tab.</li></ol><small>Until then, this watch still works inside the page: the row pulses and the tab title shows a count.</small><button class="got-it" @click=${close}>Got it</button>`,
    );
  }
  async function set(pr, mode, anchor) {
    const owner = account;
    let perm = permission();
    if (mode !== 'off' && perm === 'default') {
      try {
        perm = await Notification.requestPermission();
      } catch {
        perm = 'unsupported';
      }
    }
    close();
    if (owner !== account || (perm === 'default' && mode !== 'off')) return;
    if (mode === 'off') watches.delete(pr.id);
    else
      watches.set(pr.id, {
        ...(watches.get(pr.id) ?? {
          start: Date.now(),
          id: pr.id,
          number: pr.number,
          repo: pr.repo,
          head: pr.headOid,
          ci: pr.checks,
          mergeable: pr.hasConflicts ? 'CONFLICTING' : undefined,
        }),
        mode,
      });
    save();
    render();
    anchor.focus({ preventScroll: true });
    if (mode !== 'off') {
      if (perm === 'denied') blocked(anchor);
      void check();
    }
  }
  function intro(pr, a) {
    show(
      a,
      'intro',
      `Get notified about #${pr.number}`,
      html`<strong>Get notified about #${pr.number}</strong><span>A browser notification when a review lands, CI finishes, someone comments or the PR merges.</span><div class="watch-choices">${modes.slice(0, 2).map(([m, l]) => html`<button @click=${() => set(pr, m, a)}>${l}</button>`)}</div><small>Your browser will ask to allow notifications. Alerts only arrive while this tab is open.</small>`,
    );
  }
  function menu(pr, a) {
    const mode = watches.get(pr.id)?.mode ?? 'off';
    show(
      a,
      'modes',
      `Alert mode for #${pr.number}`,
      html`${modes.map(([m, l, d]) => html`<button role="menuitemradio" aria-checked=${m === mode} @click=${() => set(pr, m, a)}><i>${m === mode ? '✓' : ''}</i><span><b>${l}</b><small>${d}</small></span></button>`)}<small class="watch-note">Alerts only arrive while this tab is open.</small>`,
    );
  }
  function button(pr) {
    const mode = watches.get(pr.id)?.mode,
      perm = permission(),
      denied = ['unsupported', 'denied'].includes(perm);
    if (!mode && ['CLOSED', 'MERGED'].includes(String(pr.status).toUpperCase())) return nothing;
    const tip = denied
      ? 'Notifications are blocked for this site. Click for how to turn them on.'
      : mode
        ? `Watching ${mode}. Click to stop.`
        : 'Notify me about this PR (once)';
    return html`<span class="watch-split" data-active=${!!mode} data-blocked=${denied}><button type="button" data-tooltip=${tip} aria-label=${denied ? 'Notifications are blocked. Show how to turn them on.' : mode ? `Watching #${pr.number} ${mode}. Click to stop.` : `Notify me about #${pr.number} once`} @click=${(e) => (denied ? blocked(e.currentTarget) : perm === 'default' ? intro(pr, e.currentTarget) : set(pr, mode ? 'off' : 'once', e.currentTarget))}><span class="watch-icon">${bell(mode, denied)}${mode && !denied ? html`<span class="watch-mark">${mode === 'once' ? '1' : loop}</span>` : nothing}</span></button>${
      perm === 'granted'
        ? html`<button type="button" class="watch-chevron" data-tooltip="Choose alert mode" aria-label="Choose alert mode" aria-haspopup="menu" aria-expanded="false" @keydown=${(
            e,
          ) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              menu(pr, e.currentTarget);
            }
          }} @click=${(e) => menu(pr, e.currentTarget)}><svg width="8" height="8" viewBox="0 0 8 8" fill="currentColor" aria-hidden="true"><path d="M1 2.5h6L4 6z"></path></svg></button>`
        : nothing
    }</span>`;
  }
  pill.onclick = () =>
    show(
      pill,
      'list',
      'Watched PRs',
      html`<strong>Watched PRs</strong>${[...watches.values()].map(
        (w) =>
          html`<button @click=${() => {
            close();
            jumpTo(w);
          }}>${w.repo} #${w.number} · ${w.mode}</button>`,
      )}${
        watches.size
          ? html`<button @click=${() => {
              watches.clear();
              save();
              close();
              render();
            }}>Stop all</button>`
          : 'No PRs watched'
      }`,
    );
  function pulse(id) {
    const entry = row(id);
    if (entry && !matchMedia('(prefers-reduced-motion: reduce)').matches)
      entry.animate([{ backgroundColor: 'rgba(68,147,248,.34)' }, { backgroundColor: 'var(--pr-row-background)' }], {
        duration: 800,
        iterations: 2,
        easing: 'ease-out',
      });
  }
  function alert(w, pr, messages, stop) {
    unseen.add(w.id);
    row(w.id)?.classList.add('watch-unseen');
    pulse(w.id);
    if (permission() !== 'granted') return;
    try {
      const n = new Notification(`#${w.number} ${pr.title}`, {
        tag: w.id,
        silent: true,
        body: `${messages.join(' · ')}\n${w.mode === 'once' ? `Once: alerts for #${w.number} are now off` : stop ? 'Always: alerts now off' : `Always: still watching #${w.number}`}`,
      });
      const owner = account;
      n.onclick = () => {
        n.close();
        if (owner === account) {
          window.focus();
          void Promise.resolve(jumpTo(w)).then(() => pulse(w.id));
        }
      };
    } catch {
      /* In-page alert still works. */
    }
  }
  async function pollBatch() {
    if (checking || !account || !watches.size || !navigator.onLine) return;
    checking = true;
    const owner = account,
      entries = [...watches.entries()];
    try {
      for (let i = 0; i < entries.length; i += 20) {
        const batch = new Map(entries.slice(i, i + 20)),
          params = new URLSearchParams([...batch.keys()].map((id) => ['id', id]));
        const res = await fetch(`/api/pulls/watch?${params}`, { signal: AbortSignal.timeout(35000) });
        if (!res.ok) return;
        const data = await res.json();
        if (owner !== account || data.viewer !== owner) return;
        for (const pr of data.items) {
          const w = watches.get(pr.id);
          if (!w || w !== batch.get(pr.id)) continue;
          const messages = changes(pr, w, owner),
            stop = pr.state !== 'OPEN' || (w.mode === 'once' && messages.length > 0);
          if (messages.length) alert(w, pr, messages, stop);
          if (stop) watches.delete(pr.id);
          else
            Object.assign(w, {
              head: pr.head,
              ci: pr.ci,
              mergeable: pr.mergeable === 'UNKNOWN' ? w.mergeable : pr.mergeable,
              seen: pr.events.map((e) => e.id),
            });
        }
        save();
        render();
      }
    } catch {
      /* Retry at the next check without consuming Once. */
    } finally {
      checking = false;
    }
  }
  function check() {
    if (!account || !watches.size || checking) return;
    if (!navigator.locks) return pollBatch();
    return navigator.locks.request(key(), { ifAvailable: true }, (lock) => lock && pollBatch());
  }
  setInterval(check, 60000);
  window.addEventListener('storage', (e) => {
    if (e.key === key()) {
      watches = read();
      update();
      render();
    }
  });
  for (const type of ['pointerover', 'focusin'])
    document.addEventListener(type, (e) => {
      for (const id of unseen)
        if (row(id)?.contains(e.target)) {
          unseen.delete(id);
          row(id).classList.remove('watch-unseen');
          update();
        }
    });
  return {
    button,
    unseen,
    reconcile() {
      if (trigger && !trigger.isConnected) close();
    },
    selectAccount(name) {
      if (account === name) return;
      close();
      account = name;
      watches = read();
      unseen.clear();
      update();
      void check();
    },
  };
}
