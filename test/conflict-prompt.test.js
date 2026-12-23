import test from 'node:test';
import assert from 'node:assert/strict';
import { conflictPrompt } from '../public/model.js';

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
