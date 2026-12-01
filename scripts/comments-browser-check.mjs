import test from 'node:test';
import assert from 'node:assert/strict';
import { browserFixture } from './browser-fixture.mjs';
import { ApiError } from '../github.js';

test('quick comments preserve drafts, post explicitly, keep thread counts and recover failures', async t => {
  let pr = { id: 'comment', number: 1, title: 'Quick comment fixture', url: 'https://github.com/example/demo/pull/1', repo: 'example/demo', author: 'bob', status: 'OPEN', checks: 'NONE', review: 'NONE', labels: [], reviewers: [], additions: 1, deletions: 0, createdAt: '2026-01-01', updatedAt: '2026-01-01', commentCount: 3, reviewThreadCounts: { resolved: 1, total: 2 } };
  const list = async () => ({ viewer: 'alice', items: [pr], total: 1, pageInfo: { hasNextPage: false } });
  list.reviewCounts = async () => ({ items: [pr] });
  list.viewer = async () => 'alice';
  let calls = 0, release;
  list.addComment = async input => {
    calls++; assert.deepEqual(input, { id: 'comment', body: '**Thanks!**' });
    if (calls === 1) throw new ApiError('Comment denied.');
    await new Promise(resolve => { release = resolve; });
    pr = { ...pr, commentCount: 4, updatedAt: '2026-10-28' };
    return { id: pr.id, commentCount: pr.commentCount, updatedAt: pr.updatedAt };
  };
  const savedViews = { list: async () => [], quickComments: async () => [{ id: 'review', label: 'Ask for review', body: '@claude_review\n\n' }, { id: 'build', label: 'Build', body: '[build]' }] };
  const { page, origin, errors } = await browserFixture(t, { list, savedViews });
  await page.goto(origin);
  const trigger = page.locator('.comment-count'), dialog = page.getByRole('dialog', { name: 'Quick comment', exact: true });
  await trigger.click();
  const field = dialog.getByRole('textbox', { name: 'Comment', exact: true });
  const post = dialog.getByRole('button', { name: 'Post comment', exact: true });
  assert.equal(await post.isDisabled(), true);
  const chip = dialog.getByRole('button', { name: /^Ask for review,/ });
  await page.evaluate(() => document.fonts.ready);
  for (const selected of [false, true]) {
    if (selected) await chip.click();
    const offsets = await chip.evaluate(button => {
      const center = rect => rect.top + rect.height / 2;
      const middle = center(button.getBoundingClientRect());
      const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      let text;
      while ((text = walker.nextNode()) && !text.textContent.trim()) {}
      const range = document.createRange(); range.selectNodeContents(text);
      const icon = button.querySelector('svg');
      return { label: center(range.getBoundingClientRect()) - middle, check: icon ? center(icon.getBoundingClientRect()) - middle : null };
    });
    assert.ok(Math.abs(offsets.label) <= 1, `label offset ${offsets.label}px (selected=${selected})`);
    if (selected) assert.ok(offsets.check !== null && Math.abs(offsets.check) <= 1, `check offset ${offsets.check}px`);
  }
  await dialog.getByRole('button', { name: /^Build,/ }).click();
  assert.equal(await dialog.locator('.in-draft svg').count(), 2);
  assert.equal(await chip.getAttribute('aria-label'), 'Ask for review, already in draft');
  await chip.click();
  assert.equal(await field.inputValue(), '@claude_review\n[build]');
  await field.fill('[build]');
  assert.equal(await dialog.locator('.in-draft').count(), 1);
  await field.fill('**Thanks!**'); assert.equal(calls, 0);
  await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
  await trigger.locator('.comment-draft-dot').waitFor();
  assert.match(await trigger.getAttribute('data-tooltip'), /^Continue draft comment/);
  await trigger.click(); assert.equal(await field.inputValue(), '**Thanks!**');
  await post.click(); await dialog.getByRole('alert').waitFor();
  assert.equal(await field.inputValue(), '**Thanks!**');
  await field.press('Control+Enter');
  await dialog.getByRole('button', { name: 'Posting…' }).waitFor();
  assert.equal(await field.isDisabled(), true);
  await field.press('Control+Enter'); assert.equal(calls, 2);
  release(); await dialog.waitFor({ state: 'hidden' });
  assert.equal(await trigger.locator('.comment-unresolved').innerText(), '1');
  assert.equal(await trigger.locator('.comment-total').innerText(), '2');
  assert.equal(await trigger.locator('.comment-draft-dot').count(), 0);
  assert.match(await trigger.getAttribute('data-tooltip'), /^Add a comment/);
  assert.match(await trigger.getAttribute('data-tooltip'), /4 total comments/);
  await trigger.click(); assert.equal(await field.inputValue(), '');
  await page.setViewportSize({ width: 320, height: 700 });
  // A viewport resize is delivered asynchronously; check the repositioned panel.
  await page.waitForFunction(() => {
    const box = document.querySelector('.comment-popover:popover-open')?.getBoundingClientRect();
    return innerWidth === 320 && box && box.left >= 0 && box.right <= innerWidth;
  });
  if (process.env.GH_PULL_SCREENSHOTS) await page.screenshot({ path: '/tmp/gh-pull-quick-comment-preview.png' });
  assert.deepEqual(errors, []);
});
