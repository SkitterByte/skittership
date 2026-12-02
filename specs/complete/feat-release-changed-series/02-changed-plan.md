---
github_issue_id: "#18"
---

# Phase 2 — Change detection and the `--changed` plan and refusals ✅

> Spec: [00-overview.md](00-overview.md) · **Status:** Done

**Goal:** `release.cjs --changed …` without `--yes` decides which series
changed, applies every refusal, and prints the plan. It writes nothing.

## Tasks

- [x] `release.cjs`: parse `--changed`, `--<series> <bump>` (repeatable),
      `--skip <series>` (repeatable) and `--force` in a separate
      `parseChangedArgs`. `parseArgs` for single-series mode is unchanged.
      Refuse series names that collide with a reserved flag, but only here.
- [x] Add change detection for one series: walk `<baseTag>..HEAD` with files,
      drop `changeIgnore` files, skip commits whose subject is
      `chore(release): <tag>` for a known series tag, then judge with
      `attributionFor` (package) or `exclusionFor` (root, with
      `excludePaths`; every path counts when it is unset). No base tag counts
      as changed. Return the shipping-commit count.
      Comment the blind spot: a shallow clone (it reuses `nearestAncestorTag`,
      which unshallows on a miss).
- [x] Add a pure `resolveChanged(series, flags, skips, force)` with these
      refusals: a changed series that has no flag and no skip (name every
      one, in one line); a flag on an unchanged series without `--force`; an
      unknown series in a flag or `--skip` (list the known ones); nothing to
      cut; and `--push` without `--yes`.
- [x] Format the plan: for each series, the current → next version, the tag,
      the base tag, the commit count, and whether it is changed, unchanged or
      skipped. Then the check groups to run, then the pushes, in cut order
      (packages, then the root).
- [x] Copy the changed files to `scripts/`.
- [x] Tests (new `test/release-changed.test.js`): one fixture with a root and
      one package. Cover acceptance criteria 1 (plan), 2 (`changeIgnore`,
      plus `--force`) and 3 (an unflagged changed series is refused, and
      `--skip` gets past it). Cover the unknown-series and nothing-to-cut
      refusals. Check that a commit under a path shared by both series marks
      both, and that a package's `chore(release)` commit does not mark the
      root. Add a stays-silent test: a series with no earlier tag is
      changed, not refused. Run `pnpm test`, green.
