import test from 'node:test';
import assert from 'node:assert/strict';
import { browserFixture } from './browser-fixture.mjs';

async function fixture(t, result) {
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
  const list = async () => ({ viewer: 'alice', items: [pr], total: 1, pageInfo: { hasNextPage: false } });
  const { page, origin, errors } = await browserFixture(t, { list });
  await page.route('**/api/pulls/watch?*', (route) => route.fulfill({ json: { viewer: 'alice', items: [snapshot] } }));
  await page.addInitScript((result) => {
    window.alerts = [];
    window.Notification = class {
      static permission = 'default';
      static async requestPermission() {
        return (this.permission = result);
      }
      constructor(title, options) {
        window.alerts.push({ title, ...options });
      }
    };
  }, result);
  await page.clock.install();
  await page.goto(origin);
  await page.locator('.pr-title').waitFor();
  const bell = page.locator('.watch-split button').first(),
    panel = page.locator('.watch-panel');
  await page.locator('.pr-title').focus();
  await bell.focus();
  await bell.click();
  assert.equal((await panel.boundingBox()).width, 300);
  assert.equal((await bell.boundingBox()).width, 24);
  t.after(() => assert.deepEqual(errors, []));
  return { page, panel, bell, snapshot, next: () => page.clock.fastForward(61000) };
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
  snapshot.state = 'CLOSED';
  await next();
  await page.waitForFunction(() => document.querySelector('#watch-pill').textContent.includes('No PRs'));
});

test('blocked watch shows recovery steps and keeps in-page alerts; dismissed prompt remains off', async (t) => {
  const { page, panel, snapshot, next } = await fixture(t, 'denied');
  await panel.getByText('Always', { exact: true }).click();
  await page.getByText('Notifications are blocked for this site', { exact: true }).waitFor();
  assert.equal((await panel.boundingBox()).width, 320);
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
