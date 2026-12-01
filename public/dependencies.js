// Resolve edges across the whole result set; grouping only changes their presentation.
const active = pr => ['OPEN', 'DRAFT'].includes(pr.status);
const key = (repo, branch) => JSON.stringify([repo.toLowerCase(), branch]);

// Shared with the list endpoint: use the same head when a branch was reused.
export function headLookup(items) {
  const heads = new Map();
  for (const pr of items) {
    if (!pr.branch || pr.branchRepository?.toLowerCase() !== pr.repo.toLowerCase()) continue;
    const k = key(pr.repo, pr.branch), old = heads.get(k);
    if (!old || Number(active(pr)) > Number(active(old)) || (active(pr) === active(old) && (pr.updatedAt ?? '') > (old.updatedAt ?? ''))) heads.set(k, pr);
  }
  return (repo, branch) => heads.get(key(repo, branch));
}

export function stackIndex(items) {
  const head = headLookup(items);
  const nodes = new Map(items.map(pr => [pr.id, { pr, children: [] }]));
  for (const n of nodes.values()) {
    const p = n.pr;
    if (!active(p) || !p.baseBranch || p.baseBranch === p.defaultBranch) continue;
    const target = head(p.repo, p.baseBranch) ?? p.dependencyParent;
    if (target?.id === p.id) continue;
    if (target && nodes.has(target.id) && active(nodes.get(target.id).pr)) n.parent = nodes.get(target.id);
    else if (target || (p.defaultBranch && !p.baseHasNoPull)) {
      n.missing = { target, reason: target?.status === 'MERGED' ? 'merged' : target?.status === 'CLOSED' ? 'closed' : target && p.dependencySearchComplete ? 'filtered out' : 'not loaded' };
    }
  }
  // A filtered parent may itself target a loaded ancestor. Keep that stack
  // identity without inventing a rendered edge across the missing row.
  function ancestor(n) {
    if (n.parent) return n.parent;
    const base = n.missing?.target?.baseBranch;
    return base && nodes.get(head(n.pr.repo, base)?.id);
  }
  const sizes = new Map();
  for (const n of nodes.values()) {
    const path = new Set(); let root = n;
    while (!root.stackKey) {
      path.add(root);
      const next = ancestor(root);
      if (!next || path.has(next)) {
        if (next && root.parent === next) root.parent = null;
        root.stackKey = key(root.pr.repo, root.missing?.target?.number ?? root.pr.number);
        break;
      }
      root = next;
    }
    for (const member of path) member.stackKey = root.stackKey;
    sizes.set(n.stackKey, (sizes.get(n.stackKey) ?? 0) + 1);
  }
  for (const n of nodes.values()) n.parent?.children.push(n);
  for (const n of nodes.values()) { n.children.sort((a,b) => a.pr.number - b.pr.number); n.highlight = sizes.get(n.stackKey) > 1; }
  return nodes;
}
export function stackRows(prs, index) {
  const ids = new Set(prs.map(p => p.id)), rows = [];
  function visit(n, chain) {
    const children = n.children.filter(c => ids.has(c.pr.id));
    rows.push({ ...n, chain, localKids: children.length, crossKids: n.children.filter(c => !ids.has(c.pr.id)), crossParent: n.parent && !ids.has(n.parent.pr.id) ? n.parent.pr : null });
    children.forEach((c,i) => visit(c, [...chain, i === children.length - 1]));
  }
  for (const p of prs) { const n = index.get(p.id); if (!ids.has(n.parent?.pr.id)) visit(n, []); }
  return rows;
}
