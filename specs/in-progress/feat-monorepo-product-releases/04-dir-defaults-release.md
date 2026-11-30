---
github_issue_id: "#15"
---

# Phase 4 — `<dir>/` file defaults (breaking) + `release.cjs` changelog ⬜

> Spec: [00-overview.md](00-overview.md) · **Status:** Not started

**Goal:** With `dir` set, a package's notes and changelog default to
`<dir>/RELEASES.md` and `<dir>/CHANGELOG.md`, and `release.cjs` commits both.

## Tasks

- [ ] `resolvePackage`: `releasesFile` defaults to `<dir>/RELEASES.md`, else
      `RELEASES-<name>.md`. `changelogFile` defaults to `<dir>/CHANGELOG.md`,
      else `CHANGELOG-<name>.md`.
- [ ] `--package` warns (does not refuse) when the legacy root
      `RELEASES-<name>.md` exists and the resolved file does not, naming the
      `git mv`.
- [ ] `release.cjs` package mode: when `changelog.enabled`, run
      `generate-changelog.cjs --package <name> <version>` and add its file to
      the `git add` and `git commit` pathspecs. Update the dry-run plan
      output.
- [ ] README: the field table defaults, and a migration note.
- [ ] Sync the dogfood copies under `scripts/`.
- [ ] Tests: the defaults with and without `dir`; the legacy-file warning
      fires on the positive signal only (stays silent when there is no legacy
      file, or when `releasesFile` is set explicitly). The `release.cjs` plan
      includes the changelog step and path, and omits both when changelog is
      disabled.
- [ ] `pnpm test` green.
- [ ] Commit as breaking (`!` / `BREAKING CHANGE`) with an Action-required
      `Release-Note:` telling package users to
      `git mv RELEASES-<name>.md <dir>/RELEASES.md` (or set `releasesFile`)
      before their next release.
