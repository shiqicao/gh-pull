import test from 'node:test';
import assert from 'node:assert/strict';
import { browserFixture } from './browser-fixture.mjs';
import { ApiError } from '../github.js';

async function fixture(t, overrides = {}) {
  let pr = {
    id: 'fixture-pr', number: 1, title: 'Improve keyboard navigation',
    url: 'https://github.com/example/dashboard/pull/1', repo: 'example/dashboard',
    author: 'alice', status: 'OPEN', branch: 'feature/keyboard',
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T01:00:00Z',
    additions: 520, deletions: 148, changedFiles: 8, commentCount: 12, review: 'NONE',
    checks: 'SUCCESS', reviewers: [], labels: [], canMerge: true,
    headOid: 'a'.repeat(40), mergeMethod: 'SQUASH', mergeMethods: ['MERGE', 'SQUASH', 'REBASE'],
    ...overrides,
  };
  let reject = false, hour = 1, hold, release;
  const list = async ({ query = '' } = {}) => {
    if (hold) await hold;
    const items = query.includes('does-not-exist') ? [] : [{ ...pr }];
    return { viewer: 'alice', total: items.length, items, pageInfo: { hasNextPage: false } };
  };
  list.mergeReadiness = async () => ({ items: [] });
  const update = fields => {
    if (reject) throw new ApiError('Fixture rejected this change', 403);
    pr = { ...pr, ...fields, updatedAt: `2026-01-01T${String(++hour).padStart(2, '0')}:00:00Z` };
    return { ...pr };
  };
  // Every action is implemented by this fixture. Nothing calls GitHub or gh CLI.
  const { page, origin, errors } = await browserFixture(t, {
    list,
    updateTitle: async ({ title }) => update({ title }),
    convertToDraft: async () => update({ status: 'DRAFT', canMerge: false }),
    markReadyForReview: async () => update({ status: 'OPEN', canMerge: true }),
    merge: async ({ mergeMethod }) => update({ status: 'MERGED', canMerge: false, mergeMethod }),
  });
  t.after(() => release?.());
  await page.addInitScript(() => {
    window.copiedText = null;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
      if (window.failClipboard) throw new Error('Clipboard denied');
      window.copiedText = text;
    } } });
  });
  const open = async () => {
    await page.goto(`${origin}/?state=all`);
    await page.locator('.pr-row').waitFor();
  };
  const unread = () => page.locator('.pr-row').evaluate(row => row.classList.contains('has-updates'));
  const waitRead = () => page.waitForFunction(() => !document.querySelector('.pr-row').classList.contains('has-updates'));
  const refresh = async () => {
    await page.click('#refresh');
    await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  };
  return {
    page, open, unread, waitRead, refresh, errors,
    reject: value => { reject = value; },
    laterUpdate: (fields = {}) => update(fields),
    holdRefresh: () => { hold = new Promise(resolve => { release = resolve; }); },
    releaseRefresh: () => { release(); hold = null; },
  };
}

test('commit link highlights only head changes after a visit', async t => {
  const f = await fixture(t, { commitCount: 2, branch: `feature/${'long-branch-'.repeat(12)}` }); await f.open();
  const link = f.page.locator('.pr-commits');
  assert.equal(await link.textContent(), '2 commits');
  const filesBox = await f.page.locator('.pr-files').boundingBox(), commitsBox = await link.boundingBox();
  assert.ok(Math.abs(filesBox.y + filesBox.height / 2 - commitsBox.y - commitsBox.height / 2) <= 1, 'counts share a line even with a long branch');
  assert.match(await link.getAttribute('href'), /\/pull\/1\/commits$/);
  await link.evaluate(el => { el.addEventListener('click', e => e.preventDefault(), { once: true }); el.click(); });
  f.laterUpdate({ headOid: 'b'.repeat(40), commitCount: 4 }); await f.refresh();
  assert.equal(await f.page.locator('.pr-commits.changed').textContent(), '4 commits (+2)');
  await link.evaluate(el => { el.addEventListener('click', e => e.preventDefault(), { once: true }); el.click(); });
  assert.equal(await link.textContent(), '4 commits');
});

test('conflicting PRs link to resolution in place of merge and update after refresh', async t => {
  const f = await fixture(t, { hasConflicts: true, canMerge: false, baseBranch: 'release/next' });
  await f.open();
  const resolve = f.page.locator('.conflict-action');
  await resolve.focus(); await resolve.press('Enter');
  const panel = f.page.locator('#conflict-actions:popover-open');
  const link = panel.getByRole('menuitem', { name: /^Resolve on GitHub/ });
  assert.equal(await link.getAttribute('href'), 'https://github.com/example/dashboard/pull/1/conflicts');
  assert.equal(await link.getAttribute('target'), '_blank');
  const prompt = await panel.locator('pre').textContent();
  for (const value of ['PR #1', 'example/dashboard', 'Improve keyboard navigation', 'feature/keyboard', 'release/next', '--force-with-lease']) assert.ok(prompt.includes(value));
  await f.page.evaluate(() => { window.failClipboard = true; });
  await panel.getByRole('menuitem', { name: /^Copy agent prompt/ }).click();
  await panel.getByText(/Could not copy/).waitFor();
  await f.page.evaluate(() => { window.failClipboard = false; });
  await panel.getByRole('menuitem', { name: /^Could not copy/ }).click();
  await panel.getByText('✓ Copied to clipboard').waitFor();
  assert.equal(await f.page.evaluate(() => window.copiedText), prompt);
  // Refresh without a pointer click, as a background poll would.
  await f.page.evaluate(() => document.querySelector('#refresh').click());
  await f.page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.ok(await panel.getByText('✓ Copied to clipboard').isVisible());
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await f.page.locator('.merge-action').count(), 0);
  f.laterUpdate({ hasConflicts: false, canMerge: true });
  await f.refresh();
  assert.equal(await resolve.count(), 0);
  assert.equal(await f.page.locator('.merge-action').count(), 1);
  f.laterUpdate({ status: 'OPEN', author: 'bob', hasConflicts: true }); await f.refresh();
  await resolve.click();
  await f.page.mouse.click(1, 1);
  await panel.waitFor({ state: 'hidden' });
  await resolve.click();
  await panel.getByRole('menuitem').first().press('End');
  assert.equal(await link.evaluate(el => el === document.activeElement), true);
  await link.press('Escape');
  assert.equal(await resolve.evaluate(el => el === document.activeElement), true);
  for (const changes of [{ status: 'MERGED' }, { status: 'DRAFT' }]) {
    f.laterUpdate({ ...changes, hasConflicts: true, canMerge: false });
    await f.refresh();
    assert.equal(await resolve.count(), 0);
  }
});

test('review badges distinguish bypass permission from required reviews', async t => {
  for (const review of ['REVIEW_BYPASS_AVAILABLE', 'REVIEW_REQUIRED']) {
    const { page, open } = await fixture(t, { review, canMerge: false });
    await open();
    const badge = page.locator(`.badge.${review.toLowerCase()}`);
    assert.equal(await badge.textContent(), review === 'REVIEW_REQUIRED' ? 'Review required' : 'Review bypass available');
    assert.equal(await badge.getAttribute('aria-description'), await badge.getAttribute('data-tooltip'));
    if (review === 'REVIEW_BYPASS_AVAILABLE') assert.match(await badge.getAttribute('data-tooltip'), /your account can bypass/);
    assert.equal(await page.locator('.merge-action').count(), 0);
  }
});

test('title, draft, ready and merge interactions preserve read state and retry behavior', async t => {
  const f = await fixture(t), { page } = f;
  await f.open();
  await page.click('.edit-title');
  await page.fill('.title-editor input', 'Cancelled edit');
  await page.press('.title-editor input', 'Escape');
  assert.equal(await page.locator('.pr-title').textContent(), 'Improve keyboard navigation');
  assert.equal(await f.unread(), true);
  await page.click('.edit-title');
  await page.fill('.title-editor input', 'Updated title');
  f.reject(true);
  await page.press('.title-editor input', 'Enter');
  await page.locator('.title-error').waitFor();
  assert.equal(await page.locator('.title-editor input').inputValue(), 'Updated title');
  assert.equal(await f.unread(), true);
  f.reject(false);
  await page.press('.title-editor input', 'Enter');
  await f.waitRead();
  assert.equal(await page.locator('.pr-title').textContent(), 'Updated title');
  await f.open();
  assert.equal(await f.unread(), false);
  for (const state of ['Draft', 'Open', 'Merged']) {
    f.laterUpdate(); await f.refresh();
    assert.equal(await f.unread(), true);
    const act = async () => {
      if (state === 'Merged') return page.click('.merge-action');
      await page.click('.lifecycle-action');
      await page.getByRole('button', { name: state === 'Draft' ? 'Convert to draft' : 'Mark ready for review', exact: true }).click();
    };
    f.reject(true); await act(); await page.locator('.draft-error').waitFor();
    assert.equal(await f.unread(), true);
    f.reject(false); await act(); await f.waitRead();
    assert.equal(await page.locator('.title-line > .badge').first().textContent(), state);
    await f.open(); assert.equal(await f.unread(), false);
  }
  assert.deepEqual(f.errors, []);
});

test('clipboard, filters, background refresh, icons and responsive metadata styling', async t => {
  const f = await fixture(t), { page } = f;
  await page.clock.install();
  await f.open();
  for (const [selector, text] of [['.copy-link', 'https://github.com/example/dashboard/pull/1'], ['.branch-copy', 'feature/keyboard']]) {
    await page.click(selector);
    await page.waitForFunction(expected => window.copiedText === expected, text);
    assert.match(await page.locator(selector).getAttribute('data-tooltip'), /copied/);
    await page.clock.fastForward(2100);
    assert.equal(await page.locator(`${selector} svg`).count(), 1);
    await page.evaluate(() => { window.failClipboard = true; });
    await page.click(selector);
    await page.waitForFunction(s => document.querySelector(s).dataset.tooltip.startsWith('Could not copy'), selector);
    await page.clock.fastForward(2100);
    assert.equal(await page.locator(`${selector} svg`).count(), 1);
    await page.evaluate(() => { window.failClipboard = false; });
  }
  for (const scope of ['authored', 'involved', 'review']) {
    await page.selectOption('#scope', scope);
    await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
    await page.selectOption('#scope', scope);
    assert.equal(await page.locator('#scope').inputValue(), scope);
  }
  await page.locator('.cm-content').fill('does-not-exist');
  await page.click('#query-submit');
  await page.waitForFunction(() => !document.querySelector('.pr-row'));
  await page.locator('.cm-content').fill(''); await page.click('#query-submit'); await page.locator('.pr-row').waitFor();
  f.holdRefresh(); await page.click('#refresh');
  assert.equal(await page.locator('#refresh').isDisabled(), true);
  assert.equal(await page.locator('.pr-row').count(), 1);
  f.releaseRefresh(); await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.equal(await page.locator('.pr-files .file-count').textContent(), '8');
  assert.match(await page.locator('.pr-files').getAttribute('aria-label'), /8 files changed/);
  assert.match(await page.locator('.pr-files').getAttribute('href'), /\/files$/);
  assert.equal(await page.locator('.pr-files').getAttribute('target'), '_blank');
  assert.equal(await page.locator('.diff-counts + .comment-count').textContent(), '—');
  assert.match(await page.locator('.comment-count').getAttribute('aria-label'), /12 total comments/);
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    assert.equal(await page.locator('.pr-ci .ci-indicator').count(), 1);
    assert.equal(await page.locator('.pr-reference .pr-number').count(), 1);
    assert.equal(await page.locator('.diff-counts').evaluate(el => getComputedStyle(el).flexDirection), 'column');
    for (const width of [1280, 375, 320]) {
      await page.setViewportSize({ width, height: 800 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
  }
  assert.deepEqual(f.errors, []);
});


test('successful manual refresh clears a stale merge error', async t => {
  const f = await fixture(t);
  await f.open();
  f.reject(true);
  await f.page.locator('.merge-action').click();
  await f.page.getByText('Fixture rejected this change', { exact: true }).waitFor();
  await f.refresh();
  await f.page.getByText('Fixture rejected this change', { exact: true }).waitFor({ state: 'hidden' });
  assert.deepEqual(f.errors, []);
});

test('merge choices follow live repository options and preserve a valid selection across refresh', async t => {
  const f = await fixture(t);
  await f.open();
  const select = f.page.getByRole('combobox', { name: 'Merge method for example/dashboard #1' });
  assert.equal(await select.inputValue(), 'SQUASH');
  await select.focus();
  await select.press('ArrowDown');
  assert.equal(await select.inputValue(), 'REBASE');
  await select.press('Enter');
  await select.press('Escape');
  await f.page.mouse.move(0, 0);
  const border = await select.evaluate(e => {
    const style = getComputedStyle(e.closest('.merge-split'));
    return { width: style.borderTopWidth, shadow: style.boxShadow, outline: style.outlineStyle };
  });
  assert.deepEqual(border, { width: '1px', shadow: 'none', outline: 'none' }, 'selection keeps a single thin border even while focused');
  assert.equal(await f.page.locator('.merge-action').textContent(), 'Rebase and merge');
  await f.refresh();
  assert.equal(await select.inputValue(), 'REBASE');
  f.laterUpdate({ mergeMethods: ['MERGE', 'SQUASH'], mergeUnstable: true });
  await f.refresh();
  assert.deepEqual(await select.locator('option').evaluateAll(options => options.map(o => o.value)), ['MERGE', 'SQUASH']);
  assert.equal(await select.inputValue(), 'SQUASH');
  assert.equal(await f.page.locator('.merge-split.pending .merge-action.pending').count(), 1);
  assert.match(await f.page.locator('.merge-action').innerText(), /⚠/);
  assert.match(await f.page.locator('.merge-action').getAttribute('aria-label'), /Checks are not all passing/);
  await select.selectOption('MERGE');
  const request = f.page.waitForRequest(r => r.url().endsWith('/api/pulls/merge') && r.method() === 'PATCH');
  await f.page.locator('.merge-action').click();
  const payload = (await request).postDataJSON();
  assert.equal(payload.mergeMethod, 'MERGE');
  assert.equal(payload.allowUnstable, true);
  await f.page.waitForFunction(() => document.querySelector('.pr-row')?.textContent.includes('Merged'));
  assert.equal(await select.count(), 0);
  assert.deepEqual(f.errors, []);
});

test('single-method repositories need no selector and merge controls fit on mobile', async t => {
  const f = await fixture(t, { mergeMethods: ['SQUASH'] });
  await f.open();
  assert.equal(await f.page.locator('.merge-method').count(), 0);
  f.laterUpdate({ mergeMethods: ['MERGE', 'SQUASH', 'REBASE'] });
  await f.refresh();
  for (const colorScheme of ['light', 'dark']) {
    await f.page.emulateMedia({ colorScheme });
    await f.page.setViewportSize({ width: 375, height: 900 });
    assert.equal(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const button = await f.page.locator('.merge-action').boundingBox();
    const arrow = await f.page.locator('.merge-method').boundingBox();
    assert.ok(Math.abs(button.x + button.width - arrow.x) <= 1, 'arrow joins the merge button');
    assert.ok(Math.abs(button.height - arrow.height) <= 1, 'both halves have matching heights');
    await f.page.screenshot({ path: `/tmp/gh-pull-merge-method-${colorScheme}.png`, fullPage: true });
  }
  assert.deepEqual(f.errors, []);
});

test('new-tab links release mouse focus but preserve keyboard focus on return', async t => {
  const f = await fixture(t);
  await f.open();
  for (const selector of ['.footer-links a[href*="issues/new?title"]', '.pr-title']) {
    const link = f.page.locator(selector).first();
    let popup = f.page.waitForEvent('popup');
    await link.click();
    await (await popup).close();
    await f.page.bringToFront();
    assert.equal(await link.evaluate(e => e === document.activeElement), false);
    await link.focus();
    popup = f.page.waitForEvent('popup');
    await link.press('Enter');
    await (await popup).close();
    await f.page.bringToFront();
    assert.equal(await link.evaluate(e => e === document.activeElement), true);
  }
  assert.deepEqual(f.errors, []);
});


test('every CI status links to the PR checks page', async t => {
  for (const checks of ['SUCCESS', 'FAILURE', 'PENDING', 'NONE']) {
    await t.test(checks, async t => {
      const { page, errors, open } = await fixture(t, { checks, checkCounts: { passed: 3, total: 8 } });
      await open();
      const link = page.locator('a.ci-indicator');
      await link.waitFor();
      assert.equal(await link.getAttribute('href'), 'https://github.com/example/dashboard/pull/1/checks');
      assert.equal(await link.getAttribute('target'), '_blank');
      assert.match(await link.getAttribute('aria-label'), /view checks/);
      if (checks === 'PENDING') {
        await link.focus();
        await page.locator('#row-tooltip:popover-open').waitFor();
        assert.match(await page.locator('#row-tooltip').innerText(), /3\/8 · View checks/);
      }
      assert.deepEqual(errors, []);
    });
  }
});


for (const polyfill of [false, true]) test(`failed CI hovercard links jobs, supports keyboard navigation and cleans up after refresh (${polyfill ? 'polyfill' : 'native'})`, async t => {
  const f = await fixture(t, { checks: 'FAILURE', failedChecks: {
    items: [
      { name: 'unit tests', url: 'https://github.com/example/dashboard/actions/runs/1' },
      { name: 'lint', url: 'https://ci.example.com/build/2' },
      { name: '<script>bad</script>', url: 'javascript:alert(1)' },
      { name: 'build macOS', url: null }, { name: 'x'.repeat(120), url: 'not a url' },
    ], total: 8, truncated: true,
  } });
  if (polyfill) await f.page.addInitScript(() => {
    // Current Chromium ships this API without a runtime flag. Hide the IDL
    // and cancel native interest so only the compatibility code drives it.
    for (const type of [HTMLButtonElement, HTMLAnchorElement, HTMLAreaElement, SVGAElement]) delete type.prototype.interestForElement;
    for (const type of ['interest', 'loseinterest']) document.addEventListener(type, event => {
      if (event.isTrusted) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true);
  });
  const polyfillRequests = [];
  f.page.on('request', request => { if (request.url().endsWith('/vendor/interestfor.js')) polyfillRequests.push(request.url()); });
  await f.open();
  assert.equal(polyfillRequests.length, polyfill ? 1 : 0);
  const link = f.page.locator('a.ci-indicator');
  await link.hover();
  const tip = f.page.locator('.ci-hovercard:popover-open');
  await tip.waitFor();
  assert.equal(await tip.locator('li').count(), 5);
  assert.match(await tip.innerText(), /unit tests/);
  assert.match(await tip.innerText(), /\+3 more/);
  assert.match(await tip.locator('li').last().innerText(), new RegExp(`${'x'.repeat(79)}…`));
  assert.equal(await tip.locator('script').count(), 0);
  assert.doesNotMatch(await tip.innerText(), /View checks|View details/);
  assert.equal(await tip.getAttribute('role'), 'group');
  assert.equal(await link.getAttribute('aria-describedby'), null);
  assert.equal(await tip.locator('li a').nth(0).getAttribute('href'), 'https://github.com/example/dashboard/actions/runs/1');
  assert.equal(await tip.locator('li a').nth(1).getAttribute('href'), 'https://ci.example.com/build/2');
  for (const index of [2, 3, 4]) assert.equal(await tip.locator('li a').nth(index).getAttribute('href'), 'https://github.com/example/dashboard/pull/1/checks');
  await tip.locator('li a').first().hover();
  await f.page.waitForTimeout(300);
  assert.equal(await tip.count(), 1);
  await f.page.keyboard.press('Escape');
  await tip.waitFor({ state: 'hidden' });
  await f.page.mouse.move(0, 0);
  await link.focus();
  await tip.waitFor();
  await f.page.keyboard.press('Tab');
  assert.equal(await tip.locator('li a').first().evaluate(el => el === document.activeElement), true);
  await f.page.waitForTimeout(300);
  assert.equal(await tip.count(), 1);
  await f.page.keyboard.press('Shift+Tab');
  assert.equal(await link.evaluate(el => el === document.activeElement), true);
  await tip.locator('a').last().focus();
  await f.page.keyboard.press('Tab');
  assert.equal(await f.page.evaluate(() => !!document.activeElement.closest('.ci-hovercard')), false);
  await link.focus();
  await tip.waitFor();
  await f.page.keyboard.press('Tab');
  await f.page.keyboard.press('Escape');
  await tip.waitFor({ state: 'hidden' });
  assert.equal(await link.evaluate(el => el === document.activeElement), true);
  f.laterUpdate({ checks: 'SUCCESS', failedChecks: { items: [], total: 0, truncated: false } });
  await f.refresh();
  assert.equal(await f.page.locator('.ci-hovercard').count(), 0);
  assert.equal(await link.getAttribute('interestfor'), null);
  await link.focus();
  const plain = f.page.locator('#row-tooltip:popover-open');
  await plain.waitFor();
  assert.doesNotMatch(await plain.innerText(), /unit tests/);
  assert.deepEqual(f.errors, []);
});
