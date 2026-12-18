import test from 'node:test';
import assert from 'node:assert/strict';
import { changes } from '../public/watch-events.js';

const watch = { start: Date.parse('2026-01-01'), head: 'a', ci: 'PENDING', mergeable: 'MERGEABLE', seen: ['old'] };
const pr = { head: 'a', ci: 'PENDING', mergeable: 'MERGEABLE', events: [] };
const event = { type: 'IssueComment', at: '2026-01-02', actor: 'Bob', id: 'new' };
test('watch alerts ignore self, bots, old/seen events, edits and pending reviews', () => {
  const events = [
    { actor: 'Alice' },
    { bot: true },
    { at: '2025-01-01' },
    { id: 'old' },
    { type: 'LabeledEvent' },
    { type: 'PullRequestReview', state: 'PENDING' },
  ].map((e) => ({ ...event, ...e }));
  assert.deepEqual(changes({ ...pr, head: 'b', events }, watch, 'alice'), []);
});
test('outcomes coalesce with terminal CI and new conflicts; merge does not double report closed', () => {
  const events = ['Thread', 'ReadyForReviewEvent', 'ClosedEvent', 'MergedEvent'].map((type) => ({ ...event, type }));
  assert.deepEqual(
    changes({ ...pr, events, state: 'MERGED', ci: 'FAILURE', mergeable: 'CONFLICTING' }, watch, 'alice'),
    [
      'Bob opened a review thread',
      'Bob marked ready for review',
      'Bob merged the PR',
      'Checks failed',
      'Merge conflict appeared',
    ],
  );
  assert.deepEqual(changes({ ...pr, ci: 'SUCCESS' }, { ...watch, ci: 'SUCCESS' }, 'alice'), []);
});
