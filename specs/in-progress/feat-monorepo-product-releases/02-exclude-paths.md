---
github_issue_id: "#13"
---

# Phase 2 — Root `excludePaths` in both generators ⬜

> Spec: [00-overview.md](00-overview.md) · **Status:** Not started

**Goal:** Without `--package`, both generators leave out commits whose every
changed file matches `excludePaths`. Configs without the key are untouched.

## Tasks

- [ ] Validate top-level `excludePaths` in `config.cjs` (non-empty array of
      non-empty strings, existing error style). Keep it as written and
      document it in the header.
- [ ] Move `attributionFor`/`select` into a shared lib
      (`assets/scripts/lib/`) and add an exclusion filter over `globMatcher`.
      A commit with no file list is kept.
- [ ] Apply it in the root walk of `generate-releases.cjs` and
      `generate-changelog.cjs` (normal, `--range` and `--retro`), walking
      `withFiles` only when `excludePaths` is set. Print a one-line excluded
      count.
- [ ] Document `excludePaths` in the README monorepo section, and replace
      "Without `--package`, a `packages` map changes nothing".
- [ ] Sync the dogfood copies under `scripts/`.
- [ ] Tests: the eReqs note is in, the Tendering note is out (both
      generators). A `packages/**`+`services/**` commit stays in. A config
      without `excludePaths` produces byte-identical output (stays-silent: no
      count line). An invalid `excludePaths` is refused.
- [ ] `pnpm test` green.
