# Comparing the stack view to the artboard

The browser fixture in `scripts/dependencies-browser-check.mjs` uses the eight PRs from the “PR stacks across groups” handoff. It runs offline and does not need a GitHub account. Ordinary CI checks the rail geometry, chip measurements, reciprocal jumps, focus, reduced motion, missing-base lookup, theme contrast and narrow layouts.

For a direct comparison with the original, extract the designer’s ZIP (including its sibling scripts), then run:

```sh
GH_PULL_STACK_MOCK='/absolute/path/to/Stacks.dc.html' node --test scripts/dependencies-browser-check.mjs
```

This also renders the actual HTML reference, waits for fonts to settle, compares the dark-mode chip styles and per-row rail geometry, and captures the same author group at 1280px. Inspect `/tmp/gh-pull-stack-reference.png` and `/tmp/gh-pull-stack-actual.png` side by side. The latter is the source for `docs/features/stacks-across-groups.png`.

The prototype-only controls and explanatory legend are not part of the dashboard. Production keeps the dashboard’s column widths, Diff and Reviewers columns, age coloring and existing actions, including title editing, comments, reviewer management and branch copying.
