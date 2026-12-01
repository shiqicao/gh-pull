import test from 'node:test';
import assert from 'node:assert/strict';
import { stackIndex, stackRows } from '../public/dependencies.js';
const pr = (number, base = null, extra = {}) => ({ id: 'id'+number, number, branch: 'b'+number, baseBranch: base ? 'b'+base : 'main', defaultBranch:'main', repo:'org/repo', branchRepository:'org/repo', status:'OPEN', ...extra });
test('global graph projects local DFS rails and reciprocal cross-group links', () => {
  const [a,b,c,d,e] = [pr(1),pr(2,1),pr(3,1),pr(4,2),pr(5,1)];
  const index = stackIndex([e,c,d,b,a]);
  const rows = stackRows([c,a,b], index);
  assert.deepEqual(rows.map(n=>n.pr.number),[1,2,3]);
  assert.deepEqual(rows.map(n=>n.chain),[[],[false],[true]]);
  assert.deepEqual(rows[0].crossKids.map(n=>n.pr.number),[5]);
  assert.equal(stackRows([d,e],index)[0].crossParent,b);
  assert.equal(index.get(d.id).stackKey,index.get(a.id).stackKey);
});
test('same branch in another repository or fork is not a parent; preferred open head is newest', () => {
  const p = pr(1), c = pr(2,1), duplicate = pr(3,null,{branch:p.branch,updatedAt:'2026-11-30'});
  for (const other of [pr(4,null,{branch:p.branch,repo:'other/repo'}),pr(5,null,{branch:p.branch,branchRepository:'fork/repo'})])
    assert.equal(stackIndex([other,c]).get(c.id).parent,undefined);
  assert.equal(stackIndex([p,c,duplicate]).get(c.id).parent.pr,duplicate);
  assert.equal(stackIndex([p,c,{...duplicate,status:'CLOSED'}]).get(c.id).parent.pr,p);
});
test('missing siblings share an unloaded root; no chip for confirmed non-PR bases; cycles terminate', () => {
  const target = {id:'missing',number:240,status:'MERGED'};
  const a=pr(1,240,{dependencyParent:target}), b=pr(2,240,{dependencyParent:target});
  const idx=stackIndex([a,b,pr(3,4),pr(4,3),pr(5,42,{baseHasNoPull:true})]);
  assert.equal(idx.get(a.id).stackKey,idx.get(b.id).stackKey);
  assert.equal(idx.get(a.id).highlight,true);
  assert.equal(idx.get(a.id).missing.reason,'merged');
  assert.equal(idx.get('id5').missing,undefined);
  assert.equal(stackRows([...idx.values()].map(n=>n.pr),idx).length,5);
});

test('API normalization preserves base branch and fork repository identity', async () => {
  const { normalizePullRequest } = await import('../pull-request.js');
  const normalized = normalizePullRequest({ id: 'x', headRefName: 'feature', baseRefName: 'parent',
    headRepository: { nameWithOwner: 'fork/repo' }, repository: { nameWithOwner: 'org/repo' },
    commits: { nodes: [] }, labels: { nodes: [] } });
  assert.equal(normalized.baseBranch, 'parent');
  assert.equal(normalized.branchRepository, 'fork/repo');
});

import { createGitHub } from '../github.js';
test('hidden parent lookup is cached, ignores forks/default branches and tolerates failures', async () => {
  const raw = { id: 'child', number: 516, state: 'OPEN', isDraft: false, headRefName: 'child', baseRefName: 'parent',
    repository: { nameWithOwner: 'org/repo', defaultBranchRef: { name: 'main' } },
    headRepository: { nameWithOwner: 'org/repo' }, commits: { nodes: [] }, labels: { nodes: [] } };
  for (const state of ['OPEN', 'CLOSED', 'MERGED', 'fork', 'failure', 'ambiguous', 'truncated']) {
    let lookups = 0;
    const list = createGitHub({ getToken: async () => 'test', fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      if (body.query.includes('query DependencyParents')) {
        lookups++;
        assert.match(body.query, /states: \[OPEN, CLOSED, MERGED\]/);
        assert.equal(body.variables.branch0, 'parent');
        assert.equal(body.variables.owner0, 'org');
        assert.equal(body.variables.repo0, 'repo');
        if (state === 'failure') return new Response('', { status: 500 });
        const parent = { id: 'parent', number: 488, state: ['CLOSED', 'MERGED'].includes(state) ? state : 'OPEN', headRefName: 'parent', headRepository: { nameWithOwner: state === 'fork' ? 'fork/repo' : 'org/repo' } };
        return Response.json({ data: { p0: { pullRequests: { pageInfo: { hasNextPage: state === 'truncated' }, nodes: state === 'ambiguous' ? [parent, { ...parent, id: 'other' }] : [parent] } } } });
      }
      return Response.json({ data: { viewer: { login: 'viewer' }, search: { issueCount: 2, pageInfo: {}, nodes: [raw, { ...raw, id: 'root', baseRefName: 'main' }] } } });
    } });
    for (let i = 0; i < 2; i++) {
      const result = await list({ query: 'is:pr' });
      assert.equal(result.items[0].dependencyParent?.number ?? null, ['OPEN', 'CLOSED', 'MERGED', 'ambiguous', 'truncated'].includes(state) ? 488 : null);
      if (state === 'MERGED') assert.equal(result.items[0].dependencyParent.status, 'MERGED');
      assert.equal(result.items[1].dependencyParent, null);
    }
    assert.equal(lookups, 1);
  }
});

test('successful merge invalidates the cached dependency parent state', async () => {
  let merged = false, lookups = 0;
  const parent = { id: 'parent', __typename: 'PullRequest', number: 42, state: 'OPEN', isDraft: false,
    author: { login: 'alice' }, headRefName: 'parent', headRefOid: 'a'.repeat(40), mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    repository: { nameWithOwner: 'org/repo', defaultBranchRef: { name: 'main' }, viewerPermission: 'WRITE', squashMergeAllowed: true },
    headRepository: { nameWithOwner: 'org/repo' }, commits: { nodes: [] }, labels: { nodes: [] } };
  const child = { ...parent, id: 'child', number: 43, headRefName: 'child', baseRefName: 'parent' };
  const list = createGitHub({ getToken: async () => 'test', fetchImpl: async (_url, options) => {
    const { query } = JSON.parse(options.body);
    if (query.includes('query DependencyParents')) {
      lookups++;
      return Response.json({ data: { p0: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [{ ...parent, state: merged ? 'MERGED' : 'OPEN' }] } } } });
    }
    if (query.includes('mutation')) {
      merged = true;
      return Response.json({ data: { mergePullRequest: { pullRequest: { id: parent.id, state: 'MERGED', updatedAt: new Date().toISOString() } } } });
    }
    if (query.includes('node(id:')) return Response.json({ data: { node: parent, viewer: { login: 'alice' } } });
    return Response.json({ data: { viewer: { login: 'alice' }, search: { issueCount: 1, pageInfo: {}, nodes: [child] } } });
  } });
  assert.equal((await list({ query: 'is:pr' })).items[0].dependencyParent.status, 'OPEN');
  await list.merge({ id: parent.id, headOid: parent.headRefOid, mergeMethod: 'SQUASH' });
  assert.equal((await list({ query: 'is:pr' })).items[0].dependencyParent.status, 'MERGED');
  assert.equal(lookups, 2);
});

test('a hidden parent preserves the loaded grandparent’s stack identity', () => {
  const root = pr(248);
  const child = pr(252,251,{dependencyParent:{id:'251',number:251,status:'OPEN',baseBranch:root.branch},dependencySearchComplete:true});
  const idx = stackIndex([root,child]);
  assert.equal(idx.get(child.id).stackKey, idx.get(root.id).stackKey);
  assert.equal(idx.get(child.id).missing.reason, 'filtered out');
  assert.equal(idx.get(child.id).parent, undefined);
});
