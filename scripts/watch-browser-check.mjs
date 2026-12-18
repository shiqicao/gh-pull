import test from 'node:test';
import assert from 'node:assert/strict';
import { browserFixture } from './browser-fixture.mjs';

import { scenario3a } from './dependency-fixtures.mjs';

async function fixture(t, result, stacked = false) {
  const pr = {
    id: 'pr',
    number: 478,
    title: 'Standardize Nyx logging to pino',
    repo: 'example/demo',
    author: 'bob',
    status: 'OPEN',
    checks: 'PENDING',
    review: 'NONE',
    url: 'https://github.com/example/demo/pull/478',
    reviewers: [],
    labels: [],
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };
  const snapshot = {
    id: pr.id,
    state: 'OPEN',
    title: pr.title,
    head: 'abc',
    mergeable: 'MERGEABLE',
    ci: 'PENDING',
    events: [],
  };
  const items = stacked ? [scenario3a[0], { ...scenario3a[1], id: pr.id }, scenario3a[2]] : [pr];
  const list = async () => ({ viewer: 'alice', items, total: items.length, pageInfo: { hasNextPage: false } });
  const { page, origin, errors } = await browserFixture(t, { list });
  await page.route('**/api/pulls/watch?*', (route) => route.fulfill({ json: { viewer: 'alice', items: [snapshot] } }));
  await page.addInitScript((result) => {
    window.alerts = [];
    window.Notification = class {
      static permission = 'default';
      static async requestPermission() {
        return (this.permission = result);
      }
      close() {}
      constructor(title, options) {
        window.latestWatchNotification = this;
        window.alerts.push({ title, ...options });
      }
    };
  }, result);
  await page.clock.install();
  await page.goto(origin);
  const entry = page.locator('.dependency-node').nth(stacked ? 1 : 0);
  await entry.locator('.pr-title').waitFor();
  const bell = entry.locator('.watch-split button').first(),
    panel = page.locator('.watch-panel');
  await entry.locator('.pr-title').focus();
  await bell.focus();
  await bell.click();
  assert.equal((await panel.boundingBox()).width, 300);
  assert.equal((await bell.boundingBox()).width, 24);
  t.after(() => assert.deepEqual(errors, []));
  return { page, panel, bell, entry, snapshot, next: () => page.clock.fastForward(61000) };
}

test('Once coalesces human review and CI, then disarms; Always survives changes and stops on close', async (t) => {
  const { page, panel, bell, snapshot, next } = await fixture(t, 'granted');
  await panel.getByText('Once', { exact: true }).click();
  await page.waitForFunction(() => localStorage.getItem('gh-pull:watch:alice')?.includes('abc'));
  snapshot.ci = 'SUCCESS';
  snapshot.events = ['bob', 'alice', 'robot'].map((actor, i) => ({
    actor,
    id: `r${i}`,
    type: 'PullRequestReview',
    state: 'APPROVED',
    bot: i === 2,
    at: '2099-01-01',
  }));
  await next();
  await page.waitForFunction(() => window.alerts.length === 1);
  const [alert] = await page.evaluate(() => window.alerts);
  assert.match(alert.body, /bob approved · Checks passed/);
  assert.doesNotMatch(alert.body, /alice|robot/);
  assert.equal(await page.locator('#watch-pill').innerText(), 'No PRs watched');
  await bell.hover();
  await page.getByRole('button', { name: 'Choose alert mode' }).click();
  assert.equal((await panel.boundingBox()).width, 292);
  snapshot.events = [];
  await page.getByRole('menuitemradio', { name: /Always/ }).click();
  await page.waitForFunction(() => localStorage.getItem('gh-pull:watch:alice')?.includes('abc'));
  snapshot.mergeable = 'CONFLICTING';
  await next();
  await page.waitForFunction(() => window.alerts.length === 2);
  assert.match(await page.locator('#watch-pill').innerText(), /Watching 1/);
  assert.match(await page.evaluate(() => window.alerts[1].body), /Always: still watching #478/);
  snapshot.state = 'CLOSED';
  await next();
  await page.waitForFunction(() => document.querySelector('#watch-pill').textContent.includes('No PRs'));
});

test('blocked watch shows recovery steps and keeps in-page alerts; dismissed prompt remains off', async (t) => {
  const { page, panel, snapshot, next } = await fixture(t, 'denied');
  await panel.getByText('Always', { exact: true }).click();
  await page.getByText('Notifications are blocked for this site', { exact: true }).waitFor();
  assert.equal((await panel.boundingBox()).width, 320);
  const slash = page.locator('.watch-icon path').last();
  assert.deepEqual(await slash.evaluate((p) => [p.namespaceURI, p.getBBox().width]), [
    'http://www.w3.org/2000/svg',
    11.5,
  ]);
  await panel.getByText('Got it').click();
  await page.waitForFunction(() => localStorage.getItem('gh-pull:watch:alice')?.includes('abc'));
  snapshot.ci = 'FAILURE';
  await next();
  await page.waitForFunction(() => document.title.startsWith('(1)'));
  assert.deepEqual(await page.evaluate(() => window.alerts), []);
  await page.locator('#watch-pill').click();
  await page.getByText('Stop all', { exact: true }).click();
  const dismissed = await fixture(t, 'default');
  await dismissed.panel.getByText('Once', { exact: true }).click();
  assert.equal(await dismissed.page.locator('#watch-pill').innerText(), 'No PRs watched');
});

test('mobile explainer survives scroll and delayed tooltip; alert click preserves filters for a missing row', async (t) => {
  const { page, panel, bell, snapshot, next } = await fixture(t, 'granted');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 670 });
  await bell.click();
  await page.clock.runFor(800);
  assert.equal(await panel.isVisible(), true);
  await panel.getByText('Once', { exact: true }).click();
  await page.waitForFunction(() => localStorage.getItem('gh-pull:watch:alice')?.includes('abc'));
  snapshot.ci = 'SUCCESS';
  await next();
  await page.waitForFunction(() => window.alerts.length === 1);
  await page.route('**/api/pulls?*', (route) =>
    route.fulfill({ json: { viewer: 'alice', items: [], total: 0, pageInfo: { hasNextPage: false } } }),
  );
  await page.locator('#refresh').click();
  await page.locator('.pr-title').waitFor({ state: 'detached' });
  const result = await page.evaluate(() => {
    const filters = () => [location.href, localStorage.getItem('gh-pull:last-query')];
    const before = filters();
    let opened;
    window.open = (url) => {
      opened = url;
    };
    window.latestWatchNotification.onclick();
    return { before, after: filters(), opened };
  });
  assert.deepEqual(result.before, result.after);
  assert.equal(result.opened, 'https://github.com/example/demo/pull/478');
});

test('even-row watch edge and pulse preserve the stripe and active stack tint', async (t) => {
  const { page, panel, entry, snapshot, next } = await fixture(t, 'granted', true);
  await panel.getByText('Always', { exact: true }).click();
  await page.waitForFunction(() => localStorage.getItem('gh-pull:watch:alice')?.includes('abc'));
  assert.equal(await entry.evaluate((e) => e.matches(':nth-child(even)')), true);
  await page.locator('#watch-pill').focus();
  await page.mouse.move(0, 0);
  for (const lit of [false, true]) {
    if (lit) await page.locator('.dependency-node').first().hover();
    await page.waitForFunction(
      (lit) => document.querySelectorAll('.dependency-node')[1].classList.contains('stack-lit') === lit,
      lit,
    );
    await entry.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
    const background = await entry.evaluate((e) => getComputedStyle(e).backgroundColor);
    snapshot.ci = lit ? 'FAILURE' : 'SUCCESS';
    await next();
    await entry.locator('xpath=self::*[contains(@class,"watch-unseen")]').waitFor();
    assert.equal(
      await entry.evaluate((e) => e.getAnimations().some((a) => a.effect.getTiming().iterations === 2)),
      true,
    );
    await entry.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
    assert.deepEqual(
      await entry.evaluate((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).boxShadow.includes('3px')]),
      [background, true],
    );
    await entry.hover();
    await page.waitForFunction(() => !document.querySelector('.watch-unseen'));
  }
});
