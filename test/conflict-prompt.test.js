import test from 'node:test';
import assert from 'node:assert/strict';
import { conflictPrompt } from '../public/model.js';

test('fork prompt identifies the head repository and keeps multiline titles on the metadata line', () => {
  const pr = { number: 4, repo: 'org/app', branchRepository: 'contributor/app', title: 'Fix "focus"\nfor menus', branch: 'topic', baseBranch: 'develop' };
  const [header, ...steps] = conflictPrompt(pr).split('\n');
  assert.equal(header, `Resolve the merge conflicts on PR #4 in org/app (head: contributor/app): ${JSON.stringify(pr.title)}.`);
  assert.equal(steps.length, 5);
  assert.doesNotMatch(conflictPrompt({ ...pr, branchRepository: 'Org/App' }), /\(head:/);
});

test('conflict prompt uses this PR and its actual base, not the default branch', () => {
  const prompt = conflictPrompt({ number: 321, repo: 'org/project', title: 'Fix A & B', branch: 'fix/a-b', baseBranch: 'release/4' });
  assert.deepEqual(prompt.split('\n'), [
    'Resolve the merge conflicts on PR #321 in org/project: "Fix A & B".',
    '1. git fetch origin, then check out fix/a-b.',
    '2. Update it from origin/release/4 (rebase; merge instead if others push to this branch).',
    '3. Resolve each conflict, keeping the intent of both sides. Ask me if a conflict is ambiguous.',
    '4. Run the build, tests and linters, and fix anything the update broke.',
    '5. Push (--force-with-lease after a rebase) and summarize what you chose in each conflicted file.',
  ]);
});
