---
github_identifier: "#9"
github_url: "https://github.com/SkitterByte/skittership/issues/9"
---

# Bug: Hotfix notes carried onto main are listed again as new

> **Type:** Bug
> **Name:** bug-hotfix-notes-relisted
> **Tracker:** https://github.com/SkitterByte/skittership/issues/9
> **Author:** Reuben Greaves
> **Raised:** 2026-11-27
> **Area:** `assets/scripts/generate-releases.cjs`, `assets/scripts/lib/hotfix-carry.cjs`, `assets/scripts/release-hotfix.cjs`, `assets/scripts/lib/config.cjs`
> **Stack:** worktree

## Symptom

Reported from a consumer (ereqs, 2026-11-27):

> In ereqs, a hotfix released from a tag line (v37.23.2-hotfix.1..3) gets its
> RELEASES.md section only on that tag line. Its fixes are then cherry-picked
> onto main, and scripts/generate-releases.cjs lists them again as new in the
> next main releases (v37.28.0, v37.31.0). main's RELEASES.md has no
> -hotfix.N sections at all. Ops and support read these notes as "new for
> prod", so five fixes already on prod were presented as new.

Repro in ereqs: `git cherry -v v37.32.0 v37.23.2-hotfix.3 v37.23.2` marks all
six hotfix fix/spec commits `-` (a content-identical copy is on main);
main's `RELEASES.md` has no hotfix headings while
`git show v37.23.2-hotfix.3:RELEASES.md` has all three; the picks carry no
`(cherry picked from commit …)` line, because `release-hotfix.cjs` prints
`git cherry-pick <base>..<version>~1` without `-x`. Blast radius: 3 hotfixes,
5 duplicated notes across 37.28.0 and 37.31.0, and every future hotfix.

## Root cause

`getCommitsSinceLastTag` (`assets/scripts/lib/git-commits.cjs:113`) bases
main's release on its nearest **ancestor** tag, and its comment records that
re-listing a cherry-picked hotfix fix was deliberate ("environments that
deploy main get it only then"). Nothing in `generate-releases.cjs` ever looks
at hotfix tags outside the walked range, so it cannot tell a carried fix from
new work, and nothing copies a hotfix's section onto the base branch.
`release-hotfix.cjs:201` omits `-x`, so the picks also lose their provenance.

## Failing test (red)

`test/hotfix-carried-notes.test.js`: `v1.0.0`, then `hotfix.1` (F1) and
`hotfix.2` (F2) on `hotfix/x`, each released with a generated `RELEASES.md`;
on main M, a clean pick of F1, a reworked pick of F2 with `-x`, and S sharing
F1's subject. Run `node --test test/hotfix-carried-notes.test.js`. Red:

    AssertionError [ERR_ASSERTION]: clean pick: patch-id path
    actual: [ '1.1.0' ], expected: [ '1.1.0', '1.0.0-hotfix.2', '1.0.0-hotfix.1' ]

## Decisions

- **Only `*-hotfix.N` tags are consulted.** A hotfix cut as a plain patch tag
  (`v1.0.1`) keeps today's behaviour, so `test/hotfix-range.test.js` stands.
- **"Created before B" is the tag's commit time**, the same time the section
  heading is dated by, so a late-pushed tag does not reorder history.
- **`releases.carriedHotfixNotes`**: `"drop"` (default) or `"note"`, which
  keeps the note as `Already on prod since <tag>: <note>`. That reverses the
  old "deliberate" re-listing, at the reporter's request; `"note"` is for
  readers who deploy main to test environments.
- **CHANGELOG.md is not filtered.** It is the dev record of what entered each
  line, and the test-environment reasoning above still holds for it.
- **Hotfix sections sync onto the base branch only** (a version that is not
  itself a hotfix), inserted by date and never re-inserted once present.

## Phases

| # | Phase | Status |
|---|-------|--------|
| 1 | [Fix](01-fix.md) | ✅ (ereqs check deferred) |

## Impact

| Surface | Change | Detail |
|---------|--------|--------|
| Release script | update | `generate-releases.cjs`: drops carried hotfix notes, syncs hotfix sections |
| Release script | add | `lib/hotfix-carry.cjs` |
| Config key | add | `releases.carriedHotfixNotes`: `"drop"` · `"note"` |
| Release script | update | `release-hotfix.cjs`: next steps print `cherry-pick -x` |
| Installer | update | `src/init.js`: ships `scripts/lib/hotfix-carry.cjs` |

## Changelog

- 2026-11-27 — Bug reproduced; failing test added (red).
- 2026-11-27 — Fixed: carried notes dropped by `-x` line or patch-id,
  hotfix sections copied onto main by date, `cherry-pick -x` printed; test
  green, `pnpm test` 331/331. A section is placed by tag time only when one
  side is a hotfix, so mainline ordering is untouched.
- 2026-11-27 — Completed; all phases done, tests green (331/331). Deferred:
  the ereqs `--retro` check (acceptance 4). The project guard keeps this
  session out of ereqs, so run it from an ereqs session.
