---
github_identifier: "#24"
github_url: "https://github.com/SkitterByte/skittership/issues/24"
---

# Machine-wide skittership install, no npm publish

> **Type:** Chore
> **Name:** chore-global-install (the spec folder name — the handle you paste into `/spec-start`)
> **Tracker:** https://github.com/SkitterByte/skittership/issues/24
> **Author:** Reuben Greaves
> **Raised:** 2026-12-03
> **Area:** scripts/install-global.cjs (new), package.json, .github/workflows/publish.yml, CLAUDE.md, README.md, test/install-global.test.js (new), test/publish-workflow.test.js (new)

## Summary

One `skittership` command on this machine, installed from a local checkout of
the latest tag, that every project's `skittership update` uses. Cutting a
version installs it. Publishing to npm becomes an occasional, manual step
rather than part of every release.

## Problem

skittership is only used on this machine (ereqs, skitterload, skitterspec and
this repo), but every change reaches them through npm. A release means
`pnpm version`, a tag push that stages a CI publish, and then a 2FA
`pnpm approve`. Projects then pull it in with
`npx @skitterbyte/skittership update`. That is a formal publish cycle for a
tool with one user and one machine.

## Acceptance criteria

- `pnpm run install:global` leaves `~/.local/bin/skittership` running the
  latest `v*` tag, and `skittership --version` from any directory prints
  that tag's version.
- `pnpm version <bump>` updates the global install to the new tag without
  any further step.
- Pushing a tag no longer starts a publish. `pnpm run publish:npm` still
  stages one on request, and `pnpm approve` still releases it.
- Uncommitted work, unreleased commits on main, and a spec branch that is
  live in the primary checkout never reach the global command.
- CLAUDE.md "Releasing this package" and the README describe the new flow.

## Decisions

1. **Projects keep their copies.** Each project still holds the files
   `skittership update` writes into it, so CI and fresh clones work without
   the global install. Only the CLI that writes them becomes machine-wide.
   Rejected: calling the global binary at run time. A project, CI run or
   clone without it would break.
2. **The global command runs the latest tag, not main.** Cutting a version
   is the release, which keeps the version in each project's manifest
   accurate. Rejected: tracking main HEAD. The manifest version would lie,
   and a `/spec-live` branch would run globally.
3. **The install is a local clone at `~/.local/share/skittership`**, with
   the primary checkout as its `origin`. It is checked out detached at the
   tag and has its own `pnpm install --prod --frozen-lockfile` (for
   `prompts`). Rejected: a git worktree of this repo, because the skitterspec
   worktree tooling (`spec-env prune`, resolve) would see it. Rejected:
   `npm link`, because npm's global prefix is per Node version under nvm and
   would vanish on a Node switch. Rejected: `pnpm link --global`, because
   its bin directory is not on PATH.
4. **The command is a symlink `~/.local/bin/skittership` →
   `<install>/bin/skittership.js`.** That directory is on PATH and does not
   depend on the Node version, and Node resolves `require` from the real
   path. The script replaces only a symlink that already points into the
   install, and refuses anything else at that path (negative-checks:
   cannot-tell → keep). It warns, without refusing, when `~/.local/bin` is
   not on PATH.
5. **Tags stay and the version hook is unchanged.** `postversion` becomes
   `node scripts/install-global.cjs && git push --follow-tags`. The install
   comes first because it is the part that matters locally, and a failed
   push must not hide it.
6. **npm publishing stays, on request.** `publish.yml` loses its
   `push: tags` trigger and keeps `workflow_dispatch`, run on the tag ref.
   Its tag/version check still applies. A new
   `pnpm run publish:npm` runs `gh workflow run publish.yml --ref
   v$npm_package_version`, and `pnpm approve` / `pnpm staged` are unchanged.
7. **Scope: this repo only.** Moving skitterspec, ereqs and skitterload to
   the global command (and dropping skitterspec's devDependency) is separate
   work, done in each of those projects.
8. **`install-global.cjs` is this repo's own script.** It is not added to
   the files `init` ships, so consumers never receive it.

## Solution overview

`scripts/install-global.cjs [--tag <tag>] [--skip-install]`:

1. Resolves the tag, by default the highest `v*` tag that is an ancestor of
   the primary checkout's `main`.
2. Prepares the install clone: `git clone --no-checkout <checkout> <install>`
   if missing, else `git -C <install> fetch --tags origin`. It refuses if
   the install has local changes.
3. Runs `git -C <install> checkout --detach <tag>`, then
   `pnpm install --prod --frozen-lockfile` there (skipped by
   `--skip-install`).
4. Makes the symlink, and prints
   `skittership <version> (<tag>) → <install>` plus any PATH warning.

`SKITTERSHIP_GLOBAL_DIR` and `SKITTERSHIP_BIN_DIR` override the two paths
(used by the tests).

## Impact

| Surface | Change | Detail |
|---------|--------|--------|
| CLI command | add | `pnpm run install:global` → `scripts/install-global.cjs` |
| CLI command | add | `pnpm run publish:npm` (dispatches publish.yml on the tag) |
| Config key | update | package.json `postversion`: install, then push |
| CI workflow | update | publish.yml: `workflow_dispatch` only (no tag-push trigger) |
| Filesystem | add | `~/.local/share/skittership` (install clone), `~/.local/bin/skittership` (symlink) |
| Docs | update | CLAUDE.md "Releasing this package", README "Install" |

## Phases

Each phase lives in its own file in this folder. Status: ⬜ not started ·
🔄 in progress · ✅ done · ➖ cancelled.

| # | Phase | Status | File |
|---|-------|--------|------|
| 1 | install-global script + version hook | ✅ | [01-install-global.md](01-install-global.md) |
| 2 | Publish on request + docs | ✅ | [02-publish-on-request.md](02-publish-on-request.md) |

## Open questions

- None

## Changelog

- 2026-12-03 — Spec created.
- 2026-12-03 — Phase 1: `bin/skittership.js` is committed without +x (npm
  sets it on install), so the installer sets `core.fileMode false` in its
  clone and runs `chmod +x` on the entry point.
- 2026-12-03 — Phase 1 manual step done: the first real install ran from the
  primary checkout, and `skittership --version` printed 3.1.0 from `~`.
- 2026-12-03 — Follow-up surfaced: switch skitterspec, ereqs and skitterload
  to the global command (skitterspec drops its devDependency); separate
  work in each project (Decision 7).
- 2026-12-03 — Completed; all phases done, tests green.
