---
github_issue_id: "#22"
---

# Phase 2 — `--changed --auto`: plan, JSON, major guard, cut ✅

> Spec: [00-overview.md](00-overview.md) · **Status:** Done

**Goal:** `release.cjs --changed --auto` plans and cuts every changed series
with its inferred bump, explains each bump, and guards inferred majors.

## Tasks

- [x] Add `--auto` and `--allow-major` to `parseChangedArgs`. Add `auto`
      and `allow-major` to `RESERVED`. `--allow-major` without `--auto`
      refuses, since it has nothing to allow
- [x] In `gatherSeries`, before `resolveChanged`, give each changed series
      that is not flagged or skipped its inferred bump. Record
      `bumpReason.source` as `inferred` or `explicit` (Decision 6)
- [x] Add the major guard: a pure `guardMajors(series, { yes, allowMajor,
      autoMajor })` that refuses before checks or cuts, naming each series
      and its deciding commits (Decision 5)
- [x] Extend `formatChangedPlan` with the bump, the `← deciding commits`
      text (at most 3, then `+N more`) and the `unparsed:` lines (Decision 9)
- [x] Add `bump` and `bumpReason` to `changedSummary` (JSON)
- [x] Extend `test/release-changed.test.js` (git fixture repos) with:
      chore-only gives patch; one feat gives minor and the plan names it;
      `fix!:` plans major and `--yes` refuses until `--allow-major` or
      `autoMajor: true`, with nothing cut on the refusal; two series with
      different inferred bumps are both cut correctly in one run; an
      explicit flag overrides inference; `--skip` still skips; the JSON
      carries `bump` and `bumpReason`
- [x] Add a stays-silent test: under `--auto`, an unchanged series is not
      cut, has no bump in the plan or JSON, and causes no refusal
- [x] Run `pnpm test`; it must be green

## Notes

- The commit walk runs `--no-merges`, so merge commits never reach
  inference. In practice, `unparsed` means free-form subjects.
- An explicit flag under `--auto` reads `<bump> (given)` in the plan.
