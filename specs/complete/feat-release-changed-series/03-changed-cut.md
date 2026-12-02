---
github_issue_id: "#19"
---

# Phase 3 — Cutting, pushing, `--json` and partial failure ✅

> Spec: [00-overview.md](00-overview.md) · **Status:** Done

**Goal:** `--changed --yes` runs each check group once, then cuts each series
in turn. `--push` pushes the branch once and then one tag per push. A partial
failure keeps what was cut and says so.

## Tasks

- [x] `release.cjs`: with `--yes`, preflight the clean tree, check that no
      planned tag exists, and check the root's postversion rule. Then run the
      resolved groups once, with `RELEASE_SERIES`. A failure stops before
      anything is written.
- [x] Replace phase 2's temporary `--changed --yes is not built yet`
      refusal. With no `release.checks`, run `release.test` once, as the one
      group (phase 2 already plans it that way).
- [x] Cut each series through the existing `buildPlan` and `execute`, with
      `skipTests` set and no pushes. Pass `RELEASE_CHECKS_DONE=1` to the
      root's `<pm> version`. `preTag` hooks still run per series.
- [x] On cut N failing, throw a Refusal that names the cut series (with
      their tags) and the uncut ones, keeping the existing restore hint for
      the failed package.
- [x] `--push`: one `git push origin <branch>`, then `git push origin <tag>`
      for each cut, in cut order. Never `--tags` or `--follow-tags`.
- [x] `--json`: `{series: [{name, version, tag, baseTag, commits, commit}],
      checks: [...], pushed}` on stdout, everything else on stderr.
- [x] README: document `--changed`, `release.rootName`, `release.checks`,
      `release.changeIgnore`, `RELEASE_SERIES` and `RELEASE_CHECKS_DONE`
      (with a `preversion` example that honours it). Update `release.cjs`'s
      header comment.
- [x] Copy the changed files to `scripts/`.
- [x] Tests: `--yes` cuts both (two commits, two tags, package first);
      `--push` to a bare remote (a branch push, then one push per tag); a
      failing group cuts nothing (no bump, notes, commit or tag); three
      groups each run exactly once with both series cut, and `*` plus
      pkg-only run with only the package cut (count via a marker file).
      Partial failure: the root's `preversion` exits 1, the package tag and
      commit remain, and a re-run plans only the root. Check the `--json`
      shape. The existing tests pass unchanged. Run `pnpm test`, green.
