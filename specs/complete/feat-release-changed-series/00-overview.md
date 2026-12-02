---
github_identifier: "#16"
github_url: "https://github.com/SkitterByte/skittership/issues/16"
---

# One command that releases every changed series

> **Type:** Feature
> **Name:** feat-release-changed-series
> **Tracker:** https://github.com/SkitterByte/skittership/issues/16
> **Author:** Reuben Greaves
> **Raised:** 2026-12-02
> **Area:** assets/scripts/release.cjs, assets/scripts/lib/config.cjs, assets/scripts/lib/git-commits.cjs, README.md (and the dogfood copies under scripts/), test/release-command.test.js, test/release-changed.test.js (new)

## Summary

A monorepo with a root product and separately tagged packages can cut every
series that changed with one `release.cjs --changed` command. Each check group
runs once, and the root's `preversion` checks are not repeated.

## Problem

A consuming monorepo has two release series on one `main`: the root (`v*`,
`excludePaths: ["services/**"]`) and the package `tendering` (`tendering-v*`).
Today a release takes one command per series, and neither command checks
whether its series changed. A root release is cut even when every commit since
the last `v*` tag touched only `specs/**`. The checks also run twice: the root's
`preversion` runs the full validation, then the package's `release.test` runs
its own suites. The consumer currently runs both cuts by hand, one after the
other (from the consumer's handoff, 2026-12-02).

## Acceptance criteria

- On a fixture repo with a root series and one package,
  `--changed --root minor --pkg patch` plans both. `--yes` cuts both, as two
  commits with two tags, package first. `--push` pushes the branch once, then
  one `git push` per tag, in cut order.
- A root series whose only commits since its tag touch `changeIgnore` paths is
  unchanged. Flagging it refuses, and `--force` cuts it.
- A package's own `chore(release): <tag>` commit does not mark the root as
  changed.
- A changed series with no flag is refused by name, every such series in one
  line. `--skip <series>` gets past that. An unknown series in a flag or
  `--skip` refuses and lists the known ones. Nothing left to cut refuses.
- A failing check group cuts nothing: no bump, no notes, no commit, no tag.
- With three groups (`*`, root-only, pkg-only) and both series cut, each
  group's command runs exactly once. With only the package cut, `*` and
  pkg-only run. Each group sees `RELEASE_SERIES`.
- The root's `<pm> version` runs with `RELEASE_CHECKS_DONE=1`, and its
  `version` hook still writes the notes.
- If the second cut fails after the first succeeds, the first commit and tag
  remain, and the error names what was cut and what was not. A re-run plans
  only the second series.
- In single-series mode with `release.checks` set, the series' groups replace
  `release.test`, and `--skip-tests` skips them. With no `release.checks`, the
  single-series mode behaves exactly as before, and the existing tests pass
  unchanged.

## Decisions

1. **Series are the root plus every `packages` entry.** The root's key is
   `release.rootName` (default `root`). A config where `rootName` equals a
   package name refuses. Series flags are `--<series>`.
   **A series name that collides with a reserved flag** (`yes`, `push`, `json`,
   `force`, `skip`, `changed`, `skip-tests`, `skip-hooks`, `allow-postversion`)
   refuses only in `--changed` mode, so an existing config that is legal today
   stays legal.
2. **A series has changed when at least one commit since its nearest ancestor
   tag, in its own scheme, touches its paths.** For a package, those are its
   `paths`. For the root, they are everything outside `excludePaths`. Both
   drop files that match `release.changeIgnore` before judging. Detection
   reuses `attributionFor`, `exclusionFor`, `globMatcher` and the file walk in
   `lib/git-commits.cjs`. `changeIgnore` applies to change detection only;
   the notes generators keep their current scope. A series with no earlier
   tag counts as changed.
3. **This tool's own release commits are not a change.** A commit whose
   subject is exactly `chore(release): <tag>`, where `<tag>` is a version tag
   of a configured series, is skipped. That is a positive signal (the subject
   names a real series tag), not a guess from file paths. Rejected: leaving it
   to `changeIgnore`, because with no root `excludePaths` every package cut
   would mark the root as changed on the next run.
4. **Cut order: packages in config order, then the root.** A package cut is
   direct and rarely fails. The root goes through `<pm> version` and its
   hooks, so it carries the most risk and runs last. A failed root cut then
   leaves only the root for a re-run.
5. **Every cut stands alone.** Cut N's failure keeps the commits and tags of
   cuts 1…N-1. The error names the cut and uncut series. A re-run sees only
   the uncut ones as changed, because the cut ones now have their tags.
   Rejected: rolling back earlier cuts, because a deleted local tag is easy to
   miss and a kept one is correct.
6. **`release.checks` groups run once per run, before anything is written.**
   A run uses every group whose `series` includes a series being cut (`"*"`
   matches all). The groups run in config order, with `RELEASE_SERIES` set to
   the comma-separated series being cut. Any non-zero exit stops the run.
   Single-series mode uses the same groups when `release.checks` is set, and
   they replace `release.test`. `--skip-tests` skips the groups. `preTag`
   hooks still run per series, unchanged.
7. **`RELEASE_CHECKS_DONE=1` is set in the environment of `<pm> version`
   whenever check groups ran**, in either mode. It is documented as the switch
   a project's `preversion` hook honours. Rejected: `--ignore-scripts`,
   because it also skips the `version` hook that writes the notes.
8. **The single-series mode is otherwise untouched.** Its argv, plan, output
   and `--json` stay as they are.
9. **`--json` in `--changed` mode** prints
   `{series: [{name, version, tag, baseTag, commits, commit}], checks: [...], pushed}`.

## Solution overview

```
release.cjs --changed --<series> <patch|minor|major|x.y.z> [--<series> …]
            [--skip <series>]… [--force] [--yes] [--push] [--json]
```

`gather` grows a `gatherSeries` that resolves every series with its current and
next versions, its tag, its base tag, its shipping-commit count and its state
(changed, unchanged or skipped). Pure `resolveChanged(series, flags, skips,
force)` applies the refusals. `resolveChecks(checks, cutNames)` returns the
groups to run. With no `--yes`, the plan prints each series, then the check
groups, then the pushes. With `--yes`, the check groups run once, then each
series is cut through the existing `buildPlan` and `execute`, with tests
skipped and `RELEASE_CHECKS_DONE=1` passed to the root. `--push` runs after the
last cut and pushes the branch once, then each tag on its own.

```json
"release": {
  "rootName": "ereqs",
  "checks": {
    "shared":    { "command": "sh scripts/checks/shared.sh",    "series": "*" },
    "tendering": { "command": "sh scripts/checks/tendering.sh", "series": ["tendering"] }
  },
  "changeIgnore": ["specs/**", "*.md"]
}
```

## Impact

| Surface | Change | Detail |
|---------|--------|--------|
| CLI command | add | `release.cjs --changed --<series> <bump> … [--skip] [--force]` |
| CLI command | update | single-series `release.cjs`: `release.checks` groups replace `release.test` when set |
| Config key | add | `release.rootName`, `release.checks{name:{command,series}}`, `release.changeIgnore` |
| Env var | add | `RELEASE_SERIES` (to check groups), `RELEASE_CHECKS_DONE=1` (to `<pm> version`) |
| Business rule | add | changed = a commit since the series' base tag touches its paths, minus `changeIgnore` and minus the tool's own release commits |
| Docs | update | README release section, `config.cjs` header comment |

## Phases

Each phase lives in its own file in this folder. Status: ⬜ not started ·
🔄 in progress · ✅ done · ➖ cancelled.

| # | Phase | Status | File |
|---|-------|--------|------|
| 1 | Check groups + `RELEASE_CHECKS_DONE` in single-series mode | ✅ | [01-check-groups.md](01-check-groups.md) |
| 2 | Change detection and the `--changed` plan and refusals | ✅ | [02-changed-plan.md](02-changed-plan.md) |
| 3 | Cutting, pushing, `--json` and partial failure | ✅ | [03-changed-cut.md](03-changed-cut.md) |

## Open questions

- None

## Changelog

- 2026-12-02 — Spec created from the consumer's handoff. Cut order (packages,
  then root), ignoring the tool's own release commits, and the three-phase
  split were confirmed in grilling.
- 2026-12-02 — Phase 1: the `rootName`/package-name collision refuses only
  when `release.rootName` or `release.checks` is set, so a package already
  called `root` stays legal (Decision 1). Its tests live in a new
  `test/release-checks.test.js` rather than `release-command.test.js`.
- 2026-12-02 — Phase 2: a root whose `package.json` has no version (a
  private monorepo shell) is not a series in `--changed`, since it has
  nothing to release. With no `release.checks`, `release.test` runs once for
  the whole run, as a single group, and never once per series. `--yes`
  refuses until phase 3 builds the cut.
- 2026-12-02 — Phase 3: in `--changed`, `RELEASE_CHECKS_DONE=1` reaches the
  root whenever the run's checks ran, including the `release.test` fallback.
  Every cut series is preflighted (clean tree, no existing tag, postversion)
  before the checks run.
- 2026-12-02 — Completed; all phases done, tests green.
