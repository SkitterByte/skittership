---
github_identifier: "#20"
github_url: "https://github.com/SkitterByte/skittership/issues/20"
---

# release.cjs infers each series' bump (--auto)

> **Type:** Feature
> **Name:** feat-release-auto-bump (the spec folder name — the handle you paste into `/spec-start`)
> **Tracker:** https://github.com/SkitterByte/skittership/issues/20
> **Author:** Reuben Greaves
> **Raised:** 2026-12-03
> **Area:** assets/scripts/release.cjs, assets/scripts/lib/infer-bump.cjs (new), assets/scripts/lib/config.cjs, src/init.js, scripts/ (installed copies), README.md, test/release-auto-bump.test.js (new), test/release-changed.test.js, test/release-checks.test.js

## Summary

`release.cjs --changed --auto` (and `release.cjs [<package>] auto`) works out
each changed series' semver bump from its own commits and shows the commit
that decided it. Cutting a release becomes one command with no hand-picked
bump.

## Problem

Today `release.cjs --changed` refuses with `changed with no bump: root`, so
someone reads `git log <lastTag>..main` and picks patch/minor/major by hand
for every series. The rule people apply is mechanical, and every input is
already parsed: `parseCommit` gives `{ type, breaking }`, and `--changed`
already computes each series' commit set. Raised by ereqs on 2026-12-03.

## Acceptance criteria

- A series whose commits since its last tag are only chore/ci/test (with or
  without `Release-Note: none`) plans **patch**.
- One `feat:` commit plans **minor**, and the plan names that commit.
- A user-facing `fix:` with a `Release-Note:` still plans **patch**.
- One `fix!:` commit plans **major**. `--yes` refuses without
  `--allow-major` or `release.autoMajor: true`.
- A 0.x series under the default `release.zeroMajor: "semver"` plans minor
  for a breaking change and patch for a feat. Under `"strict"` it follows the
  ≥1.0 rule.
- A non-Conventional commit counts as patch and is listed as `unparsed` in
  the plan.
- Two series with different inferred bumps are each cut correctly in one
  `--changed --auto --yes` run.
- An explicit `--<series> <bump>` overrides the inferred one, and `--skip`
  still skips.
- An unchanged series under `--auto` is not bumped and is not reported as
  needing a bump (stays-silent).
- `--json` carries `bump` and `bumpReason` for each series.
- The README and the release.cjs usage block document `--auto` and its rules.

## Decisions

1. **Only feat and breaking changes promote the bump.** A breaking change
   gives major, any `feat` gives minor, and anything else gives patch. A
   `Release-Note:` footer does **not** promote. This repo puts a note on every
   user-visible fix, so letting a note promote would make nearly every
   release minor. This narrows the original ask, and was confirmed on
   2026-12-03.
2. **Inference runs over the commit set `--changed` already uses**: the
   series' own paths, minus `changeIgnore`-only commits and this tool's
   `chore(release):` commits. `countChanges` becomes `selectChanges`, which
   returns those commits, and the count is its length. One computation means
   the count and the bump can never disagree.
3. **A pure `inferBump(commits, { current, zeroMajor })` lives in a new
   `scripts/lib/infer-bump.cjs`**. It returns
   `{ bump, decidedBy: [{hash, subject}], unparsed: [{hash, subject}] }`, and
   is unit-tested without git.
4. **Pre-1.0 versions:** `release.zeroMajor` is `"semver"` (the default) or
   `"strict"`. Under `semver` on `0.x`, breaking gives minor and feat gives
   patch. Under `strict`, 0.x follows the ≥1.0 rule (breaking → `1.0.0`).
5. **Major guard:** under `--yes`, an **inferred** major refuses unless
   `--allow-major` is given or `release.autoMajor: true` is set. The refusal
   names the series and its deciding commits, and fires before any check or
   cut, so nothing changes. A plan without `--yes` always shows the major. An
   **explicit** `--<series> major` / `major` is deliberate and is not guarded.
6. **Explicit wins, skip skips.** Under `--auto`, a `--<series> <bump>` flag
   overrides inference for that series (`bumpReason.source: "explicit"`), and
   `--skip` behaves as today. `--auto` removes only the
   `changed with no bump` refusal.
7. **Unparsed commits go to the harmless branch** (negative-checks rule 4): a
   commit `parseCommit` rejects (a merge, a free-form subject) counts as patch
   and is listed under `unparsed:`. It is never promoted and never dropped.
8. **Single-series form:** the positional `auto` in
   `release.cjs [<package>] auto` uses the same commit selection and guards
   as `--changed`. If the series has no change since its tag, it refuses with
   `nothing changed since <tag> — nothing to infer`, because there is no bump
   to give it.
9. **Plan line shape:**
   `root  changed  3.1.0 → 3.2.0  minor ← feat(tasks): sort-by (a1b2c3d)`,
   with at most 3 deciding commits named followed by `+N more`. A patch reads
   `patch ← no feat or breaking change`, and any unparsed commits get their
   own indented lines. JSON gives `bump` (the level, or the exact version
   when explicit) and
   `bumpReason: { source, commits: [{hash, subject}], unparsed: [...] }`.

## Solution overview

`gatherSeries` keeps the commits each series selected. Under `--auto`, every
changed, unflagged, unskipped series gets `inferBump(...)` as its bump, before
`resolveChanged` runs, so the existing cut path is unchanged: it simply
receives a bump for every series. The guard is a pure check over the resolved
series and runs in `changedMain` before `cutChanged`. Single-series `auto`
resolves the bump in `gather` the same way, then flows through `nextVersion`
as before.

## Impact

| Surface | Change | Detail |
|---------|--------|--------|
| CLI command | add | `release.cjs --changed --auto`, `--allow-major` |
| CLI command | add | `release.cjs [<package>] auto` (positional bump) |
| CLI output | update | `--changed` plan line: bump + `← <deciding commits>`, `unparsed:` lines |
| JSON output | update | per-series `bump`, `bumpReason` |
| Config key | add | `release.autoMajor` (boolean, default false) |
| Config key | add | `release.zeroMajor` (`"semver"` \| `"strict"`, default `"semver"`) |
| Business rule | add | breaking → major · feat → minor · else patch; 0.x shift under semver |
| Module | add | `scripts/lib/infer-bump.cjs` → `inferBump` (shipped via `SHARED_LIB`) |
| Module | update | `countChanges` → `selectChanges` (returns commits) |

## Phases

Each phase lives in its own file in this folder. Status: ⬜ not started ·
🔄 in progress · ✅ done · ➖ cancelled.

| # | Phase | Status | File |
|---|-------|--------|------|
| 1 | Inference core + config keys | ✅ | [01-inference-core.md](01-inference-core.md) |
| 2 | `--changed --auto`: plan, JSON, major guard, cut | ✅ | [02-changed-auto.md](02-changed-auto.md) |
| 3 | Single-series `auto` + docs | ✅ | [03-single-series-and-docs.md](03-single-series-and-docs.md) |

## Open questions

- None

## Changelog

- 2026-12-03 — Spec created. Narrowed the ask: a `Release-Note:` footer does
  not promote the bump (Decision 1).
- 2026-12-03 — Phase 1: the source is `assets/scripts/`, and `scripts/` holds
  installed copies (checked by dogfood-install.test.js), so the new lib is
  also registered in `SHARED_LIB` for consumer installs. The `release.*`
  validation tests live in release-checks.test.js, not config.test.js.
  `update` also refreshed a stale `.skittership-manifest.json` (it held 2.2.0
  hashes).
- 2026-12-03 — Phase 2: `inferBump` also returns `shifted`, so the plan can
  say `(0.x: one level down)`. The walk excludes merges (`--no-merges`), so
  `unparsed` catches free-form subjects only. The JSON `bumpReason` is null
  without `--auto`.
- 2026-12-03 — Phase 3: the series' commit selection was extracted into
  `changeContext` / `describeSeries` / `ownFor`, which both modes share.
  `--allow-major` without `auto` refuses in single-series mode too.
- 2026-12-03 — Completed; all phases done, tests green.
