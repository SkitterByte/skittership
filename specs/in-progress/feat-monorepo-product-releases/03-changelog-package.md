---
github_issue_id: "#14"
---

# Phase 3 — `generate-changelog --package` + unknown-flag refusal ✅

> Spec: [00-overview.md](00-overview.md) · **Status:** Done

**Goal:** `generate-changelog.cjs --package <name>` writes only that package's
commits to its own file under its own tag scheme. Both generators refuse
flags they do not know.

## Tasks

- [x] Add `packages.<n>.changelogFile` to `config.cjs` validation and to
      `resolvePackage`. For this phase the default is `CHANGELOG-<name>.md`;
      phase 4 moves it.
- [x] Share `takePackageArg`/`packageOptions` between the generators (lib).
- [x] `generate-changelog.cjs`: accept `--package`, with the package's scheme,
      attribution, file and version (`dir`), plus `--retro` per package. Skip
      unclaimed commits with a count.
- [x] Refuse unknown `--flags` in both generators before any read or write.
      Check what the `init` helpers pass (`--retro`, `--range`).
- [x] README: drop "`CHANGELOG.md` stays one file"; document `--package` for
      the changelog and `changelogFile`.
- [x] Sync the dogfood copies under `scripts/`.
- [x] Tests: only Tendering's commits land in its file. A bare `--package`,
      an unknown package or `--bogus` exits non-zero and writes nothing
      (both generators). `--retro --package` uses only that package's tags.
- [x] `pnpm test` green.
