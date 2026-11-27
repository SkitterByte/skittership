---
github_issue_id: "#10"
---

# 01 — Fix ✅

> **Status:** ✅

Goal: stop main's release notes from listing what a hotfix already shipped,
and give main the hotfix sections.

## Tasks

- [x] `lib/hotfix-carry.cjs`: collect the commits of every `-hotfix.N` tag
      that is not an ancestor of B and is dated at or before B, keyed by full
      sha and patch-id; match a candidate by its
      `(cherry picked from commit S)` line, else by patch-id
- [x] `generate-releases.cjs`: filter carried notes in `writeRelease` and
      `retroFillReleases`, and print what was left out; render `"note"` mode;
      copy hotfix sections from `git show <tag>:<file>`, placed by date
- [x] `config.cjs`: read `releases.carriedHotfixNotes` (`"drop"` · `"note"`)
- [x] `release-hotfix.cjs`: print `git cherry-pick -x …`
- [x] `src/init.js`: ship `scripts/lib/hotfix-carry.cjs` as shared lib
- [x] `test/hotfix-carried-notes.test.js` green: patch-id path, `-x` path,
      shared-subject stays-silent, `"note"` mode, sections once by date,
      `--retro`, and a hotfix dated after the release leaving it alone
- [x] `pnpm test` 331/331; `--retro` over this repo is byte-identical to the
      old generator's
- [x] Sync dogfood copies in `scripts/`; document the key in README

## Manual steps

- [ ] *(Deferred at completion)* Verify against ereqs (acceptance 4), from a session opened in ereqs.
      This session's project guard refuses git commands there.

      ```
      node ~/code/skittership/assets/scripts/generate-releases.cjs --retro
      git diff --stat RELEASES.md
      grep '^## ' RELEASES.md | head -20
      ```

      Expect 37.28.0 and 37.31.0 without the 5 notes, and the three
      `37.23.2-hotfix.N` sections between the mainline ones by date. Then
      `git checkout -- RELEASES.md` unless you mean to keep it.
