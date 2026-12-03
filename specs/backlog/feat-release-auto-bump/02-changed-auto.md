---
github_issue_id: "#22"
---

# Phase 2 — `--changed --auto`: plan, JSON, major guard, cut ⬜

> Spec: [00-overview.md](00-overview.md)

**Goal:** `release.cjs --changed --auto` plans and cuts every changed series
with its inferred bump, explains each bump, and guards inferred majors.

## Tasks

- [ ] Add `--auto` and `--allow-major` to `parseChangedArgs`. Add `auto`
      and `allow-major` to `RESERVED`. `--allow-major` without `--auto`
      refuses, since it has nothing to allow
- [ ] In `gatherSeries`, before `resolveChanged`, give each changed series
      that is not flagged or skipped its inferred bump. Record
      `bumpReason.source` as `inferred` or `explicit` (Decision 6)
- [ ] Add the major guard: a pure `guardMajors(series, { yes, allowMajor,
      autoMajor })` that refuses before checks or cuts, naming each series
      and its deciding commits (Decision 5)
- [ ] Extend `formatChangedPlan` with the bump, the `← deciding commits`
      text (at most 3, then `+N more`) and the `unparsed:` lines (Decision 9)
- [ ] Add `bump` and `bumpReason` to `changedSummary` (JSON)
- [ ] Extend `test/release-changed.test.js` (git fixture repos) with:
      chore-only gives patch; one feat gives minor and the plan names it;
      `fix!:` plans major and `--yes` refuses until `--allow-major` or
      `autoMajor: true`, with nothing cut on the refusal; two series with
      different inferred bumps are both cut correctly in one run; an
      explicit flag overrides inference; `--skip` still skips; the JSON
      carries `bump` and `bumpReason`
- [ ] Add a stays-silent test: under `--auto`, an unchanged series is not
      cut, has no bump in the plan or JSON, and causes no refusal
- [ ] Run `pnpm test`; it must be green
