---
github_issue_id: "#17"
---

# Phase 1 — Check groups + `RELEASE_CHECKS_DONE` in single-series mode ✅

> Spec: [00-overview.md](00-overview.md) · **Status:** Done

**Goal:** `release.checks` is validated and, when set, replaces `release.test`
in the existing single-series mode. The root's `<pm> version` receives
`RELEASE_CHECKS_DONE=1`, and a config without `checks` behaves exactly as
before.

## Tasks

- [x] `config.cjs`: validate `release.checks` as an object of
      `{ command: non-empty string, series: "*" | non-empty string[] }`,
      `release.changeIgnore` as a non-empty array of globs, and
      `release.rootName` as a usable name. Use the existing `releaseError`
      style and document all three in the header comment.
- [x] `config.cjs`: refuse a `rootName` that equals a `packages` key.
- [x] `release.cjs`: add a pure `resolveChecks(checks, seriesNames)` that
      returns the matching groups in config order, each once (`"*"` matches
      every series).
- [x] `release.cjs`: in single-series mode with `release.checks` set, replace
      the `release.test` step with one verify step per resolved group. Pass
      `RELEASE_SERIES` to each, and honour `--skip-tests`. The root's
      series name is `rootName`.
- [x] `release.cjs`: when groups ran, set `RELEASE_CHECKS_DONE=1` in the
      environment of the `<pm> version` step.
- [x] Copy the changed files to `scripts/` (the dogfood copies).
- [x] Tests: config validation errors; `resolveChecks` (`*`, overlap, config
      order, no match); single-series fixtures, where groups replace
      `release.test`, `--skip-tests` skips them, and a failing group commits
      nothing. Assert that `<pm> version` sees `RELEASE_CHECKS_DONE=1` (a
      `preversion` that writes the env to a file) and that the version hook
      still writes notes. Add a stays-silent test: no `checks` means the plan
      is unchanged. Run `pnpm test`, green before the phase is done.

## Notes

- No typecheck step in this repo (see `.claude/rules/spec-planning.md`).
