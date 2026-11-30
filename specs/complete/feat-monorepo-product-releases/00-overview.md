---
github_identifier: "#11"
github_url: "https://github.com/SkitterByte/skittership/issues/11"
---

# Per-product releases in a mixed-tag monorepo

> **Type:** Feature
> **Name:** feat-monorepo-product-releases
> **Tracker:** https://github.com/SkitterByte/skittership/issues/11
> **Author:** Reuben Greaves
> **Raised:** 2026-11-30
> **Area:** assets/scripts/lib/git-commits.cjs, assets/scripts/lib/config.cjs, assets/scripts/generate-changelog.cjs, assets/scripts/generate-releases.cjs, assets/scripts/release.cjs, README.md (and the dogfood copies under scripts/)

## Summary

A repo holding several separately released products can keep each product's
release notes and changelog to that product. This covers tags like
`tendering-v1.2.3`, a root product that leaves other products' paths out, and
a per-package `CHANGELOG`.

## Problem

`ereqs` ships two products from one repo: eReqs (root, `v*` tags) and Tendering
(`services/tendering/**`, wanting `tendering-v*` tags). With 2.3.0 the
following happens:

- `tagPrefix: "tendering-v"` is rejected, even though the README's own example
  uses `web-v`.
- The default walk takes every commit, so eReqs's customer-facing
  `RELEASES.md` and `CHANGELOG.md` would carry Tendering's notes.
- `generate-changelog.cjs` has no `--package` and reads the flag as the
  version.

ereqs is holding a phase until this ships
([handoff](../../../../ereqs-wt/tendering-infra-release/specs/in-progress/chore-tendering-infra-release/skittership-handoff.md)).

## Acceptance criteria

- `tagPrefix: "tendering-v"` (also `x/v`, `x_v`, `x.v`, `x@v`) validates.
  `--package tendering` finds the previous `tendering-v*` tag. In a repo with
  both `v*` and `tendering-v*` tags, neither scheme picks up the other's tags,
  in either direction.
- With top-level `"excludePaths": ["services/**"]`, both generators run without
  `--package` write the eReqs note and not the Tendering one. A commit that
  touches `packages/**` and `services/**` still appears.
- `generate-changelog.cjs --package tendering` writes only Tendering's commits
  to its own changelog file. `--package` with no name, an unknown package, or
  any unknown `--flag` exits non-zero having written nothing. The same
  unknown-flag check applies to `generate-releases.cjs`.
- With `dir` set and no file overrides, a package writes `<dir>/RELEASES.md`
  and `<dir>/CHANGELOG.md`. Without `dir` it writes `RELEASES-<name>.md` and
  `CHANGELOG-<name>.md`.
- `release.cjs <package> … --yes` writes, stages and commits the package's
  changelog alongside its manifest and notes when changelog generation is
  enabled.
- A config with no `packages` and no `excludePaths` produces byte-identical
  output to 2.3.0.
- `config.cjs` validates `excludePaths` and `changelogFile` with the existing
  error style, and its header comment and the README document them.

## Decisions

1. **The prefix rule becomes "ends in a separator, or a separator followed by
   `v`".** `tendering-v`, `api/v`, `x_v` are valid, and `x-v2` still is not.
   The sibling-tag guard holds because the version regex still requires
   digits immediately after the prefix. Rejected: a `tagFormat` template,
   which would be a second way to say the same thing and would turn the
   describe glob and the version regex into template-derived values.
2. **Root exclusion is a top-level `excludePaths: [globs]`**, read through
   `globMatcher` and applied by both generators (and therefore by the version
   hook) only when `--package` is not given. Rejected: `!` negation in a root
   `paths`, because ordering rules are a new thing to get wrong and packages
   would inherit the syntax.
3. **A commit is excluded only when *every* changed file matches
   `excludePaths`.** A commit with no file list is kept, because "cannot
   tell" goes to the 2.3.0 behaviour (`negative-checks.md` rule 4). The root
   run prints a one-line count of excluded commits so that a drop is never
   silent.
4. **`generate-changelog.cjs --package <name>`** reuses
   `generate-releases.cjs`'s `packageOptions` / `attributionFor` / tag scheme,
   moved into a shared lib so the two cannot drift. Commits no package claims
   are skipped and counted, not listed. Orphans are a notes concern, so the
   changelog does not list them.
5. **Unknown `--flags` are refused** by both generators, before anything is
   read or written.
6. **Per-package file defaults move under `dir`: `<dir>/RELEASES.md` and
   `<dir>/CHANGELOG.md`.** Without `dir` they fall back to
   `RELEASES-<name>.md` and `CHANGELOG-<name>.md`. **This is breaking** for a
   package that sets `dir` and relies on the old `RELEASES-<name>.md`. The
   commit carries `BREAKING CHANGE` and an Action-required note: `git mv` the
   old file to `<dir>/RELEASES.md` (or set `releasesFile`) before the next
   release. As a positive-signal nudge, `--package` warns (and does not
   refuse) when the old root file exists and the new one does not. That
   makes this release 3.0.0.
7. **`release.cjs` package mode runs `generate-changelog.cjs --package`** when
   `changelog.enabled`, and adds its file to both the `git add` and the
   `git commit` pathspec, matching what the root version hook does.

## Solution overview

- `tagScheme(prefix)`: change the ending check to `/[@\-_/.]v?$/`. The glob
  `<prefix>[0-9]*…` and the regex `^<prefix>(\d+\.\d+\.\d+.*)$` are unchanged.
- `config.cjs`: validate `excludePaths` (non-empty array of non-empty strings)
  and `packages.<n>.changelogFile`. `resolvePackage` gains `changelogFile` and
  the `dir`-based defaults.
- Shared attribution (`attributionFor`, `select`, an `exclusionFor(globs)`
  helper) moves into `scripts/lib/`, used by both generators. The root walk
  uses `withFiles` only when `excludePaths` is set, so 2.3.0 configs take the
  exact old code path.
- `generate-changelog.cjs`: `takePackageArg`, an unknown-flag refusal, a
  package scheme and attribution through `getCommitsSinceLastTag`, and
  `--retro` per package.

## Impact

| Surface | Change | Detail |
|---------|--------|--------|
| Config key | update | `packages.<n>.tagPrefix` accepts `<sep>v` endings |
| Config key | add | top-level `excludePaths: string[]` |
| Config key | add | `packages.<n>.changelogFile` (default `<dir>/CHANGELOG.md`) |
| Config key | update | `packages.<n>.releasesFile` default → `<dir>/RELEASES.md` (breaking) |
| CLI command | add | `generate-changelog.cjs --package <name>` |
| CLI command | update | both generators refuse unknown `--flags` |
| CLI command | update | root walk honours `excludePaths` (changelog + releases) |
| CLI command | update | `release.cjs <pkg>` writes + commits the package changelog |
| Business rule | add | commit excluded only when every changed file is excluded |

## Phases

Each phase lives in its own file in this folder. Status: ⬜ not started ·
🔄 in progress · ✅ done · ➖ cancelled.

| # | Phase | Status | File |
|---|-------|--------|------|
| 1 | `<sep>v` tag prefixes | ✅ | [01-v-tag-prefix.md](01-v-tag-prefix.md) |
| 2 | Root `excludePaths` in both generators | ✅ | [02-exclude-paths.md](02-exclude-paths.md) |
| 3 | `generate-changelog --package` + unknown-flag refusal | ✅ | [03-changelog-package.md](03-changelog-package.md) |
| 4 | `<dir>/` file defaults (breaking) + `release.cjs` changelog | ✅ | [04-dir-defaults-release.md](04-dir-defaults-release.md) |

## Open questions

- None

## Changelog

- 2026-11-30 — Spec created from the ereqs handoff
  (`chore-tendering-infra-release` phase 4).
- 2026-11-30 — Decided: `<dir>/` defaults for both per-package files, shipped as
  breaking with a `git mv` instruction (3.0.0).
- 2026-11-30 — Phase 2: attribution helpers live in `lib/git-commits.cjs`
  (already shipped) rather than a new lib file, so the installer's file list
  is unchanged. `excludePaths` is also carried through `init`/`update`'s
  config rewrite, which otherwise dropped unknown keys.
- 2026-11-30 — Phase 3: `packageWalk`/`takePackageArg`/`refuseUnknownFlags`
  live in `lib/config.cjs` rather than a new lib file (several test fixtures
  copy the lib files by name). `--retro -3` used to be read as "no count" and
  succeed; it is now refused as an unknown option.
- 2026-11-30 — Phase 4: the `<dir>/` default exposed that neither generator
  created the output file's folder (harmless at the root). Both now `mkdir -p`
  the parent before writing. No legacy warning for `CHANGELOG-<name>.md`: that
  default never shipped, since it arrives in the same release.
- 2026-11-30 — Completed; all phases done, tests green.
